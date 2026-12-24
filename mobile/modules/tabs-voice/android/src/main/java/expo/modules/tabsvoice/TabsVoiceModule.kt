package expo.modules.tabsvoice

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import org.json.JSONObject

class TabsVoiceModule : Module() {
    private val context: Context get() = requireNotNull(appContext.reactContext).applicationContext

    private fun service(mode: String) {
        val ctx = context
        val manager = ctx.getSystemService(NotificationManager::class.java)
        check(manager.areNotificationsEnabled() && (Build.VERSION.SDK_INT < 26 ||
            manager.getNotificationChannel(WakeService.CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE)) {
            "Turn on notifications for tabs so you can always see and stop Jarvis."
        }
        val intent = Intent(ctx, WakeService::class.java).putExtra("mode", mode)
        if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(intent) else ctx.startService(intent)
    }

    override fun definition() = ModuleDefinition {
        Name("TabsVoice")

        // Conversation
        Function("status") { VoiceEngine.status() }
        Function("muteWake") { value: Boolean -> VoiceEngine.muted = value }
        AsyncFunction("saveSession") { base: String, token: String ->
            Session.save(context, base, token)
            VoiceEngine.refresh(context)
        }
        Function("hasSession") { Session.load(context) != null }
        Function("wantsListening") { WakeService.prefs(context).getBoolean("listen", false) }
        AsyncFunction("listen") {
            WakeService.prefs(context).edit().putBoolean("listen", true).apply()
            service("wake")
        }
        AsyncFunction("talk") { mode: String -> service(if (mode == "note") "note" else "talk") }
        Function("finishTurn") { VoiceEngine.finishNow(context) }
        Function("cancelTurn") { VoiceEngine.cancelTurn() }
        Function("sensitivity") { WakeService.prefs(context).getInt("sensitivity", 1) }
        Function("setSensitivity") { value: Int ->
            WakeService.prefs(context).edit().putInt("sensitivity", value.coerceIn(0, 2)).apply()
            VoiceEngine.sensitivity = value.coerceIn(0, 2)
        }
        Function("disable") {
            WakeService.prefs(context).edit().putBoolean("listen", false).apply()
            VoiceEngine.disable(true)
            context.stopService(Intent(context, WakeService::class.java))
            Unit
        }
        /** Sign-out: remove the credential, alarms, unfinished notes, and focus data. */
        Function("forget") {
            Session.clear(context)
            Alarms.clear(context)
            NoteTaker.clear(context)
            FocusStore.clear(context)
        }

        // Dictation into the message box
        AsyncFunction("start") { VoiceEngine.start(context) }
        AsyncFunction("finish") { cancel: Boolean ->
            VoiceEngine.takeManual(cancel)?.let { VoiceEngine.save(context, it) }
        }

        // Speech
        Function("stopSpeech") { TabsSpeaker.stop() }
        AsyncFunction("speak") { text: String, promise: Promise ->
            TabsSpeaker.speak(context, text) { ok -> promise.resolve(ok) }
        }
        AsyncFunction("voices") { promise: Promise ->
            TabsSpeaker.options(context) { options -> promise.resolve(options) }
        }
        Function("chooseVoice") { id: String -> TabsSpeaker.choose(context, id) }

        // Notes that could not be finished
        AsyncFunction("leftoverNotes") { NoteTaker.leftovers(context) }
        Function("discardNote") { id: String -> NoteTaker.discard(context, id) }

        // Alarms and mail checks
        AsyncFunction("setReminders") { json: String -> Alarms.replace(context, JSONArray(json)) }
        AsyncFunction("setNudges") { json: String -> Alarms.nudges(context, JSONArray(json)) }
        AsyncFunction("setMailTimes") { times: List<String> -> Alarms.mailTimes(context, times.take(4)) }
        AsyncFunction("doneFromAlarms") { Alarms.done(context) }
        AsyncFunction("clearDone") { ids: List<String> -> Alarms.clearDone(context, ids) }

        // Focus
        AsyncFunction("focusState") {
            val live = FocusStore.session(context)
            val session = live?.let {
                JSONObject().put("start", it.start).put("until", it.until).put("strict", it.strict).put("label", it.label)
            }
            JSONObject().put("rules", JSONObject(FocusStore.rulesJson(context)))
                .put("session", session ?: JSONObject.NULL)
                .put("today", UsageReader.json(context, 0) ?: JSONObject.NULL).toString()
        }
        AsyncFunction("usageDays") { days: Int ->
            JSONArray((0 until days.coerceIn(1, 7)).mapNotNull { UsageReader.json(context, it) }).toString()
        }
        AsyncFunction("installedApps") {
            UsageReader.apps(context).map { mapOf("id" to it.app, "label" to it.label) }
        }
        AsyncFunction("setFocusRules") { json: String -> FocusStore.setRules(context, json) }
        AsyncFunction("startFocus") { minutes: Int, strict: Boolean, label: String ->
            FocusStore.start(context, minutes, strict, label)
        }
        AsyncFunction("stopFocus") { FocusStore.stop(context) }
        AsyncFunction("runCommand") { json: String -> FocusStore.command(context, JSONObject(json)) }

        // Permissions that Android only grants from its own screens
        Function("access") {
            mapOf(
                "usage" to UsageReader.allowed(context),
                "guard" to FocusStore.guardOn(context),
                "alarms" to Alarms.canBeExact(context),
                "battery" to context.getSystemService(PowerManager::class.java)
                    .isIgnoringBatteryOptimizations(context.packageName),
            )
        }
        Function("openAccess") { kind: String ->
            val own = Uri.parse("package:" + context.packageName)
            val intent = when (kind) {
                "usage" -> Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)
                "guard" -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                "alarms" -> if (Build.VERSION.SDK_INT >= 31) Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, own)
                    else Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, own)
                "battery" -> Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, own)
                else -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, own)
            }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            runCatching { context.startActivity(intent) }.onFailure {
                context.startActivity(Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            Unit
        }

        OnDestroy {
            TabsSpeaker.stop()
            VoiceEngine.muted = false
            VoiceEngine.takeManual(true)
        }
    }
}
