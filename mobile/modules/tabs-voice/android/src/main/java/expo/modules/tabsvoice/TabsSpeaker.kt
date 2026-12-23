package expo.modules.tabsvoice

import android.content.Context
import android.media.AudioAttributes
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import java.util.Locale

// All access to the shared Android speech engine is serialized on the main looper.
internal object TabsSpeaker {
    private val main = Handler(Looper.getMainLooper())
    private var engine: TextToSpeech? = null
    private val pending = mutableListOf<(TextToSpeech?) -> Unit>()
    private var starting = false
    private var serial = 0L
    private var playing: String? = null
    private var wakePlayback = false
    private var callback: ((Boolean) -> Unit)? = null
    private var voices = listOf<Voice>()
    private var selected = ""
    private var generation = 0
    private var wakeGeneration = 0

    private fun ready(context: Context, task: (TextToSpeech?) -> Unit) {
        val current = engine
        if (current != null && !starting) { task(current); return }
        pending.add(task)
        if (starting) return
        starting = true
        fun complete(tts: TextToSpeech?) {
            starting = false
            engine = tts
            val jobs = pending.toList()
            pending.clear()
            jobs.forEach { it(tts) }
        }
        val prefs = context.getSharedPreferences("tabs-speaker", Context.MODE_PRIVATE)
        try {
            engine = TextToSpeech(context.applicationContext) { result ->
                main.post {
                    val tts = engine
                    if (tts == null || result != TextToSpeech.SUCCESS) {
                        tts?.shutdown()
                        complete(null)
                    } else {
                        tts.setAudioAttributes(AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                        tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                            override fun onStart(id: String) {}
                            override fun onDone(id: String) { main.post { finish(id, true) } }
                            @Deprecated("Android fallback callback")
                            override fun onError(id: String) { main.post { finish(id, false) } }
                            override fun onStop(id: String, interrupted: Boolean) {
                                main.post { finish(id, false) }
                            }
                        })
                        voices = tts.voices.orEmpty().filter {
                            it.locale.language == "en" && !it.isNetworkConnectionRequired &&
                                TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty()
                        }.sortedWith(compareBy<Voice> { it.locale.country != "GB" }
                            .thenByDescending { it.quality }.thenBy { it.latency }.thenBy { it.name })
                        val preferred = prefs.getString("voice", null)
                        val choice = voices.find { it.name == preferred } ?: voices.firstOrNull()
                        if (choice != null) {
                            tts.voice = choice
                            selected = choice.name
                        }
                        tts.setSpeechRate(1.02f)
                        complete(tts)
                    }
                }
            }
        } catch (_: Exception) { complete(null) }
    }

    fun options(ctx: Context, reply: (List<Map<String, String>>) -> Unit) {
        main.post {
            ready(ctx) {
                val counts = mutableMapOf<String, Int>()
                reply(voices.map { v ->
                    val country = v.locale.getDisplayCountry(Locale.ENGLISH).ifBlank { "English" }
                    val n = (counts[country] ?: 0) + 1
                    counts[country] = n
                    mapOf("id" to v.name, "label" to "$country · Voice $n",
                        "selected" to if (v.name == selected) "yes" else "no")
                })
            }
        }
    }

    fun choose(ctx: Context, id: String) {
        main.post {
            val voice = voices.find { it.name == id } ?: return@post
            if (engine?.setVoice(voice) == TextToSpeech.SUCCESS) {
                selected = id
                ctx.getSharedPreferences("tabs-speaker", Context.MODE_PRIVATE)
                    .edit().putString("voice", id).apply()
            }
        }
    }

    private fun finish(id: String?, success: Boolean) {
        if (playing == null || playing != id) return
        playing = null
        val done = callback
        callback = null
        done?.invoke(success)
    }

    fun stop(wake: Boolean = false) {
        main.post {
            if (wake) wakeGeneration++ else generation++
            if (playing != null && wakePlayback == wake) {
                engine?.stop()
                finish(playing, false)
            }
        }
    }

    fun speak(ctx: Context, text: String, wake: Boolean = false, done: (Boolean) -> Unit) {
        main.post {
            val ticket = if (wake) wakeGeneration else generation
            ready(ctx) { tts ->
                if (tts == null || ticket != (if (wake) wakeGeneration else generation) ||
                    (!wake && playing != null && wakePlayback)) {
                    done(false)
                    return@ready
                }
                finish(playing, false)
                val id = (++serial).toString()
                playing = id
                wakePlayback = wake
                callback = done
                val ok = tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, id)
                if (ok != TextToSpeech.SUCCESS) finish(id, false)
                main.postDelayed({
                    if (playing == id) {
                        tts.stop()
                        finish(id, false)
                    }
                }, 10000L + text.length * 120L)
            }
        }
    }
}
