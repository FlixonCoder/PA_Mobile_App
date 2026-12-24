package expo.modules.tabsvoice

import android.accessibilityservice.AccessibilityService
import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Notification
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.*
import android.view.Gravity
import android.view.accessibility.AccessibilityEvent
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import java.util.Calendar

/**
 * Sees which app is in front and steps in when the user's own rules say so. It reads only the
 * package name, plus whether a known short-video player is on screen in four apps. It never
 * reads text, and nothing it sees leaves this class.
 */
class FocusGuard : AccessibilityService() {
    private val handler = Handler(Looper.getMainLooper())
    private var current = ""
    private var since = 0L
    private var nudged = 0
    private var used = 0
    private var usedAt = 0L
    private var lastScan = 0L
    private var lastBlock = 0L

    private val players = mapOf(
        "com.google.android.youtube" to listOf("reel_recycler", "reel_player_page_container"),
        "com.instagram.android" to listOf("clips_viewer_view_pager", "clips_video_container"),
        "com.snapchat.android" to listOf("spotlight_container", "spotlight_view_pager"),
        "com.facebook.katana" to listOf("reels_viewer_container", "fb_shorts_viewer"),
    )

    override fun onServiceConnected() { handler.post(tick) }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        val app = event.packageName?.toString() ?: return
        if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            // Keyboards, system panels, and this app don't change what the user is doing.
            if (app != packageName && app != "com.android.systemui" && !app.contains("inputmethod") && app != current) {
                current = app
                since = SystemClock.elapsedRealtime()
                nudged = 0
                usedAt = 0
                check()
            }
        }
        if (app == current && app in players) scan(app)
    }

    override fun onInterrupt() {}

    private val tick = object : Runnable {
        override fun run() {
            runCatching { check() }
            handler.postDelayed(this, 15000)
        }
    }

    private fun check() {
        val app = current
        if (app.isEmpty()) return
        val rules = FocusStore.rules(this)
        val watched = app in rules.distracting || app in rules.limits
        if (!watched || !getSystemService(PowerManager::class.java).isInteractive) return
        val now = SystemClock.elapsedRealtime()
        if (app in rules.limits && now - usedAt > 14000) {
            usedAt = now
            used = UsageReader.today(this)?.apps?.find { it.app == app }?.minutes ?: 0
        }
        val verdict = FocusPolicy.decide(app, rules, FocusStore.session(this), used,
            FocusStore.graceUntil(this, app), FocusStore.extensions(this, app), Calendar.getInstance())
        if (verdict is Verdict.Block) { block(app, verdict); return }
        val minutes = ((now - since) / 60000).toInt()
        if (rules.nudge > 0 && app in rules.distracting && minutes >= rules.nudge * (nudged + 1)) {
            nudged = minutes / rules.nudge
            nudge(app, minutes)
        }
    }

    private fun label(app: String) = UsageReader.apps(this).find { it.app == app }?.label ?: "This app"

    private fun block(app: String, verdict: Verdict.Block) {
        if (SystemClock.elapsedRealtime() - lastBlock < 1500) return
        lastBlock = SystemClock.elapsedRealtime()
        performGlobalAction(GLOBAL_ACTION_HOME)
        current = ""
        startActivity(Intent(this, BlockActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
            .putExtra("app", app).putExtra("label", label(app))
            .putExtra("reason", verdict.reason).putExtra("extend", verdict.canExtend))
    }

    private fun scan(app: String) {
        val now = SystemClock.elapsedRealtime()
        if (now - lastScan < 600 || !FocusPolicy.blocksShorts(FocusStore.rules(this))) return
        lastScan = now
        val root = rootInActiveWindow ?: return
        val open = players.getValue(app).any { id ->
            root.findAccessibilityNodeInfosByViewId("$app:id/$id").any { it.isVisibleToUser }
        }
        if (open && now - lastBlock > 1200) {
            lastBlock = now
            performGlobalAction(GLOBAL_ACTION_BACK)
            Toast.makeText(this, "Short videos are blocked. That’s your rule.", Toast.LENGTH_SHORT).show()
        }
    }

    @Suppress("DEPRECATION")
    private fun nudge(app: String, minutes: Int) {
        val manager = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(
            NotificationChannel("tabs-nudge", "Scrolling nudges", NotificationManager.IMPORTANCE_HIGH))
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, "tabs-nudge") else Notification.Builder(this)
        manager.notify(25743, builder.setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle("$minutes minutes on ${label(app)}").setContentText("Still what you want to be doing?")
            .setAutoCancel(true).setTimeoutAfter(20000)
            .setContentIntent(WakeService.open(this, "tabs://focus", 4)).build())
    }

    override fun onDestroy() { handler.removeCallbacks(tick); super.onDestroy() }
}

/** The pause between an impulse and the app. More time is possible, but only after ten seconds. */
class BlockActivity : Activity() {
    private var timer: CountDownTimer? = null

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val app = intent.getStringExtra("app").orEmpty()
        val label = intent.getStringExtra("label") ?: "This app"
        val dp = resources.displayMetrics.density
        fun px(v: Int) = (v * dp).toInt()
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(px(32), px(32), px(32), px(48))
            setBackgroundColor(Color.parseColor("#070913"))
        }
        fun text(value: String, size: Float, color: String, top: Int) = TextView(this).apply {
            text = value; textSize = size; gravity = Gravity.CENTER
            setTextColor(Color.parseColor(color)); setPadding(0, px(top), 0, 0)
            column.addView(this)
        }
        fun button(value: String, fill: String, ink: String, top: Int) = Button(this).apply {
            text = value; isAllCaps = false; textSize = 16f; stateListAnimator = null
            setTextColor(Color.parseColor(ink))
            background = GradientDrawable().apply { cornerRadius = 26 * dp; setColor(Color.parseColor(fill)) }
            column.addView(this, LinearLayout.LayoutParams(-1, px(52)).apply { topMargin = px(top) })
        }
        text("$label can wait", 28f, "#FAFAFA", 0)
        text(intent.getStringExtra("reason").orEmpty(), 16f, "#AFBAD1", 10)
        FocusStore.describe(this)?.let { text(it, 14f, "#8693AF", 6) }
        button("Back to what matters", "#A7C8FF", "#081328", 36).setOnClickListener { home() }
        if (intent.getBooleanExtra("extend", false)) {
            val more = button("5 more minutes (10)", "#101625", "#8693AF", 12).apply { isEnabled = false }
            timer = object : CountDownTimer(10000, 1000) {
                override fun onTick(left: Long) { more.text = "5 more minutes (${left / 1000 + 1})" }
                override fun onFinish() {
                    more.text = "5 more minutes"
                    more.setTextColor(Color.parseColor("#AFBAD1"))
                    more.isEnabled = true
                }
            }.start()
            more.setOnClickListener {
                if (FocusStore.extend(this, app)) packageManager.getLaunchIntentForPackage(app)?.let { startActivity(it) }
                finish()
            }
        }
        setContentView(column)
    }

    private fun home() {
        startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        finish()
    }

    @Deprecated("Android calls this for the back gesture")
    override fun onBackPressed() = home()

    override fun onDestroy() { timer?.cancel(); super.onDestroy() }
}
