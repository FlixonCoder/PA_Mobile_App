package expo.modules.tabsvoice

import java.util.Calendar

/** Plain rules with no Android classes, so every case can be tested on a computer. */
internal data class Schedule(val days: Set<Int>, val start: Int, val end: Int) // Calendar days, minutes

internal data class FocusRules(
    val distracting: Set<String> = emptySet(),
    val limits: Map<String, Int> = emptyMap(),
    val shorts: Boolean = false,
    val nudge: Int = 0,
    val schedules: List<Schedule> = emptyList(),
)

internal data class FocusSession(val start: Long, val until: Long, val strict: Boolean, val label: String)

internal sealed interface Verdict {
    object Allow : Verdict
    data class Block(val reason: String, val canExtend: Boolean) : Verdict
}

internal object FocusPolicy {
    /** Is a scheduled block running? A window such as 22:00 to 06:00 belongs to the day it began. */
    fun scheduled(rules: FocusRules, now: Calendar): Boolean {
        val minute = now.get(Calendar.HOUR_OF_DAY) * 60 + now.get(Calendar.MINUTE)
        val today = now.get(Calendar.DAY_OF_WEEK)
        val yesterday = if (today == 1) 7 else today - 1
        return rules.schedules.any { s ->
            if (s.start < s.end) today in s.days && minute in s.start until s.end
            else (today in s.days && minute >= s.start) || (yesterday in s.days && minute < s.end)
        }
    }

    fun decide(
        app: String, rules: FocusRules, session: FocusSession?, usedMinutes: Int,
        graceUntil: Long, extensions: Int, now: Calendar,
    ): Verdict {
        val at = now.timeInMillis
        val live = session?.takeIf { at < it.until }
        val distracting = app in rules.distracting
        if (live != null && distracting) {
            if (live.strict) return Verdict.Block("${live.label} is on", false)
            if (at < graceUntil) return Verdict.Allow
            return Verdict.Block("${live.label} is on", extensions < MAX_EXTENSIONS)
        }
        if (at < graceUntil) return Verdict.Allow
        val more = extensions < MAX_EXTENSIONS
        if (distracting && scheduled(rules, now)) return Verdict.Block("This is your quiet time", more)
        val limit = rules.limits[app] ?: return Verdict.Allow
        if (usedMinutes >= limit) return Verdict.Block("You’ve used your $limit minutes for today", more)
        return Verdict.Allow
    }

    /** Short-video feeds are blocked whenever the switch is on, or for listed apps during focus. */
    fun blocksShorts(rules: FocusRules) = rules.shorts

    /** During a strict session rules can be tightened but never loosened. */
    fun loosens(old: FocusRules, new: FocusRules): Boolean =
        !new.distracting.containsAll(old.distracting) || (old.shorts && !new.shorts) ||
            old.limits.any { (app, minutes) -> (new.limits[app] ?: Int.MAX_VALUE) > minutes } ||
            !new.schedules.containsAll(old.schedules)

    const val MAX_EXTENSIONS = 2
}

internal class UsageEvent(val app: String, val opened: Boolean, val at: Long)

internal class AppTotal(val minutes: Int, val opens: Int)

internal object UsageMath {
    /** Foreground time per app. Handles an app open at midnight and one still open now. */
    fun totals(events: List<UsageEvent>, start: Long, end: Long): Map<String, AppTotal> {
        val since = HashMap<String, Long>()
        val time = HashMap<String, Long>()
        val opens = HashMap<String, Int>()
        val seen = HashSet<String>()
        var last = ""
        for (e in events) {
            if (e.opened) {
                if (e.app !in since) since[e.app] = maxOf(e.at, start)
                if (e.app != last) opens[e.app] = (opens[e.app] ?: 0) + 1
                last = e.app
            } else {
                val from = since.remove(e.app) ?: if (e.app !in seen) start else null
                if (from != null) time[e.app] = (time[e.app] ?: 0) + maxOf(0, e.at - from)
            }
            seen += e.app
        }
        for ((app, from) in since) time[app] = (time[app] ?: 0) + maxOf(0, end - from)
        return time.mapValues { (app, ms) -> AppTotal(Math.round(ms / 60000.0).toInt(), opens[app] ?: 0) }
    }
}
