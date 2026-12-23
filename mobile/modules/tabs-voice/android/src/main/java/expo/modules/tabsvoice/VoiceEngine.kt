package expo.modules.tabsvoice

import android.content.Context
import android.media.*
import android.net.Uri
import android.os.SystemClock.elapsedRealtime
import com.k2fsa.sherpa.onnx.*
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import kotlin.math.abs

// Both paths share one recorder. Only speech after the wake cue, or an explicit
// mic tap, can enter a draft. Pending wake audio stays in memory until accepted.
internal object VoiceEngine {
    private const val RATE = 16000
    private const val FRAME = 640 // 40 ms
    private const val MANUAL_LIMIT = RATE * 45
    private val worker = Executors.newSingleThreadExecutor()
    private var running = false
    private var manual = false
    private var manualDeadline = 0L
    private var clip = ByteArrayOutputStream()
    private var expires = 0L
    private var error = ""
    @Volatile var wake = "off"
        private set
    @Volatile var muted = false
    @Volatile var level = 0
        private set

    @Synchronized fun status(): Map<String, Any> {
        val state = mapOf("wake" to wake, "error" to error, "level" to level, "manual" to manual)
        error = ""
        return state
    }

    @Synchronized fun enable(context: Context) {
        if (wake != "off" || manual) return
        error = ""
        wake = "loading"
        ensureWorker(context)
    }

    @Synchronized fun disable(all: Boolean = false) {
        wake = "off"
        if (all) manual = false
        if (!manual) clear()
    }

    @Synchronized fun start(context: Context) {
        check(!manual && wake != "ready" && wake != "command") { "Finish your current voice draft first." }
        error = ""
        clear()
        manualDeadline = elapsedRealtime() + 50000
        manual = true
        ensureWorker(context)
    }

    private fun clear() {
        level = 0
        clip = ByteArrayOutputStream()
    }

    @Synchronized fun take(fromWake: Boolean, cancel: Boolean): ByteArray? {
        if (fromWake) {
            if (wake != "ready" && !(cancel && wake == "command")) return null
            wake = "armed"
        } else {
            if (!manual) return null
            manual = false
        }
        val bytes = if (!cancel) clip.toByteArray() else null
        clear()
        return bytes
    }

    fun save(context: Context, bytes: ByteArray): String {
        check(bytes.size >= RATE / 2) { "Speak for a moment before tapping Finish." }
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN).apply {
            put("RIFF".toByteArray()); putInt(bytes.size + 36); put("WAVEfmt ".toByteArray())
            putInt(16); putShort(1); putShort(1); putInt(RATE); putInt(RATE * 2)
            putShort(2); putShort(16); put("data".toByteArray()); putInt(bytes.size)
        }
        val file = File.createTempFile("tabs-voice-", ".wav", context.cacheDir)
        file.outputStream().use { it.write(header.array()); it.write(bytes) }
        return Uri.fromFile(file).toString()
    }

    private fun ensureWorker(context: Context) {
        if (running) return
        running = true
        worker.execute {
            try {
                listen(context.applicationContext)
            } catch (failure: Throwable) {
                synchronized(this) {
                    error = if (failure is LinkageError) "Wake detection is unavailable on this phone."
                        else "Microphone unavailable. Close other recording apps and check mic access."
                    disable(true)
                }
            } finally {
                synchronized(this) {
                    running = false
                    if (manual || wake != "off") ensureWorker(context)
                }
            }
        }
    }

    private fun openRecorder(): AudioRecord {
        val mono = AudioFormat.CHANNEL_IN_MONO
        val pcm = AudioFormat.ENCODING_PCM_16BIT
        val size = maxOf(AudioRecord.getMinBufferSize(RATE, mono, pcm), FRAME * 16)
        val mic = AudioRecord(MediaRecorder.AudioSource.MIC, RATE, mono, pcm, size)
        try {
            check(mic.state == AudioRecord.STATE_INITIALIZED)
            mic.startRecording()
            check(mic.recordingState == AudioRecord.RECORDSTATE_RECORDING)
            return mic
        } catch (e: Exception) {
            mic.release()
            throw e
        }
    }

    private fun listen(context: Context) {
        var detector: Detector? = null
        var mic: AudioRecord? = null
        var tone: ToneGenerator? = null
        val samples = ShortArray(FRAME)
        val pcm = ByteBuffer.allocate(FRAME * 2).order(ByteOrder.LITTLE_ENDIAN)
        var speechFrames = 0
        var quiet = 0
        var noise = 80f
        var skip = 0
        var reset = false
        try {
            while (true) {
                val state = synchronized(this) {
                    // Also stop if Android suspends the UI before its 45 second timer fires.
                    if (manual && elapsedRealtime() >= manualDeadline) {
                        take(false, true)
                        error = "Recording expired. Tap the microphone to try again."
                    }
                    if (manual) "manual" else wake
                }
                when (state) {
                    "off" -> return
                    "loading" -> {
                        if (detector == null) detector = Detector(context)
                        if (tone == null) tone = runCatching { ToneGenerator(AudioManager.STREAM_MUSIC, 65) }.getOrNull()
                        if (mic == null) mic = openRecorder()
                        synchronized(this) { if (wake == "loading") wake = "armed" }
                        continue
                    }
                    "ready" -> {
                        mic?.release()
                        mic = null
                        synchronized(this) {
                            if (wake == "ready" && elapsedRealtime() >= expires) take(true, true)
                        }
                        Thread.sleep(100)
                        continue
                    }
                }
                if (mic == null) mic = openRecorder()
                val n = mic.read(samples, 0, FRAME)
                check(n > 0)
                var total = 0
                pcm.clear()
                for (i in 0 until n) {
                    total += abs(samples[i].toInt())
                    pcm.putShort(samples[i])
                }
                val energy = total / n
                if (state == "manual") {
                    reset = true
                    synchronized(this) {
                        if (manual && clip.size() < MANUAL_LIMIT * 2) {
                            level = energy
                            clip.write(pcm.array(), 0, minOf(n * 2, MANUAL_LIMIT * 2 - clip.size()))
                        }
                    }
                    continue
                }
                if (state == "command") {
                    if (skip > 0) { skip--; continue }
                    synchronized(this) {
                        if (wake != "command") return@synchronized
                        level = energy
                        clip.write(pcm.array(), 0, n * 2)
                        if (energy > maxOf(130f, noise * 2.4f)) {
                            speechFrames++
                            quiet = 0
                        } else quiet++
                        val frames = clip.size() / (FRAME * 2)
                        if (speechFrames >= 4 && (quiet >= 38 || frames >= 375)) {
                            expires = elapsedRealtime() + 300000
                            wake = "ready"
                            level = 0
                            tone?.startTone(ToneGenerator.TONE_PROP_ACK, 120)
                        } else if (frames >= 125 && speechFrames < 4) {
                            clear()
                            wake = "armed"
                        }
                    }
                    continue
                }
                if (muted) { reset = true; continue }
                if (energy < noise * 3 + 100) noise = .98f * noise + .02f * energy
                val spotter = detector ?: continue
                if (reset) { spotter.reset(); reset = false }
                if (spotter.matches(samples, n)) {
                    reset = true
                    synchronized(this) {
                        if (wake == "armed" && !manual && !muted) {
                            clear()
                            speechFrames = 0
                            quiet = 0
                            skip = 5
                            wake = "command"
                            tone?.startTone(ToneGenerator.TONE_PROP_BEEP, 120)
                        }
                    }
                }
            }
        } finally {
            mic?.release()
            detector?.close()
            tone?.release()
        }
    }
}

private class Detector(context: Context) {
    private val kws = KeywordSpotter(context.assets, KeywordSpotterConfig().apply {
        modelConfig = OnlineModelConfig().apply {
            transducer = OnlineTransducerModelConfig().apply {
                encoder = "tabs/encoder.onnx"
                decoder = "tabs/decoder.onnx"
                joiner = "tabs/joiner.onnx"
            }
            tokens = "tabs/tokens.txt"
            numThreads = 1
        }
        keywordsFile = "tabs/keywords.txt"
        keywordsScore = 1.5f
        keywordsThreshold = 0.2f
        numTrailingBlanks = 1
    })
    private var stream = kws.createStream()

    fun matches(samples: ShortArray, count: Int): Boolean {
        stream.acceptWaveform(FloatArray(count) { samples[it] / 32768f }, 16000)
        while (kws.isReady(stream)) {
            kws.decode(stream)
            if (kws.getResult(stream).keyword.isNotEmpty()) return true
        }
        return false
    }

    fun reset() {
        stream.release()
        stream = kws.createStream()
    }

    fun close() {
        stream.release()
        kws.release()
    }
}
