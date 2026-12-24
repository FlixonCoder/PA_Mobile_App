package expo.modules.tabsvoice

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** The voice-only credential. Encrypted with a key that never leaves the phone's keystore. */
internal class Session(val base: String, val token: String) {
    class Reply(val code: Int, val json: JSONObject)

    @Volatile private var live: HttpURLConnection? = null
    @Volatile var cancelled = false
        private set

    fun cancel() {
        cancelled = true
        val open = live ?: return
        Thread { runCatching { open.disconnect() } }.start()
    }

    /** Blocking. Code 0 means the server could not be reached. */
    fun post(path: String, type: String, body: ByteArray, state: String? = null): Reply {
        if (cancelled) return Reply(-1, JSONObject())
        var http: HttpURLConnection? = null
        return try {
            http = URL(base + path).openConnection() as HttpURLConnection
            live = http
            http.requestMethod = "POST"
            http.instanceFollowRedirects = false
            http.connectTimeout = 15000
            http.readTimeout = 75000 // A sleeping free server takes about a minute to wake.
            http.doOutput = true
            http.setFixedLengthStreamingMode(body.size)
            http.setRequestProperty("Authorization", "Bearer $token")
            http.setRequestProperty("Content-Type", type)
            if (state != null) http.setRequestProperty("X-Tabs-State", state)
            http.outputStream.use { it.write(body) }
            val code = http.responseCode
            val text = if (code == 200) http.inputStream.bufferedReader().use { it.readText() } else ""
            Reply(code, if (text.isEmpty()) JSONObject() else JSONObject(text))
        } catch (_: Exception) {
            Reply(if (cancelled) -1 else 0, JSONObject())
        } finally {
            http?.disconnect()
            live = null
        }
    }

    fun json(path: String, body: JSONObject) =
        post(path, "application/json", body.toString().toByteArray())

    companion object {
        private const val KEY = "tabs-voice"
        private fun prefs(c: Context) = c.getSharedPreferences("tabs-session", Context.MODE_PRIVATE)

        private fun key(): SecretKey {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            (store.getKey(KEY, null) as? SecretKey)?.let { return it }
            val use = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
                init(KeyGenParameterSpec.Builder(KEY, use)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
                generateKey()
            }
        }

        fun save(context: Context, base: String, token: String) {
            require(base.startsWith("https://")) { "Connect a secure backend first." }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
            val data = cipher.iv + cipher.doFinal(token.toByteArray())
            prefs(context).edit().putString("base", base)
                .putString("token", Base64.encodeToString(data, Base64.NO_WRAP)).apply()
        }

        fun load(context: Context): Session? = try {
            val base = prefs(context).getString("base", null)
            val data = prefs(context).getString("token", null)?.let { Base64.decode(it, Base64.NO_WRAP) }
            if (base == null || data == null) null else {
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, data, 0, 12))
                Session(base, String(cipher.doFinal(data, 12, data.size - 12)))
            }
        } catch (_: Exception) { null }

        fun clear(context: Context) = prefs(context).edit().clear().apply()
    }
}
