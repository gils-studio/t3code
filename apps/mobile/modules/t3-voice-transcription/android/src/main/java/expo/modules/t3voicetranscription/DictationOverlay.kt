package expo.modules.t3voicetranscription

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.WindowInsets
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import kotlin.math.hypot
import kotlin.math.roundToInt

private const val CAPSULE_DP = 44f
private const val SHADOW_DP = 6f
private const val DISMISS_DP = 60f
private const val DISMISS_REACH_DP = 70f
private const val CAPTION_MAX_DP = 218f
private const val SNAP_MS = 260L
private const val FADE_MS = 180L

/** Where the user last left the capsule, kept while the app's process lives. */
private object CapsulePlace {
  var right = true
  var bottomPx: Int? = null
}

/**
 * The in-app dictation capsule, drawn over other apps while the app is away: time and pause in
 * one capsule at the screen's edge. A tap opens the chat; dragging moves it to either edge, or
 * onto the X to discard the dictation. Its own windows keep the rest of the screen touchable.
 */
@SuppressLint("ViewConstructor")
internal class DictationOverlay(
  private val context: Context,
  private val dispatch: (String) -> Unit
) {
  private val windows = context.getSystemService(WindowManager::class.java)
  private val density = context.resources.displayMetrics.density
  private val main = Handler(Looper.getMainLooper())
  private var state: DictationState? = null
  private var shownCaptionKey: Double? = null
  private var barShown = false
  private var hot = false
  private var baseElapsedMs = 0.0
  private var baseAt = 0L

  private val capsule = CapsuleFrame()
  private val shell = ClippedFrame()
  private val row = LinearLayout(context)
  private val mainArea = LinearLayout(context)
  private val dot = View(context)
  private val stateIcon = ImageView(context)
  private val time = TextView(context)
  private val divider = View(context)
  private val toggle = FrameLayout(context)
  private val toggleCircle = FrameLayout(context)
  private val toggleIcon = ImageView(context)
  private val spinner = ProgressBar(context, null, android.R.attr.progressBarStyleSmall)
  private val toggleSpacer = View(context)
  private val bar = View(context)
  private val capsuleParams = overlayParams(touchable = true)

  private val caption = TextView(context)
  private val captionParams = overlayParams(touchable = false)

  private val target = FrameLayout(context)
  private val targetHot = View(context)
  private val targetParams = overlayParams(touchable = false)

  private val undo = LinearLayout(context)
  private val undoText = TextView(context)
  private val undoButton = TextView(context)
  private val undoParams = overlayParams(touchable = true)

  private val tick = object : Runnable {
    override fun run() {
      showTime()
      if (state?.running == true) main.postDelayed(this, 1000 - (elapsedMs() % 1000).toLong())
    }
  }
  private val hideCaption = Runnable { fadeOut(caption) }

  init {
    buildCapsule()
    buildCaption()
    buildTarget()
    buildUndo()
  }

  fun render(next: DictationState) {
    state = next
    baseElapsedMs = next.elapsedMs
    baseAt = SystemClock.elapsedRealtime()
    applyColors(next.colors)
    if (next.discarded) {
      detach(capsule)
      detach(caption)
      detach(target)
      showUndo(next)
      return
    }
    detach(undo)
    val entering = !capsule.isAttachedToWindow
    renderCapsule(next)
    if (entering) {
      attach(capsule, capsuleParams)
      capsule.alpha = 0f
      // Placed once measured, so it does not flash in from the wrong spot.
      capsule.afterLayout {
        placeAtRest(animate = false)
        capsule.animate().alpha(1f).setDuration(FADE_MS).start()
      }
      shownCaptionKey = next.captionKey
      if (next.enterCaption.isNotEmpty()) showCaption(next.enterCaption, 2600)
    } else if (next.captionKey != shownCaptionKey && next.caption.isNotEmpty()) {
      shownCaptionKey = next.captionKey
      showCaption(next.caption, next.captionMs.toLong())
    }
  }

  fun dismiss() {
    main.removeCallbacksAndMessages(null)
    listOf(capsule, caption, target, undo).forEach(::detach)
  }

  private fun elapsedMs() =
    baseElapsedMs + if (state?.running == true) SystemClock.elapsedRealtime() - baseAt else 0

  private fun showTime() {
    time.text = formatDictationTime(elapsedMs())
  }

  private fun renderCapsule(next: DictationState) {
    main.removeCallbacks(tick)
    tick.run()
    renderStatus(next)
    renderToggle(next)
    renderBar(next)
  }

  private fun renderStatus(next: DictationState) {
    val colors = next.colors
    val quiet = next.error || next.paused
    dot.visibility = if (quiet) View.GONE else View.VISIBLE
    dot.alpha = if (next.running) 1f else 0.4f
    stateIcon.visibility = if (quiet) View.VISIBLE else View.GONE
    stateIcon.setImageResource(
      if (next.error) R.drawable.dictation_alert else R.drawable.dictation_pause
    )
    val iconColor = if (next.error) colors.dangerForeground else colors.muted
    stateIcon.imageTintList = ColorStateList.valueOf(iconColor.asColor())
    time.setTextColor((if (quiet) colors.muted else colors.foreground).asColor())
    mainArea.contentDescription =
      listOf(next.labels.open, next.status).filter { it.isNotEmpty() }.joinToString(", ")
  }

  private fun renderToggle(next: DictationState) {
    val colors = next.colors
    val kind = next.toggle
    val busy = kind == "busy"
    val resume = kind == "resume"
    val pause = kind == "pause"
    toggle.visibility = if (kind == "none") View.GONE else View.VISIBLE
    toggleSpacer.visibility = if (kind == "none") View.VISIBLE else View.GONE
    spinner.visibility = if (busy) View.VISIBLE else View.GONE
    toggleCircle.visibility = if (busy) View.GONE else View.VISIBLE
    toggle.isClickable = !busy
    toggleCircle.background = if (resume) circle(colors.danger.asColor()) else null
    toggleIcon.setImageResource(if (pause) R.drawable.dictation_pause else R.drawable.dictation_mic)
    val iconSize = dp(if (pause) 18f else 17f)
    toggleIcon.layoutParams = FrameLayout.LayoutParams(iconSize, iconSize, Gravity.CENTER)
    val iconColor = if (resume) colors.dangerForeground else colors.foreground
    toggleIcon.imageTintList = ColorStateList.valueOf(iconColor.asColor())
    toggle.contentDescription =
      when (kind) {
        "pause" -> next.labels.pauseHint
        "resume" -> next.labels.resumeHint
        else -> next.labels.retry
      }
  }

  private fun renderBar(next: DictationState) {
    val pending = next.paused && next.progress >= 0
    bar.animate().cancel()
    if (pending) {
      if (!barShown) {
        bar.scaleX = 0.04f
        bar.alpha = 0f
      }
      barShown = true
      bar.animate().scaleX(maxOf(0.04f, next.progress.toFloat())).alpha(1f).setDuration(250).start()
    } else if (barShown) {
      barShown = false
      bar.animate().scaleX(1f).setDuration(250).withEndAction {
        bar.animate().alpha(0f).setStartDelay(200).setDuration(FADE_MS).start()
      }.start()
    } else {
      bar.alpha = 0f
    }
  }

  private fun showCaption(text: String, ms: Long) {
    caption.text = text
    main.removeCallbacks(hideCaption)
    if (!caption.isAttachedToWindow) attach(caption, captionParams)
    caption.alpha = 0f
    caption.afterLayout {
      placeCaption()
      caption.animate().alpha(1f).setDuration(FADE_MS).start()
    }
    caption.announceForAccessibility(text)
    main.postDelayed(hideCaption, ms)
  }

  private fun showUndo(next: DictationState) {
    undoText.text = next.labels.discarded
    undoButton.text = next.labels.undo
    if (undo.isAttachedToWindow) return
    val screen = screen()
    undoParams.width = screen.width() - dp(24f)
    undoParams.x = dp(12f)
    undoParams.y = screen.height() - insets().bottom - dp(12f) - dp(52f)
    attach(undo, undoParams)
    undo.alpha = 0f
    undo.animate().alpha(1f).setDuration(FADE_MS).start()
    undo.announceForAccessibility(next.labels.discarded)
  }

  private fun buildCapsule() {
    capsule.clipChildren = false
    capsule.clipToPadding = false
    shell.elevation = dp(3f).toFloat()
    shell.outlineProvider = object : ViewOutlineProvider() {
      override fun getOutline(view: View, outline: Outline) {
        // Rounded inward only; the far corners run off the screen's edge.
        val radius = view.height / 2f
        if (CapsulePlace.right) {
          outline.setRoundRect(0, 0, view.width + view.height, view.height, radius)
        } else {
          outline.setRoundRect(-view.height, 0, view.width, view.height, radius)
        }
      }
    }
    capsule.addView(
      shell,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(CAPSULE_DP))
    )

    row.orientation = LinearLayout.HORIZONTAL
    row.gravity = Gravity.CENTER_VERTICAL
    shell.addView(
      row,
      FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
    )

    mainArea.orientation = LinearLayout.HORIZONTAL
    mainArea.gravity = Gravity.CENTER_VERTICAL
    mainArea.layoutDirection = View.LAYOUT_DIRECTION_LTR
    mainArea.setPadding(dp(12f), 0, dp(12f), 0)
    mainArea.isClickable = true
    mainArea.isFocusable = true
    mainArea.setOnClickListener { open() }
    mainArea.accessibilityDelegate = object : View.AccessibilityDelegate() {
      override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(host, info)
        val labels = state?.labels ?: return
        if (labels.discardHint.isNotEmpty()) {
          info.addAction(
            AccessibilityNodeInfo.AccessibilityAction(R.id.dictation_discard, labels.discardHint)
          )
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) info.hintText = labels.dragHint
      }

      override fun performAccessibilityAction(host: View, action: Int, args: Bundle?): Boolean {
        val discard = action == R.id.dictation_discard
        if (discard) dispatch("discard")
        return discard || super.performAccessibilityAction(host, action, args)
      }
    }
    row.addView(
      mainArea,
      LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
    )

    mainArea.addView(dot, LinearLayout.LayoutParams(dp(6f), dp(6f)).apply { marginEnd = dp(6f) })
    val iconParams = LinearLayout.LayoutParams(dp(13f), dp(13f)).apply { marginEnd = dp(6f) }
    mainArea.addView(stateIcon, iconParams)
    time.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
    time.fontFeatureSettings = "tnum"
    time.includeFontPadding = false
    time.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    mainArea.addView(time)

    row.addView(divider, LinearLayout.LayoutParams(dp(1f), dp(22f)))

    toggle.isClickable = true
    toggle.isFocusable = true
    toggle.setOnClickListener { dispatch("toggle") }
    toggle.addView(toggleCircle, FrameLayout.LayoutParams(dp(32f), dp(32f), Gravity.CENTER))
    toggleCircle.addView(toggleIcon)
    toggle.addView(spinner, FrameLayout.LayoutParams(dp(20f), dp(20f), Gravity.CENTER))
    row.addView(toggle, LinearLayout.LayoutParams(dp(44f), dp(44f)))
    row.addView(toggleSpacer, LinearLayout.LayoutParams(dp(4f), 1))

    bar.pivotX = 0f
    bar.alpha = 0f
    shell.addView(
      bar,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(2f), Gravity.BOTTOM)
    )
    applySide()
  }

  private fun buildCaption() {
    caption.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
    caption.maxWidth = dp(CAPTION_MAX_DP)
    caption.setPadding(dp(12f), dp(8f), dp(12f), dp(8f))
    caption.elevation = dp(3f).toFloat()
    caption.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  private fun buildTarget() {
    target.background = circle(Color.argb(178, 0, 0, 0))
    target.clipToOutline = true
    targetHot.alpha = 0f
    target.addView(
      targetHot,
      FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
    )
    val icon = ImageView(context)
    icon.setImageResource(R.drawable.dictation_close)
    icon.imageTintList = ColorStateList.valueOf(Color.WHITE)
    target.addView(icon, FrameLayout.LayoutParams(dp(22f), dp(22f), Gravity.CENTER))
    targetParams.width = dp(DISMISS_DP)
    targetParams.height = dp(DISMISS_DP)
  }

  private fun buildUndo() {
    undo.orientation = LinearLayout.HORIZONTAL
    undo.gravity = Gravity.CENTER_VERTICAL
    undo.setPadding(dp(16f), 0, dp(4f), 0)
    undo.elevation = dp(4f).toFloat()
    undo.minimumHeight = dp(52f)
    undoText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
    undo.addView(undoText, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    undoButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
    undoButton.typeface = android.graphics.Typeface.DEFAULT_BOLD
    undoButton.gravity = Gravity.CENTER
    undoButton.setPadding(dp(12f), 0, dp(12f), 0)
    undoButton.minHeight = dp(44f)
    undoButton.isClickable = true
    undoButton.isFocusable = true
    undoButton.setOnClickListener { dispatch("undo") }
    undo.addView(
      undoButton,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44f))
    )
    undoParams.height = ViewGroup.LayoutParams.WRAP_CONTENT
  }

  private fun applyColors(colors: DictationColors) {
    shell.background = GradientDrawable().apply {
      setColor(colors.card.asColor())
      setStroke(dp(1f), colors.border.asColor())
    }
    shell.invalidateOutline()
    time.setTextColor(colors.foreground.asColor())
    dot.background = circle(colors.dangerForeground.asColor())
    divider.setBackgroundColor(colors.border.asColor())
    spinner.indeterminateTintList = ColorStateList.valueOf(colors.muted.asColor())
    bar.setBackgroundColor(colors.primary.asColor())
    caption.background = rounded(colors.inverse.asColor(), dp(16f).toFloat())
    caption.setTextColor(colors.inverseText.asColor())
    targetHot.setBackgroundColor(colors.dangerForeground.asColor())
    undo.background = rounded(colors.card.asColor(), dp(14f).toFloat()).apply {
      setStroke(dp(1f), colors.border.asColor())
    }
    undoText.setTextColor(colors.foreground.asColor())
    undoButton.setTextColor(colors.primary.asColor())
  }

  /** The edge it rests on decides its rounded side and which way its parts run. */
  private fun applySide() {
    val right = CapsulePlace.right
    val shadow = dp(SHADOW_DP)
    capsule.setPadding(if (right) shadow else 0, shadow, if (right) 0 else shadow, shadow)
    row.layoutDirection = if (right) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
    row.setPadding(if (right) dp(2f) else 0, 0, if (right) 0 else dp(2f), 0)
    shell.invalidateOutline()
    shell.invalidate()
  }

  private fun open() {
    DictationService.openIntent(context, "open")?.let(context::startActivity)
  }

  private fun placeAtRest(animate: Boolean) {
    val screen = screen()
    val insets = insets()
    val width = capsule.width
    val height = capsule.height
    val bottom = CapsulePlace.bottomPx ?: (maxOf(insets.bottom, dp(16f)) + dp(84f))
    val minY = insets.top + dp(8f) - dp(SHADOW_DP)
    val maxY = screen.height() - insets.bottom - dp(8f) - height + dp(SHADOW_DP)
    val y = (screen.height() - bottom - height + dp(SHADOW_DP)).coerceIn(minY, maxOf(minY, maxY))
    val x = if (CapsulePlace.right) screen.width() - insets.right - width else insets.left
    CapsulePlace.bottomPx = screen.height() - y - height + dp(SHADOW_DP)
    if (!animate) {
      moveCapsule(x, y)
      return
    }
    val fromX = capsuleParams.x
    val fromY = capsuleParams.y
    ValueAnimator.ofFloat(0f, 1f).apply {
      duration = SNAP_MS
      interpolator = DecelerateInterpolator(1.5f)
      addUpdateListener {
        val f = it.animatedValue as Float
        moveCapsule((fromX + (x - fromX) * f).roundToInt(), (fromY + (y - fromY) * f).roundToInt())
      }
      start()
    }
  }

  private fun moveCapsule(x: Int, y: Int) {
    capsuleParams.x = x
    capsuleParams.y = y
    if (capsule.isAttachedToWindow) windows.updateViewLayout(capsule, capsuleParams)
    if (caption.isAttachedToWindow) placeCaption()
  }

  private fun placeCaption() {
    if (!caption.isAttachedToWindow || !capsule.isAttachedToWindow) return
    val gap = dp(8f)
    captionParams.y = capsuleParams.y + (capsule.height - caption.height) / 2
    captionParams.x =
      if (CapsulePlace.right) {
        capsuleParams.x + dp(SHADOW_DP) - gap - caption.width
      } else {
        capsuleParams.x + capsule.width - dp(SHADOW_DP) + gap
      }
    windows.updateViewLayout(caption, captionParams)
  }

  private fun targetCenter(): Pair<Float, Float> {
    val screen = screen()
    val bottom = maxOf(insets().bottom, dp(16f)) + dp(48f)
    return screen.width() / 2f to screen.height() - bottom - dp(DISMISS_DP) / 2f
  }

  private fun startDrag() {
    main.removeCallbacks(hideCaption)
    fadeOut(caption)
    val (cx, cy) = targetCenter()
    targetParams.x = (cx - dp(DISMISS_DP) / 2f).roundToInt()
    targetParams.y = (cy - dp(DISMISS_DP) / 2f).roundToInt()
    if (!target.isAttachedToWindow) attach(target, targetParams)
    target.alpha = 0f
    target.scaleX = 0.7f
    target.scaleY = 0.7f
    target.translationY = dp(30f).toFloat()
    target.animate().alpha(1f).scaleX(1f).scaleY(1f).translationY(0f).setDuration(FADE_MS).start()
    capsule.animate().scaleX(1.04f).scaleY(1.04f).setDuration(FADE_MS).start()
  }

  private fun isOverTarget(): Boolean {
    val (cx, cy) = targetCenter()
    val x = capsuleParams.x + capsule.width / 2f
    val y = capsuleParams.y + capsule.height / 2f
    return hypot(x - cx, y - cy) < dp(DISMISS_REACH_DP)
  }

  private fun updateHot() {
    val now = isOverTarget()
    if (now == hot) return
    hot = now
    if (now) capsule.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
    val scale = if (now) 1.18f else 1f
    target.animate().scaleX(scale).scaleY(scale).setDuration(FADE_MS).start()
    targetHot.animate().alpha(if (now) 1f else 0f).setDuration(FADE_MS).start()
  }

  private fun endDrag() {
    capsule.animate().scaleX(1f).scaleY(1f).setDuration(FADE_MS).start()
    target.animate().alpha(0f).setDuration(FADE_MS).withEndAction { detach(target) }.start()
    if (hot) {
      hot = false
      capsule.animate().alpha(0f).setDuration(FADE_MS).start()
      dispatch("discard")
      return
    }
    val screen = screen()
    val right = capsuleParams.x + capsule.width / 2f >= screen.width() / 2f
    CapsulePlace.bottomPx = screen.height() - capsuleParams.y - capsule.height + dp(SHADOW_DP)
    if (right != CapsulePlace.right) {
      CapsulePlace.right = right
      applySide()
      // The side changes the capsule's padding; snap once it is laid out again.
      capsule.afterLayout { placeAtRest(animate = true) }
    } else {
      placeAtRest(animate = true)
    }
  }

  /** Lets its buttons take taps and takes over as soon as the finger moves past the slop. */
  private inner class CapsuleFrame : FrameLayout(context) {
    private val slop = maxOf(ViewConfiguration.get(context).scaledTouchSlop, dp(8f))
    private var downX = 0f
    private var downY = 0f
    private var startX = 0
    private var startY = 0
    private var dragging = false

    override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
      track(event)
      return dragging
    }

    @SuppressLint("ClickableViewAccessibility") // The capsule's actions are its buttons.
    override fun onTouchEvent(event: MotionEvent): Boolean {
      track(event)
      return true
    }

    private fun track(event: MotionEvent) {
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downX = event.rawX
          downY = event.rawY
          startX = capsuleParams.x
          startY = capsuleParams.y
          dragging = false
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = event.rawX - downX
          val dy = event.rawY - downY
          if (!dragging && hypot(dx, dy) > slop) {
            dragging = true
            startDrag()
          }
          if (dragging) {
            moveCapsule(startX + dx.roundToInt(), startY + dy.roundToInt())
            updateHot()
          }
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          if (dragging) endDrag()
          dragging = false
        }
      }
    }
  }

  /** Clips the progress bar to the capsule's rounded side. */
  private inner class ClippedFrame : FrameLayout(context) {
    private val clip = Path()
    private val bounds = RectF()

    override fun dispatchDraw(canvas: Canvas) {
      val radius = height / 2f
      clip.reset()
      if (CapsulePlace.right) {
        bounds.set(0f, 0f, width + radius * 2, height.toFloat())
      } else {
        bounds.set(-radius * 2, 0f, width.toFloat(), height.toFloat())
      }
      clip.addRoundRect(bounds, radius, radius, Path.Direction.CW)
      canvas.save()
      canvas.clipPath(clip)
      super.dispatchDraw(canvas)
      canvas.restore()
    }
  }

  private fun overlayParams(touchable: Boolean) =
    WindowManager.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT,
      ViewGroup.LayoutParams.WRAP_CONTENT,
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
      } else {
        @Suppress("DEPRECATION")
        WindowManager.LayoutParams.TYPE_PHONE
      },
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
        WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
        if (touchable) 0 else WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
      PixelFormat.TRANSLUCENT
    ).apply {
      gravity = Gravity.TOP or Gravity.START
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        layoutInDisplayCutoutMode =
          WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      }
    }

  private fun attach(view: View, params: WindowManager.LayoutParams) {
    if (view.isAttachedToWindow || view.parent != null) return
    try {
      windows.addView(view, params)
    } catch (_: RuntimeException) {
      // The overlay permission was revoked meanwhile; the notification still offers everything.
    }
  }

  private fun detach(view: View) {
    view.animate().cancel()
    if (view.isAttachedToWindow || view.parent != null) {
      try {
        windows.removeViewImmediate(view)
      } catch (_: RuntimeException) {}
    }
  }

  private fun fadeOut(view: View) {
    if (!view.isAttachedToWindow) return
    view.animate().alpha(0f).setDuration(FADE_MS).withEndAction { detach(view) }.start()
  }

  private fun screen(): Rect =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      windows.currentWindowMetrics.bounds
    } else {
      val metrics = context.resources.displayMetrics
      Rect(0, 0, metrics.widthPixels, metrics.heightPixels)
    }

  private fun insets(): Rect =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val bars = windows.currentWindowMetrics.windowInsets.getInsetsIgnoringVisibility(
        WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()
      )
      Rect(bars.left, bars.top, bars.right, bars.bottom)
    } else {
      Rect(0, dp(24f), 0, dp(48f))
    }

  /** Runs once the view's next layout pass is done, when its size is known. */
  private fun View.afterLayout(block: () -> Unit) {
    addOnLayoutChangeListener(
      object : View.OnLayoutChangeListener {
        override fun onLayoutChange(
          view: View,
          left: Int,
          top: Int,
          right: Int,
          bottom: Int,
          oldLeft: Int,
          oldTop: Int,
          oldRight: Int,
          oldBottom: Int
        ) {
          view.removeOnLayoutChangeListener(this)
          block()
        }
      }
    )
    requestLayout()
  }

  private fun circle(color: Int) = GradientDrawable().apply {
    shape = GradientDrawable.OVAL
    setColor(color)
  }

  private fun rounded(color: Int, radius: Float) = GradientDrawable().apply {
    cornerRadius = radius
    setColor(color)
  }

  private fun dp(value: Float) = (value * density).roundToInt()
}
