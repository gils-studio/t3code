package expo.modules.t3voicetranscription

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.modules.ModuleDefinitionBuilder

private const val CHANNEL_ID = "voice-delivery"
private const val NOTIFICATION_ID = 0x7600
private const val EXTRA_TITLE = "title"
private const val EXTRA_TEXT = "text"
private const val EXTRA_PROCESS = "process"

/** Tells a start from this process apart from one Android redelivers into a new process. */
private val PROCESS_TOKEN = java.util.UUID.randomUUID().toString()

/** Registered in voiceUpload.android.ts; it only waits, its job is keeping JS timers running. */
private const val JS_TASK_KEY = "T3VoiceDelivery"

/** Matches the outbox's background polling; past it the app waits until it is opened again. */
private const val MAX_RUN_MS = 30 * 60_000L

internal fun voiceDeliveryNotification(
  context: Context,
  title: String,
  text: String
): Notification {
  val manager = context.getSystemService(NotificationManager::class.java)
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
    manager.createNotificationChannel(
      NotificationChannel(CHANNEL_ID, "Sending voice messages", NotificationManager.IMPORTANCE_LOW)
    )
  }
  val builder =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(context, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(context)
    }
  val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
  return builder
    .setSmallIcon(context.applicationInfo.icon)
    .setContentTitle(title)
    .setContentText(text)
    .setOngoing(true)
    .setOnlyAlertOnce(true)
    .apply {
      if (launch != null) {
        setContentIntent(
          PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE)
        )
      }
    }
    .build()
}

/**
 * Keeps the app process, and with it the JS outbox, alive while a sent voice message still
 * depends on this phone, so it is delivered with the screen locked or the app put away.
 */
class VoiceDeliveryService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null
  private val handler = Handler(Looper.getMainLooper())

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val notification =
      voiceDeliveryNotification(
        this,
        intent?.getStringExtra(EXTRA_TITLE) ?: "Sending voice message",
        intent?.getStringExtra(EXTRA_TEXT) ?: ""
      )
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        )
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (_: IllegalStateException) {
      // The app went to the background between the start and now; the next foreground retries.
      stop()
      return START_NOT_STICKY
    }
    // A process that died before this start ran makes Android start it again in a new process,
    // where no outbox runs to ever hide it. Android requires the startForeground above even then.
    if (intent?.getStringExtra(EXTRA_PROCESS) != PROCESS_TOKEN) {
      // By its id, so a start this process sent meanwhile keeps the service.
      stopSelf(startId)
    } else {
      current = this
      holdWhileDelivering()
    }
    // A killed process takes the outbox with it; restarting only the service would help nobody.
    return START_NOT_STICKY
  }

  private fun holdWhileDelivering() {
    if (wakeLock == null) {
      wakeLock =
        getSystemService(PowerManager::class.java)
          .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "t3code:voice-delivery")
          .apply { acquire(MAX_RUN_MS) }
      handler.postDelayed({ stop() }, MAX_RUN_MS)
    }
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    stop()
  }

  /** Forgotten before it stops, so no update lands on a notification that is going away. */
  private fun stop() {
    if (current === this) current = null
    stopSelf()
  }

  override fun onDestroy() {
    if (current === this) current = null
    handler.removeCallbacksAndMessages(null)
    wakeLock?.takeIf { it.isHeld }?.release()
    wakeLock = null
    super.onDestroy()
  }

  /**
   * show and hide run on the main thread like the service's own callbacks, so [current] always
   * matches what Android has: a stopped instance can neither be updated nor kept as running.
   */
  companion object {
    private var current: VoiceDeliveryService? = null
    private var jsTaskId: Int? = null
    private val main = Handler(Looper.getMainLooper())

    fun show(context: Context, title: String, text: String) {
      keepJsTimersRunning(context)
      main.post {
        // Starting a foreground service from the background is refused; updating its notification is not.
        if (current != null) {
          context
            .getSystemService(NotificationManager::class.java)
            .notify(NOTIFICATION_ID, voiceDeliveryNotification(context, title, text))
          return@post
        }
        val intent =
          Intent(context, VoiceDeliveryService::class.java)
            .putExtra(EXTRA_TITLE, title)
            .putExtra(EXTRA_TEXT, text)
            .putExtra(EXTRA_PROCESS, PROCESS_TOKEN)
        try {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent)
          } else {
            context.startService(intent)
          }
        } catch (_: IllegalStateException) {
          // Refused in the background; the outbox shows it again once the app is in the foreground.
        } catch (_: SecurityException) {}
      }
    }

    /** Stops unconditionally: a service or notification left over from any earlier state goes too. */
    fun hide(context: Context) {
      releaseJsTimers(context)
      main.post {
        current = null
        context.stopService(Intent(context, VoiceDeliveryService::class.java))
        context.getSystemService(NotificationManager::class.java).cancel(NOTIFICATION_ID)
      }
    }

    /**
     * React Native stops JS timers once the app is paused, unless a headless JS task runs. The
     * outbox polls with timers, so without this a held message waits until the app is opened.
     */
    private fun keepJsTimersRunning(context: Context) {
      val reactContext = context as? ReactContext ?: return
      UiThreadUtil.runOnUiThread {
        val tasks = HeadlessJsTaskContext.getInstance(reactContext)
        if (jsTaskId?.let(tasks::isTaskRunning) == true) return@runOnUiThread
        jsTaskId =
          try {
            tasks.startTask(
              HeadlessJsTaskConfig(
                JS_TASK_KEY,
                Arguments.createMap(),
                MAX_RUN_MS,
                isAllowedInForeground = true
              )
            )
          } catch (_: RuntimeException) {
            null
          }
      }
    }

    private fun releaseJsTimers(context: Context) {
      val reactContext = context as? ReactContext ?: return
      UiThreadUtil.runOnUiThread {
        jsTaskId?.let(HeadlessJsTaskContext.getInstance(reactContext)::finishTask)
        jsTaskId = null
      }
    }
  }
}

/** The fork's upload and delivery functions, kept out of [T3VoiceTranscriptionModule] for upstream syncs. */
internal fun ModuleDefinitionBuilder.defineVoiceDelivery(context: () -> Context) {
  Function("enqueueUpload") {
      id: String,
      audioUri: String,
      metaUri: String,
      endpointUri: String,
      path: String
    ->
    VoiceUploadWorker.enqueue(context(), id, audioUri, metaUri, endpointUri, path)
  }

  Function("showDelivery") { title: String, text: String ->
    VoiceDeliveryService.show(context(), title, text)
  }

  Function("hideDelivery") {
    VoiceDeliveryService.hide(context())
  }
}
