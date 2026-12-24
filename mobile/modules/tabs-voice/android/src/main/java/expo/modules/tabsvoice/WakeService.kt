package expo.modules.tabsvoice

import android.app.*
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.*

/** Keeps the microphone available with a visible notification, also after the app is swiped away. */
class WakeService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private var displayed = ""
    private var power: PowerManager.WakeLock? = null
    private val notifications get() = getSystemService(NotificationManager::class.java)

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            "stop" -> {
                prefs(this).edit().putBoolean("listen", false).apply()
                VoiceEngine.disable()
                stopSelf()
                return START_NOT_STICKY
            }
            "done" -> { VoiceEngine.finishNow(this); return START_NOT_STICKY }
        }
        if (Build.VERSION.SDK_INT >= 26) {
            notifications.createNotificationChannel(
                NotificationChannel(CHANNEL, "Hey Jarvis", NotificationManager.IMPORTANCE_LOW))
        }
        try {
            startForeground(ID, notification("loading"))
        } catch (_: Exception) {
            // Android only lets an open app start the microphone.
            stopSelf()
            return START_NOT_STICKY
        }
        displayed = "loading"
        if (power == null) {
            power = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "tabs:voice").apply { acquire() }
        }
        VoiceEngine.sensitivity = prefs(this).getInt("sensitivity", 1)
        VoiceEngine.enable(this, intent?.getStringExtra("mode") ?: "wake")
        handler.removeCallbacks(refresh)
        handler.post(refresh)
        return START_NOT_STICKY
    }

    private val refresh = object : Runnable {
        override fun run() {
            val state = VoiceEngine.shown
            if (state == "off" || !notifications.areNotificationsEnabled()) { stopSelf(); return }
            if (displayed != state) {
                displayed = state
                notifications.notify(ID, notification(state))
            }
            handler.postDelayed(this, 500)
        }
    }

    @Suppress("DEPRECATION")
    private fun notification(state: String): Notification {
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        fun action(name: String, code: Int) = PendingIntent.getService(this, code,
            Intent(this, WakeService::class.java).setAction(name), flags)
        val text = when (state) {
            "loading" -> "Getting ready…"
            "command" -> "Listening…"
            "note" -> "Taking down your idea. Pause when you’re done."
            "thinking" -> "Thinking…"
            "saving" -> "Saving your note…"
            "speaking" -> "Speaking…"
            else -> "Say “Hey Jarvis”"
        }
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
        builder.setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("Jarvis").setContentText(text)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open(this, "tabs://chat", 0))
        if (state == "command" || state == "note") {
            builder.addAction(android.R.drawable.ic_menu_send, "Done", action("done", 2))
        }
        return builder.addAction(android.R.drawable.ic_delete, "Turn off", action("stop", 1)).build()
    }

    override fun onDestroy() {
        handler.removeCallbacks(refresh)
        VoiceEngine.disable()
        power?.let { if (it.isHeld) it.release() }
        power = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    companion object {
        const val CHANNEL = "tabs-voice"
        private const val ID = 25741
        fun prefs(c: Context) = c.getSharedPreferences("tabs-voice", Context.MODE_PRIVATE)

        fun open(context: Context, url: String, code: Int): PendingIntent = PendingIntent.getActivity(
            context, code,
            Intent(Intent.ACTION_VIEW, Uri.parse(url)).setPackage(context.packageName)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
}
