package expo.modules.t3voicetranscription

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.widget.Toast
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinitionBuilder
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

private const val CHANNEL_ID = "dictation"

/** Next to the delivery (0x7600), upload (0x7601) and silence (0x7602) notifications. */
private const val NOTIFICATION_ID = 0x7603
private const val ACTION_PREFIX = "expo.modules.t3voicetranscription.dictation."
private const val EXTRA_ACTION = "t3.dictation.action"
private const val PREFERENCES = "t3-dictation"
private const val OVERLAY_OFFERED = "overlay-offered"
internal const val DICTATION_EVENT = "onDictationAction"

/** Registered in dictationService.android.ts; it only waits, its job is keeping JS timers running. */
private const val JS_TASK_KEY = "T3Dictation"
private const val JS_TASK_MS = 60 * 60_000L

/** Patched in patches/expo-audio@58.0.12.patch to drop its own notification on request. */
private const val EXPO_RECORDING_SERVICE = "expo.modules.audio.service.AudioRecordingService"
private const val EXPO_RECORDING_ACTION = "expo.modules.audio.action."

internal class DictationLabels : Record {
  @Field val channel: String = "Dictation"

  @Field val dictation: String = "Dictation"

  @Field val pause: String = "Pause"

  @Field val resume: String = "Resume"

  @Field val retry: String = "Retry"

  @Field val send: String = "Send"

  @Field val discard: String = "Discard"

  @Field val undo: String = "Undo"

  @Field val discarded: String = "Dictation discarded"

  @Field val open: String = ""

  @Field val pauseHint: String = ""

  @Field val resumeHint: String = ""

  @Field val discardHint: String = ""

  @Field val dragHint: String = ""
}

/** Theme colors as Android color ints, so the capsule matches the app's theme. */
internal class DictationColors : Record {
  @Field val card: Double = 0xFFFFFFFF.toDouble()

  @Field val border: Double = 0xFFE4E4E7.toDouble()

  @Field val foreground: Double = 0xFF27272A.toDouble()

  @Field val muted: Double = 0xFF6F6F79.toDouble()

  @Field val danger: Double = 0xFFFCEBEC.toDouble()

  @Field val dangerForeground: Double = 0xFFC10007.toDouble()

  @Field val primary: Double = 0xFF1B4ED8.toDouble()

  @Field val inverse: Double = 0xFF27272A.toDouble()

  @Field val inverseText: Double = 0xFFFFFFFF.toDouble()
}

internal fun Double.asColor() = toLong().toInt()

/** What the app shows of its running dictation; the service mirrors it outside the app. */
internal class DictationState : Record {
  @Field val title: String = ""

  @Field val status: String = ""

  @Field val elapsedMs: Double = 0.0

  /** The time counts up: a piece is being recorded. */
  @Field val running: Boolean = false

  /** pause, resume, retry, busy or none. */
  @Field val toggle: String = "pause"

  @Field val paused: Boolean = false

  @Field val error: Boolean = false

  /** Discarded, while its undo is still offered. */
  @Field val discarded: Boolean = false

  /** The transcription of the paused pieces, 0..1; below 0 when nothing is pending. */
  @Field val progress: Double = -1.0

  @Field val enterCaption: String = ""

  @Field val caption: String = ""

  @Field val captionKey: Double = 0.0

  @Field val captionMs: Double = 2600.0

  /** Send works without the chat on screen; otherwise it opens the chat and sends there. */
  @Field val sendsInPlace: Boolean = true

  @Field val labels: DictationLabels = DictationLabels()

  @Field val colors: DictationColors = DictationColors()
}

/**
 * Holds the microphone for a whole dictation, pauses included, so a dictation resumed from the
 * notification or the floating capsule can record with the app in the background. Android only
 * grants that to a microphone service started while the app was on screen.
 */
class DictationService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action?.removePrefix(ACTION_PREFIX)
    if (action != null && action != intent.action) {
      dispatch(action)
      if (current !== this && !starting) stopSelf(startId)
    } else {
      start()
    }
    return START_NOT_STICKY
  }

  private fun start() {
    starting = false
    val type = enterForeground(state ?: lastShown ?: DictationState())
    if (type != null && state != null) {
      current = this
      if (type != ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC) shareMicrophone(this, held = true)
      showOverlayIfAway(this)
    } else {
      // Hidden while it was starting, or started again by Android in a new process.
      stopSelf()
    }
  }

  /**
   * startForegroundService obliges this call; a stop before it would crash the app. Returns the
   * service type it holds, null when Android refused both.
   */
  private fun enterForeground(shown: DictationState): Int? {
    val notification = dictationNotification(this, shown)
    val microphone = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      startForeground(NOTIFICATION_ID, notification)
      return microphone
    }
    return try {
      startForeground(NOTIFICATION_ID, notification, microphone)
      microphone
    } catch (_: SecurityException) {
      // The microphone was not granted while in use; keep the promise without holding it.
      try {
        startForeground(
          NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        )
        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
      } catch (_: RuntimeException) {
        null
      }
    }
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    stopSelf()
  }

  override fun onDestroy() {
    if (current === this) current = null
    shareMicrophone(this, held = false)
    overlay?.dismiss()
    overlay = null
    super.onDestroy()
  }

  /**
   * Runs on the main thread like the service's own callbacks, so [current] always matches what
   * Android has.
   */
  companion object {
    private var current: DictationService? = null
    private var starting = false
    private var state: DictationState? = null
    private var lastShown: DictationState? = null
    private var overlay: DictationOverlay? = null
    private var appVisible = true
    private var holdsMicrophone = false
    private var listener: ((String) -> Unit)? = null
    private val jsTimers = JsTimerHold(JS_TASK_KEY, JS_TASK_MS)
    private val main = Handler(Looper.getMainLooper())

    internal fun show(context: Context, next: DictationState, onAction: (String) -> Unit) {
      jsTimers.hold(context)
      main.post {
        listener = onAction
        state = next
        lastShown = next
        if (current != null) {
          context
            .getSystemService(NotificationManager::class.java)
            .notify(NOTIFICATION_ID, dictationNotification(context, next))
          showOverlayIfAway(context)
          return@post
        }
        // Only while on screen: from the background Android refuses the microphone.
        if (starting || !appVisible || !canRecord(context)) return@post
        starting = true
        try {
          val intent = Intent(context, DictationService::class.java)
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent)
          } else {
            context.startService(intent)
          }
        } catch (_: IllegalStateException) {
          starting = false
        } catch (_: SecurityException) {
          starting = false
        }
      }
    }

    internal fun hide(context: Context) {
      jsTimers.release(context)
      main.post {
        state = null
        overlay?.dismiss()
        overlay = null
        // A service still starting stops itself once it is in the foreground.
        if (current != null) {
          current = null
          // Still in the foreground here, so Android lets it start expo-audio's service.
          shareMicrophone(context, held = false)
          context.stopService(Intent(context, DictationService::class.java))
        }
        context.getSystemService(NotificationManager::class.java).cancel(NOTIFICATION_ID)
      }
    }

    internal fun appVisibilityChanged(context: Context, visible: Boolean) {
      main.post {
        appVisible = visible
        showOverlayIfAway(context)
      }
    }

    internal fun dispatch(action: String) {
      main.post { listener?.invoke(action) }
    }

    private fun showOverlayIfAway(context: Context) {
      val shown = state?.takeIf { current != null && !appVisible }
      if (shown == null || !canDrawOverlays(context)) {
        overlay?.dismiss()
        overlay = null
        return
      }
      val window = overlay ?: DictationOverlay(context.applicationContext) { dispatch(it) }
      overlay = window
      window.render(shown)
    }

    /**
     * expo-audio shows its own "Recording audio" notification for every recording; while this
     * service holds the microphone, the dictation notification stands in for it.
     */
    private fun shareMicrophone(context: Context, held: Boolean) {
      if (holdsMicrophone == held) return
      holdsMicrophone = held
      val action = if (held) "YIELD_FOREGROUND" else "RECLAIM_FOREGROUND"
      val intent = Intent(EXPO_RECORDING_ACTION + action)
      intent.setClassName(context, EXPO_RECORDING_SERVICE)
      runCatching { context.startService(intent) }
    }

    private fun canRecord(context: Context) =
      context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
        PackageManager.PERMISSION_GRANTED

    internal fun canDrawOverlays(context: Context) =
      Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)

    /** Opens the app; the extra tells the module which action brought it back. */
    internal fun openIntent(context: Context, action: String): Intent? =
      context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        putExtra(EXTRA_ACTION, action)
      }

    internal fun actionOf(intent: Intent): String? = intent.getStringExtra(EXTRA_ACTION)
  }
}

private fun dictationNotification(context: Context, state: DictationState): Notification {
  val labels = state.labels
  val manager = context.getSystemService(NotificationManager::class.java)
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
    manager.createNotificationChannel(
      NotificationChannel(CHANNEL_ID, labels.channel, NotificationManager.IMPORTANCE_LOW).apply {
        setShowBadge(false)
        setSound(null, null)
      }
    )
  }
  val builder =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(context, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(context)
    }
  builder
    .setSmallIcon(smallIcon(context))
    .setContentTitle(state.title)
    .setContentText(state.status)
    .setOngoing(true)
    .setOnlyAlertOnce(true)
    .setCategory(Notification.CATEGORY_SERVICE)
    .setColor(state.colors.primary.asColor())
  activityIntent(context, "open")?.let(builder::setContentIntent)
  if (state.running) {
    builder
      .setSubText(labels.dictation)
      .setUsesChronometer(true)
      .setShowWhen(true)
      .setWhen(System.currentTimeMillis() - state.elapsedMs.toLong())
  } else {
    builder.setSubText(
      "${labels.dictation} · ${formatDictationTime(state.elapsedMs)}"
    ).setShowWhen(false)
  }
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
    builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
  }
  if (state.discarded) {
    builder.addAction(
      action(context, R.drawable.dictation_undo, labels.undo, serviceIntent(context, "undo"))
    )
    return builder.build()
  }
  when (state.toggle) {
    "pause" -> builder.addAction(
      action(context, R.drawable.dictation_pause, labels.pause, serviceIntent(context, "toggle"))
    )
    "resume" -> builder.addAction(
      action(context, R.drawable.dictation_mic, labels.resume, serviceIntent(context, "toggle"))
    )
    "retry" -> builder.addAction(
      action(context, R.drawable.dictation_mic, labels.retry, serviceIntent(context, "toggle"))
    )
  }
  if (!state.error) {
    val send = if (state.sendsInPlace) {
      serviceIntent(
        context,
        "send"
      )
    } else {
      activityIntent(context, "send")
    }
    builder.addAction(action(context, R.drawable.dictation_send, labels.send, send))
  }
  builder.addAction(
    action(context, R.drawable.dictation_close, labels.discard, serviceIntent(context, "discard"))
  )
  return builder.build()
}

private fun action(context: Context, icon: Int, label: String, intent: PendingIntent?) =
  Notification.Action.Builder(Icon.createWithResource(context, icon), label, intent).build()

private fun serviceIntent(context: Context, action: String): PendingIntent =
  PendingIntent.getService(
    context,
    action.hashCode(),
    Intent(context, DictationService::class.java).setAction(ACTION_PREFIX + action),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
  )

/** Opening the app from a notification needs an activity intent: Android blocks trampolines. */
private fun activityIntent(context: Context, action: String): PendingIntent? =
  DictationService.openIntent(context, action)?.let {
    PendingIntent.getActivity(
      context,
      action.hashCode(),
      it,
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
  }

private fun smallIcon(context: Context): Int {
  val resources = context.resources
  for (name in listOf("agent_activity_mark", "notification_icon")) {
    @Suppress("DiscouragedApi") // Drawables of the app and of other modules have no R field here.
    val id = resources.getIdentifier(name, "drawable", context.packageName)
    if (id != 0) return id
  }
  return context.applicationInfo.icon
}

internal fun formatDictationTime(elapsedMs: Double): String {
  val seconds = (elapsedMs / 1000).toLong().coerceAtLeast(0)
  return "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"
}

/** The dictation's functions, kept out of [T3VoiceTranscriptionModule] for upstream syncs. */
internal fun ModuleDefinitionBuilder.defineDictation(module: Module) {
  val context = { requireNotNull(module.appContext.reactContext) }
  val preferences = { context().getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE) }

  Function("showDictation") { state: DictationState ->
    DictationService.show(context(), state) { action ->
      module.sendEvent(DICTATION_EVENT, mapOf("action" to action))
    }
  }

  Function("hideDictation") {
    DictationService.hide(context())
  }

  // A text toast, the one kind Android still shows for an app in the background.
  Function("announceDictation") { text: String ->
    Handler(Looper.getMainLooper()).post {
      Toast.makeText(context(), text, Toast.LENGTH_SHORT).show()
    }
  }

  Function("shouldOfferDictationOverlay") {
    !DictationService.canDrawOverlays(context()) &&
      !preferences().getBoolean(OVERLAY_OFFERED, false)
  }

  Function("declineDictationOverlay") {
    preferences().edit().putBoolean(OVERLAY_OFFERED, true).apply()
  }

  Function("requestDictationOverlay") {
    preferences().edit().putBoolean(OVERLAY_OFFERED, true).apply()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      val activity = module.appContext.currentActivity
      val intent =
        Intent(
          Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
          Uri.parse("package:${context().packageName}")
        )
      if (activity != null) {
        activity.startActivity(intent)
      } else {
        context().startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
    }
  }

  OnNewIntent { intent ->
    DictationService.actionOf(intent)?.let(DictationService::dispatch)
  }

  OnActivityEntersForeground {
    module.appContext.reactContext?.let { DictationService.appVisibilityChanged(it, true) }
  }

  OnActivityEntersBackground {
    module.appContext.reactContext?.let { DictationService.appVisibilityChanged(it, false) }
  }
}
