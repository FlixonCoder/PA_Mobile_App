package expo.modules.tabsvoice

import android.app.*
import android.content.Intent
import android.net.Uri
import android.os.*

class WakeService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private var displayed = ""
    private var power: PowerManager.WakeLock? = null
    private val notifications get() = getSystemService(NotificationManager::class.java)

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == "stop") {
            VoiceEngine.disable()
            stopSelf()
            return START_NOT_STICKY
        }
        if (Build.VERSION.SDK_INT >= 26) {
            notifications.createNotificationChannel(NotificationChannel(
                CHANNEL, "Hey Tabs", NotificationManager.IMPORTANCE_LOW
            ))
        }
        startForeground(ID, notification("loading"))
        displayed = "loading"
        if (power == null) {
            power = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "tabs:keyword").apply { acquire() }
        }
        VoiceEngine.enable(this)
        handler.removeCallbacks(refresh)
        handler.post(refresh)
        return START_NOT_STICKY
    }

    private val refresh = object : Runnable {
        override fun run() {
            val state = VoiceEngine.wake
            if (state == "off" || !notifications.areNotificationsEnabled()) {
                stopSelf()
                return
            }
            if (displayed != state) {
                displayed = state
                notifications.notify(ID, notification(state))
            }
            handler.postDelayed(this, 500)
        }
    }

    @Suppress("DEPRECATION")
    private fun notification(state: String): Notification {
        val open = Intent(Intent.ACTION_VIEW, Uri.parse("tabs://chat"))
            .setPackage(packageName).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val stop = Intent(this, WakeService::class.java).setAction("stop")
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val text = when (state) {
            "loading" -> "Starting local wake detection…"
            "thinking" -> "Getting your answer…"
            "speaking" -> "Speaking the reply…"
            "command" -> "Listening for your command…"
            "ready" -> "Open chat to review your voice draft within 5 minutes."
            else -> if (VoiceEngine.automatic) "Hands-free on · Say “Hey Tabs” to ask aloud."
                else "Listening for “Hey Tabs” on this phone."
        }
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL)
            else Notification.Builder(this)
        return builder.setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("Hey Tabs").setContentText(text)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setOngoing(true).setOnlyAlertOnce(true)
            .setContentIntent(PendingIntent.getActivity(this, 0, open, flags))
            .addAction(android.R.drawable.ic_delete, "Stop", PendingIntent.getService(this, 1, stop, flags))
            .build()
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
    }
}
