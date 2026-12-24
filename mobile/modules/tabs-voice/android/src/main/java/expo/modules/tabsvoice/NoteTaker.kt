package expo.modules.tabsvoice

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/**
 * Saves a long spoken idea in pieces. Each piece is on disk before it is uploaded and only then
 * replaced by its text, so a lost connection or a killed app never loses what was said.
 */
internal class NoteTaker(private val context: Context, private val session: Session, seed: String) {
    private val dir = File(root(context), System.currentTimeMillis().toString()).apply { mkdirs() }
    private var count = 0
    private var failed = false

    init { if (seed.isNotBlank()) File(dir, "%04d.txt".format(count++)).writeText(seed) }

    fun add(wav: ByteArray) {
        val file = File(dir, "%04d.wav".format(count++))
        file.writeBytes(wav)
        worker.execute { transcribe(file) }
    }

    private fun transcribe(file: File) {
        for (attempt in 0..2) {
            val reply = session.post("/v1/voice/transcribe", "audio/wav", file.readBytes())
            if (reply.code == 200 || reply.code == 422) { // 422 is a piece with no words in it.
                val text = reply.json.optString("text")
                if (text.isNotBlank()) File(dir, file.name.replace(".wav", ".txt")).writeText(text)
                file.delete()
                return
            }
            if (reply.code == 401 || session.cancelled) break
            Thread.sleep(3000L * (attempt + 1))
        }
        failed = true
    }

    /** Runs after every piece above. The answer is spoken aloud. */
    fun finish(done: (String) -> Unit) = worker.execute {
        val text = dir.listFiles().orEmpty().filter { it.extension == "txt" }.sortedBy { it.name }
            .joinToString(" ") { it.readText().trim() }.trim()
        val kept = "I've kept your idea on this phone. Open the app and I'll finish saving it."
        val answer = when {
            failed -> kept
            text.length < 2 -> { dir.deleteRecursively(); "I didn't catch anything to save." }
            else -> {
                val reply = session.json("/v1/voice/note", JSONObject().put("text", text))
                if (reply.code == 200) {
                    dir.deleteRecursively()
                    reply.json.optString("answer", "Saved.")
                } else kept
            }
        }
        active = null
        done(answer)
    }

    /** Keep the files for the app to finish later. */
    fun leave() = worker.execute { active = null }

    fun discard() = worker.execute { dir.deleteRecursively(); active = null }

    init { active = dir }

    companion object {
        private val worker = Executors.newSingleThreadExecutor()
        @Volatile private var active: File? = null
        private fun root(context: Context) = File(context.filesDir, "tabs-notes")

        /** Unfinished notes for the app to upload: each is an ordered list of text and audio files. */
        fun leftovers(context: Context): List<Map<String, Any>> =
            root(context).listFiles().orEmpty().filter { it.isDirectory && it != active }.map { dir ->
                val files = dir.listFiles().orEmpty().sortedBy { it.name }
                mapOf("id" to dir.name, "parts" to files.map { f ->
                    if (f.extension == "txt") mapOf("text" to f.readText()) else mapOf("uri" to "file://${f.path}")
                })
            }

        fun discard(context: Context, id: String) {
            if (id.isNotEmpty() && id.all { it.isDigit() }) File(root(context), id).deleteRecursively()
        }

        fun clear(context: Context) { root(context).deleteRecursively() }
    }
}
