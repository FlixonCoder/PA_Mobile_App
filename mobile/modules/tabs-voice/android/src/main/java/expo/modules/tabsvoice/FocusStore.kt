package expo.modules.tabsvoice

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Process
import android.provider.Settings
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.*

/** Focus rules and sessions, stored on the phone and enforced without a connection. */
internal object FocusStore {
    private fun prefs(c: Context) = c.getSharedPreferences("tabs-focus", Context.MODE_PRIVATE)
    private fun day(at: Long = System.currentTimeMillis()) = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(at))

    fun rulesJson(context: Context): String = prefs(context).getString("rules", null) ?: "{}"

    fun rules(context: Context): FocusRules = parse(rulesJson(context))

    private fun minutes(text: String): Int = text.split(":").let { it[0].toInt() * 60 + it[1].toInt() }

    fun parse(text: String): FocusRules = runCatching {
        val json = JSONObject(text)
        val apps = json.optJSONArray("distracting") ?: JSONArray()
        val limits = json.optJSONObject("limits") ?: JSONObject()
        val plans = json.optJSONArray("schedules") ?: JSONArray()
        FocusRules(
            (0 until apps.length()).map { apps.getString(it) }.toSet(),
            limits.keys().asSequence().associateWith { limits.getInt(it) }.filterValues { it > 0 },
            json.optBoolean("shorts"),
            json.optInt("nudge"),
            (0 until plans.length()).map { plans.getJSONObject(it) }.filter { it.optBoolean("on", true) }.map { p ->
                val days = p.getJSONArray("days")
                Schedule((0 until days.length()).map { days.getInt(it) }.toSet(), minutes(p.getString("start")), minutes(p.getString("end")))
            },
        )
    }.getOrDefault(FocusRules())

    fun setRules(context: Context, text: String) {
        check(!(session(context)?.strict == true && FocusPolicy.loosens(rules(context), parse(text)))) {
            "Strict focus is on. You can add limits, but not remove them until it ends."
        }
        prefs(context).edit().putString("rules", JSONObject(text).toString()).apply()
    }

    fun session(context: Context): FocusSession? {
        val json = prefs(context).getString("session", null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return null
        val live = FocusSession(json.getLong("start"), json.getLong("until"), json.optBoolean("strict"), json.optString("label", "Focus"))
        if (System.currentTimeMillis() < live.until) return live
        credit(context, live.start, live.until)
        prefs(context).edit().remove("session").apply()
        return null
    }

    private fun credit(context: Context, start: Long, end: Long) {
        val key = "done:" + day(start)
        val total = prefs(context).getInt(key, 0) + ((end - start) / 60000).toInt()
        prefs(context).edit().putInt(key, total).apply()
    }

    fun focusMinutes(context: Context, date: String = day()): Int {
        val running = session(context)?.let { ((System.currentTimeMillis() - it.start) / 60000).toInt() } ?: 0
        return prefs(context).getInt("done:$date", 0) + if (date == day()) running else 0
    }

    fun start(context: Context, minutes: Int, strict: Boolean, label: String) {
        val now = System.currentTimeMillis()
        val current = session(context)
        val until = now + minutes.coerceIn(1, 480) * 60000L
        if (current?.strict == true) {
            check(until >= current.until) { "Strict focus is already on." }
        }
        if (current != null) credit(context, current.start, now)
        prefs(context).edit().putString("session", JSONObject().put("start", now).put("until", until)
            .put("strict", strict || current?.strict == true).put("label", label.ifBlank { "Focus" }).toString()).apply()
    }

    fun stop(context: Context) {
        val live = session(context) ?: return
        check(!live.strict) { "This is a strict session, so it runs until the timer ends." }
        credit(context, live.start, System.currentTimeMillis())
        prefs(context).edit().remove("session").apply()
    }

    fun graceUntil(context: Context, app: String) = prefs(context).getLong("grace:$app", 0)
    fun extensions(context: Context, app: String) = prefs(context).getInt("ext:${day()}:$app", 0)

    fun extend(context: Context, app: String): Boolean {
        val used = extensions(context, app)
        if (used >= FocusPolicy.MAX_EXTENSIONS || session(context)?.strict == true) return false
        prefs(context).edit().putLong("grace:$app", System.currentTimeMillis() + 5 * 60000)
            .putInt("ext:${day()}:$app", used + 1).apply()
        return true
    }

    fun describe(context: Context): String? = session(context)?.let {
        val left = ((it.until - System.currentTimeMillis()) / 60000) + 1
        "${it.label.take(40)}, $left min left${if (it.strict) ", strict" else ""}"
    }

    /** A spoken or typed request. Returns what to say if it could not be done. */
    fun command(context: Context, json: JSONObject): String? = try {
        when (json.optString("command")) {
            "start_focus" -> {
                start(context, json.getInt("minutes"), json.optBoolean("strict"), json.optString("label"))
                when {
                    !guardOn(context) -> "I've started the timer, but I can't block apps until you allow it. Open tabs, then Focus."
                    rules(context).distracting.isEmpty() -> "I've started the timer. Pick which apps to block in tabs, under Focus."
                    else -> null
                }
            }
            "stop_focus" -> { stop(context); null }
            "set_app_limit" -> {
                val name = json.getString("app").lowercase().filter { it.isLetterOrDigit() }
                val apps = UsageReader.apps(context)
                fun plain(s: String) = s.lowercase().filter { it.isLetterOrDigit() }
                val match = apps.find { plain(it.label) == name } ?: apps.find { plain(it.label).startsWith(name) }
                    ?: apps.find { name.length > 3 && plain(it.label).contains(name) }
                if (match == null) "I can't find an app called ${json.getString("app")} on this phone."
                else {
                    val all = JSONObject(rulesJson(context))
                    val limits = all.optJSONObject("limits") ?: JSONObject()
                    val minutes = json.getInt("minutes")
                    if (minutes > 0) limits.put(match.app, minutes) else limits.remove(match.app)
                    setRules(context, all.put("limits", limits).toString())
                    if (guardOn(context)) null else "I've saved the limit. Open tabs, then Focus, to let me enforce it."
                }
            }
            else -> null
        }
    } catch (e: IllegalStateException) { e.message } catch (_: Exception) { "I couldn't change that focus setting." }

    fun guardOn(context: Context): Boolean {
        val name = ComponentName(context, FocusGuard::class.java)
        val on = Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES).orEmpty()
        return on.split(":").any { ComponentName.unflattenFromString(it) == name }
    }

    fun clear(context: Context) { if (session(context)?.strict != true) prefs(context).edit().clear().apply() }
}

/** Screen time from Android's own usage log. Needs the "Usage access" permission. */
internal object UsageReader {
    class AppUse(val app: String, val label: String, val minutes: Int, val opens: Int)
    class Day(val date: String, val screenMin: Int, val pickups: Int, val distractingMin: Int, val apps: List<AppUse>)
    class Installed(val app: String, val label: String)

    @Volatile private var installed: List<Installed>? = null
    @Volatile private var installedAt = 0L

    @Suppress("DEPRECATION")
    fun allowed(context: Context): Boolean {
        val ops = context.getSystemService(AppOpsManager::class.java)
        return ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName) == AppOpsManager.MODE_ALLOWED
    }

    fun apps(context: Context): List<Installed> {
        installed?.takeIf { System.currentTimeMillis() - installedAt < 600000 }?.let { return it }
        val pm = context.packageManager
        val query = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        return pm.queryIntentActivities(query, 0).map { Installed(it.activityInfo.packageName, it.loadLabel(pm).toString()) }
            .distinctBy { it.app }.filter { it.app != context.packageName }.sortedBy { it.label.lowercase() }
            .also { installed = it; installedAt = System.currentTimeMillis() }
    }

    private fun midnight(back: Int) = Calendar.getInstance().apply {
        set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
        add(Calendar.DAY_OF_YEAR, -back)
    }.timeInMillis

    fun today(context: Context): Day? = day(context, 0)

    fun day(context: Context, back: Int): Day? {
        if (!allowed(context)) return null
        val start = midnight(back)
        val end = minOf(System.currentTimeMillis(), midnight(back - 1))
        val log = context.getSystemService(UsageStatsManager::class.java).queryEvents(start, end) ?: return null
        val events = ArrayList<UsageEvent>()
        val e = UsageEvents.Event()
        var pickups = 0
        while (log.hasNextEvent()) {
            log.getNextEvent(e)
            when (e.eventType) {
                1 -> events += UsageEvent(e.packageName, true, e.timeStamp) // ACTIVITY_RESUMED
                2, 23 -> events += UsageEvent(e.packageName, false, e.timeStamp) // PAUSED, STOPPED
                18 -> pickups++ // KEYGUARD_HIDDEN
                26 -> events += events.filter { it.opened }.map { it.app }.distinct() // DEVICE_SHUTDOWN
                    .map { UsageEvent(it, false, e.timeStamp) }
            }
        }
        val labels = apps(context).associate { it.app to it.label }
        val distracting = FocusStore.rules(context).distracting
        // Only apps with a launcher icon count, which leaves out the home screen and keyboard.
        val used = UsageMath.totals(events, start, end).filter { it.key in labels && it.value.minutes > 0 }
            .map { (app, t) -> AppUse(app, labels.getValue(app), t.minutes, t.opens) }.sortedByDescending { it.minutes }
        val date = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(start))
        return Day(date, used.sumOf { it.minutes }, pickups, used.filter { it.app in distracting }.sumOf { it.minutes }, used)
    }

    fun json(context: Context, back: Int): JSONObject? = day(context, back)?.let { d ->
        JSONObject().put("day", d.date).put("screen_min", d.screenMin).put("pickups", d.pickups)
            .put("distracting_min", d.distractingMin).put("focus_min", FocusStore.focusMinutes(context, d.date))
            .put("apps", JSONArray(d.apps.take(25).map {
                JSONObject().put("id", it.app).put("app", it.label).put("minutes", it.minutes).put("opens", it.opens)
            }))
    }
}
