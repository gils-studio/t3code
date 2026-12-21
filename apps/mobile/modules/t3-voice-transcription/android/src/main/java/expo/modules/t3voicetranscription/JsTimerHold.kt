package expo.modules.t3voicetranscription

import android.content.Context
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext

/**
 * React Native stops JS timers once the app is paused, unless a headless JS task runs. Each hold
 * runs its own task, registered in JS under [taskKey], which only waits until it is released.
 */
internal class JsTimerHold(private val taskKey: String, private val timeoutMs: Long) {
  private var taskId: Int? = null

  /** Starts the task, or a new one once the last ran out. */
  fun hold(context: Context) {
    val reactContext = context as? ReactContext ?: return
    UiThreadUtil.runOnUiThread {
      val tasks = HeadlessJsTaskContext.getInstance(reactContext)
      if (taskId?.let(tasks::isTaskRunning) == true) return@runOnUiThread
      taskId =
        try {
          tasks.startTask(
            HeadlessJsTaskConfig(
              taskKey,
              Arguments.createMap(),
              timeoutMs,
              isAllowedInForeground = true
            )
          )
        } catch (_: RuntimeException) {
          null
        }
    }
  }

  fun release(context: Context) {
    val reactContext = context as? ReactContext ?: return
    UiThreadUtil.runOnUiThread {
      val tasks = HeadlessJsTaskContext.getInstance(reactContext)
      taskId?.takeIf(tasks::isTaskRunning)?.let(tasks::finishTask)
      taskId = null
    }
  }
}
