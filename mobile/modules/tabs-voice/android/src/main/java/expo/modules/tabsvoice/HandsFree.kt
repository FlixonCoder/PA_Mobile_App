package expo.modules.tabsvoice

import org.json.JSONObject
import java.net.URL
import java.util.concurrent.Executors
import javax.net.ssl.HttpsURLConnection

// Ephemeral, voice-only credential. No Supabase refresh token or voice file on disk.
internal class HandsFree(private val base: String, private val token: String) {
    @Volatile private var cancelled = false
    @Volatile private var connection: HttpsURLConnection? = null

    fun cancel() {
        cancelled = true
        val active = connection
        if (active != null) worker.execute { active.disconnect() }
    }

    fun ask(wav: ByteArray, reply: (String, Boolean) -> Unit) {
        worker.execute {
            if (cancelled) return@execute
            var expired = false
            val answer = try {
                val target = URL("$base/v1/chat/hands-free")
                val http = target.openConnection() as HttpsURLConnection
                connection = http
                http.requestMethod = "POST"
                http.instanceFollowRedirects = false
                http.connectTimeout = 15000
                http.readTimeout = 65000
                http.doOutput = true
                http.setFixedLengthStreamingMode(wav.size)
                http.setRequestProperty("Authorization", "Bearer $token")
                http.setRequestProperty("Content-Type", "audio/wav")
                if (cancelled) return@execute
                http.outputStream.use { it.write(wav) }
                when (http.responseCode) {
                    200 -> http.inputStream.bufferedReader().use { JSONObject(it.readText()).getString("answer") }
                    401 -> {
                        expired = true
                        "Your voice session expired. Please reopen Tabs and turn on hands free."
                    }
                    422 -> "I missed that. Please say Hey Tabs and ask again."
                    429 -> "I'm getting too many requests. Please try again in a moment."
                    else -> "I'm having trouble connecting. Please try again."
                }
            } catch (_: Exception) {
                "I couldn't reach the server. Please check your connection."
            } finally {
                connection?.disconnect()
                connection = null
            }
            if (!cancelled) reply(answer, expired)
        }
    }

    companion object { private val worker = Executors.newFixedThreadPool(2) }
}
