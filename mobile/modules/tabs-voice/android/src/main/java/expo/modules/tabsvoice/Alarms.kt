package expo.modules.tabsvoice

import android.app.*
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

/**
 * Reminders as real Android alarms. They fire with no internet, no push service, and the app
 * closed, and are set again after a restart. The list is a copy; the planner stays the source.
 */
internal object Alarms {
    private const val SLOTS = 70
    private const val REMIND = "tabs-reminders"
    private const val MAIL = "tabs-mail"
    private fun prefs(c: Context) = c.getSharedPreferences("tabs-alarms", Context.MODE_PRIVATE)
    private fun list(c: Context, key: String) =
        runCatching { JSONArray(prefs(c).getString(key, "[]")) }.getOrDefault(JSONArray())

    private fun items(array: JSONArray) = (0 until array.length()).map { array.getJSONObject(it) }

    /** Planner reminders: [{id, type, target, at (ms), title}]. */
    fun replace(context: Context, planner: JSONArray) {
        prefs(context).edit().putString("planner", planner.toString()).apply()
        schedule(context)
    }

    /** App nudges such as water. Kept apart so a planner sync can't remove them. */
    fun nudges(context: Context, list: JSONArray) {
        prefs(context).edit().putString("nudges", list.toString()).apply()
        schedule(context)
    }

    fun mailTimes(context: Context, times: List<String>) {
        prefs(context).edit().putString("mail", times.joinToString(",")).apply()
        scheduleMail(context)
    }

    private fun intent(context: Context, code: Int, item: JSONObject?) = PendingIntent.getBroadcast(
        context, code,
        Intent(context, AlarmReceiver::class.java).setAction("fire").putExtra("item", item?.toString()),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    fun canBeExact(context: Context) = Build.VERSION.SDK_INT < 31 ||
        context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()

    @Synchronized fun schedule(context: Context) {
        val manager = context.getSystemService(AlarmManager::class.java)
        val now = System.currentTimeMillis()
        val next = listOf("planner", "nudges", "snoozed").flatMap { items(list(context, it)) }
            .filter { it.optLong("at") > now }.sortedBy { it.optLong("at") }.take(SLOTS)
        for (slot in 0 until SLOTS) {
            val item = next.getOrNull(slot)
            val target = intent(context, 1000 + slot, item)
            manager.cancel(target)
            if (item != null) set(context, manager, item.getLong("at"), target)
        }
    }

    private fun set(context: Context, manager: AlarmManager, at: Long, target: PendingIntent) {
        try {
            if (canBeExact(context)) manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, target)
            else manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, target)
        } catch (_: SecurityException) {
            manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, target)
        }
    }

    fun scheduleMail(context: Context) {
        val manager = context.getSystemService(AlarmManager::class.java)
        val times = prefs(context).getString("mail", "").orEmpty().split(",").filter { it.contains(":") }
        for (slot in 0 until 4) {
            val target = PendingIntent.getBroadcast(context, 2000 + slot,
                Intent(context, AlarmReceiver::class.java).setAction("mail"),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            manager.cancel(target)
            val parts = times.getOrNull(slot)?.split(":")?.mapNotNull { it.toIntOrNull() } ?: continue
            if (parts.size != 2) continue
            val at = Calendar.getInstance().apply {
                set(Calendar.HOUR_OF_DAY, parts[0]); set(Calendar.MINUTE, parts[1]); set(Calendar.SECOND, 0)
                if (timeInMillis <= System.currentTimeMillis() + 1000) add(Calendar.DAY_OF_YEAR, 1)
            }
            set(context, manager, at.timeInMillis, target)
        }
    }

    private fun channel(context: Context, id: String, name: String): NotificationManager {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH)
                .apply { enableVibration(true); lockscreenVisibility = Notification.VISIBILITY_PRIVATE })
        }
        return manager
    }

    @Suppress("DEPRECATION")
    private fun builder(context: Context, channel: String) =
        if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, channel)
        else Notification.Builder(context).setPriority(Notification.PRIORITY_HIGH)

    @Suppress("DEPRECATION")
    fun show(context: Context, item: JSONObject) {
        val type = item.optString("type")
        val title = item.optString("title", "Reminder")
        val code = (item.optString("target") + type).hashCode()
        fun action(name: String, offset: Int) = PendingIntent.getBroadcast(context, code + offset,
            Intent(context, AlarmReceiver::class.java).setAction(name)
                .putExtra("item", item.toString()).putExtra("code", code),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val url = when (type) { "event" -> "tabs://calendar"; "nudge" -> "tabs://health"; else -> "tabs://tasks" }
        val note = builder(context, REMIND).setSmallIcon(android.R.drawable.ic_popup_reminder)
            .setContentTitle(title)
            .setContentText(when (type) { "event" -> "Coming up"; "nudge" -> "Tap to log it"; else -> "Due now" })
            .setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setCategory(Notification.CATEGORY_REMINDER)
            .setContentIntent(WakeService.open(context, url, code))
        if (type == "task") note.addAction(android.R.drawable.checkbox_on_background, "Done", action("done", 1))
        if (type != "nudge") note.addAction(android.R.drawable.ic_popup_sync, "Snooze 10 min", action("snooze", 2))
        channel(context, REMIND, "Reminders").notify(code, note.build())
        // Speak it only when Jarvis is on and the phone is unlocked, so nobody else hears it.
        val locked = context.getSystemService(KeyguardManager::class.java).isKeyguardLocked
        if (VoiceEngine.wake == "armed" && !locked && type != "nudge") {
            VoiceEngine.muted = true
            TabsSpeaker.speak(context, "Reminder. $title", false) { VoiceEngine.muted = false }
        }
    }

    fun mail(context: Context, id: String, title: String, body: String) {
        val note = builder(context, MAIL).setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentTitle("Needs you now: $title").setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body)).setAutoCancel(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(WakeService.open(context, "tabs://mail", id.hashCode())).build()
        channel(context, MAIL, "Urgent mail").notify(id.hashCode(), note)
    }

    @Synchronized fun snooze(context: Context, item: JSONObject) {
        val now = System.currentTimeMillis()
        val kept = items(list(context, "snoozed")).filter { it.optLong("at") > now }
        val next = JSONArray(kept + JSONObject(item.toString()).put("at", now + 600000))
        prefs(context).edit().putString("snoozed", next.toString()).apply()
        schedule(context)
    }

    /** Completed from a notification. Queued first, so it survives having no connection. */
    @Synchronized fun markDone(context: Context, target: String) {
        val next = JSONArray(done(context) + target)
        prefs(context).edit().putString("done", next.toString()).apply()
        listOf("planner", "snoozed").forEach { key ->
            val kept = items(list(context, key)).filter { it.optString("target") != target }
            prefs(context).edit().putString(key, JSONArray(kept).toString()).apply()
        }
        schedule(context)
    }

    fun done(context: Context): List<String> = list(context, "done").let { a -> (0 until a.length()).map { a.getString(it) } }

    @Synchronized fun clearDone(context: Context, targets: List<String>) {
        prefs(context).edit().putString("done", JSONArray(done(context) - targets.toSet()).toString()).apply()
    }

    fun clear(context: Context) {
        prefs(context).edit().clear().commit()
        schedule(context)
        scheduleMail(context)
    }
}

class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val item = intent.getStringExtra("item")?.let { runCatching { JSONObject(it) }.getOrNull() }
        val code = intent.getIntExtra("code", 0)
        when (intent.action) {
            "fire" -> { item?.let { Alarms.show(context, it) }; Alarms.schedule(context) }
            "snooze", "done" -> {
                context.getSystemService(NotificationManager::class.java).cancel(code)
                item ?: return
                if (intent.action == "snooze") Alarms.snooze(context, item)
                else { Alarms.markDone(context, item.optString("target")); SyncJob.start(context, false) }
            }
            "mail" -> { SyncJob.start(context, true); Alarms.scheduleMail(context) }
        }
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        Alarms.schedule(context)
        Alarms.scheduleMail(context)
        if (!WakeService.prefs(context).getBoolean("listen", false)) return
        // Android doesn't allow the microphone to start by itself after a restart.
        val manager = context.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(
            NotificationChannel(WakeService.CHANNEL, "Hey Jarvis", NotificationManager.IMPORTANCE_LOW))
        @Suppress("DEPRECATION")
        val note = (if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, WakeService.CHANNEL)
            else Notification.Builder(context))
            .setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentTitle("Turn Jarvis back on")
            .setContentText("Your phone restarted. Tap to listen for “Hey Jarvis” again.")
            .setAutoCancel(true).setContentIntent(WakeService.open(context, "tabs://chat", 3)).build()
        manager.notify(25742, note)
    }
}

/** Mail checks and queued "Done" taps. A job can wait out the free server's one-minute wake-up. */
class SyncJob : JobService() {
    @Volatile private var session: Session? = null

    override fun onStartJob(params: JobParameters): Boolean {
        val live = Session.load(this) ?: return false
        session = live
        Thread {
            var again = false
            for (target in Alarms.done(this)) {
                val reply = live.json("/v1/voice/done", JSONObject().put("task_id", target))
                if (reply.code in listOf(200, 404)) Alarms.clearDone(this, listOf(target)) else again = reply.code != 401
            }
            if (params.extras.getInt("mail") == 1) {
                val reply = live.json("/v1/voice/mail-check", JSONObject())
                if (reply.code == 200) {
                    val alerts = reply.json.optJSONArray("alerts") ?: JSONArray()
                    val seen = JSONArray()
                    val visible = getSystemService(NotificationManager::class.java).areNotificationsEnabled()
                    for (i in 0 until alerts.length()) {
                        if (!visible) break
                        val a = alerts.getJSONObject(i)
                        Alarms.mail(this, a.getString("id"), a.optString("title"), a.optString("body"))
                        seen.put(a.getString("id"))
                    }
                    if (seen.length() > 0) live.json("/v1/voice/mail-seen", JSONObject().put("ids", seen))
                } else if (reply.code != 401) again = true
            }
            if (!live.cancelled) jobFinished(params, again)
        }.start()
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean { session?.cancel(); return true }

    companion object {
        fun start(context: Context, mail: Boolean) {
            val job = JobInfo.Builder(if (mail) 7101 else 7102, ComponentName(context, SyncJob::class.java))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setExtras(android.os.PersistableBundle().apply { putInt("mail", if (mail) 1 else 0) })
                .setBackoffCriteria(60000, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
            if (Build.VERSION.SDK_INT >= 31) job.setExpedited(true)
            context.getSystemService(JobScheduler::class.java).schedule(job.build())
        }
    }
}
