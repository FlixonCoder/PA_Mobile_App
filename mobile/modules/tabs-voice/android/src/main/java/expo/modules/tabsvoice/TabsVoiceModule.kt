package expo.modules.tabsvoice

import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Intent
import android.os.Build
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class TabsVoiceModule : Module() {
    private val context get() = requireNotNull(appContext.reactContext).applicationContext

    override fun definition() = ModuleDefinition {
        Name("TabsVoice")
        Function("status") { VoiceEngine.status() }
        Function("muteWake") { value: Boolean -> VoiceEngine.muted = value }
        Function("stopSpeech") { TabsSpeaker.stop() }
        AsyncFunction("speak") { text: String, promise: Promise ->
            TabsSpeaker.speak(context, text) { ok -> promise.resolve(ok) }
        }
        AsyncFunction("voices") { promise: Promise ->
            TabsSpeaker.options(context) { options -> promise.resolve(options) }
        }
        Function("chooseVoice") { id: String -> TabsSpeaker.choose(context, id) }
        AsyncFunction("start") { VoiceEngine.start(context) }
        AsyncFunction("finish") { wake: Boolean, cancel: Boolean ->
            val ctx = context
            if (wake && !cancel) {
                check(appContext.currentActivity != null &&
                    !ctx.getSystemService(KeyguardManager::class.java).isKeyguardLocked) {
                    "Unlock your phone to transcribe."
                }
            }
            VoiceEngine.take(wake, cancel)?.let { VoiceEngine.save(ctx, it) }
        }
        AsyncFunction("enable") { base: String, token: String ->
            val ctx = context
            val manager = ctx.getSystemService(NotificationManager::class.java)
            check(manager.areNotificationsEnabled() && (Build.VERSION.SDK_INT < 26 ||
                manager.getNotificationChannel(WakeService.CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE)) {
                "Enable Tabs notifications in Settings to use Hey Tabs."
            }
            check(token.isEmpty() || base.startsWith("https://"))
            VoiceEngine.configure(base, token)
            val intent = Intent(ctx, WakeService::class.java)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(intent)
            else ctx.startService(intent)
            Unit
        }
        Function("disable") {
            VoiceEngine.disable(true)
            context.stopService(Intent(context, WakeService::class.java))
            Unit
        }
        OnDestroy {
            TabsSpeaker.stop()
            VoiceEngine.muted = false
            VoiceEngine.take(false, true)
        }
    }
}
