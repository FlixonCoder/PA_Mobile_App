package expo.modules.tabsvoice

import android.content.Context
import android.media.*
import android.os.SystemClock
import com.k2fsa.sherpa.onnx.*
import expo.modules.kotlin.Promise
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

internal object TabsSpeaker {
    private val worker = Executors.newSingleThreadExecutor()
    private val generation = AtomicInteger()
    private var voice: OfflineTts? = null

    // eSpeak needs a filesystem directory. Mark the copy complete only once
    // all pronunciation files have been closed, so interrupted installs retry.
    private fun load(context: Context): OfflineTts {
        val dir = File(context.noBackupFilesDir, "piper-v1")
        fun copy(path: String, target: File) {
            val names = context.assets.list(path).orEmpty()
            if (names.isEmpty()) {
                context.assets.open(path).use { input -> target.outputStream().use { input.copyTo(it) } }
            } else {
                target.mkdirs()
                names.forEach { copy("$path/$it", File(target, it)) }
            }
        }
        val data = File(dir, "espeak-ng-data")
        val ready = File(dir, "ready")
        if (!ready.exists()) {
            copy("tabs/espeak-ng-data", data)
            ready.createNewFile()
        }
        val config = OfflineTtsConfig().apply {
            model = OfflineTtsModelConfig().apply {
                numThreads = 2
                vits = OfflineTtsVitsModelConfig().apply {
                    model = "tabs/piper.onnx"
                    tokens = "tabs/piper.txt"
                    dataDir = data.absolutePath
                    noiseScale = 0.5f
                    noiseScaleW = 0.333f
                }
            }
        }
        return OfflineTts(context.assets, config)
    }

    fun stop() {
        generation.incrementAndGet()
    }

    fun speak(context: Context, text: String, promise: Promise) {
        val id = generation.get()
        worker.execute {
            try {
                if (id == generation.get()) {
                    val engine = voice ?: load(context).also { voice = it }
                    val audio = engine.generate(text, 0, 1.0f)
                    if (id == generation.get()) play(audio, id)
                }
                promise.resolve(true)
            } catch (e: Throwable) {
                promise.resolve(false)
            }
        }
    }

    private fun play(audio: GeneratedAudio, id: Int) {
        val pcm = ShortArray(audio.samples.size) {
            (audio.samples[it].coerceIn(-1f, 1f) * 32767f).toInt().toShort()
        }
        check(pcm.isNotEmpty() && audio.sampleRate > 0)
        val track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setSampleRate(audio.sampleRate).build())
            .setBufferSizeInBytes(pcm.size * 2).setTransferMode(AudioTrack.MODE_STATIC).build()
        try {
            check(track.write(pcm, 0, pcm.size) == pcm.size)
            if (id != generation.get()) return
            track.play()
            val deadline = SystemClock.elapsedRealtime() + pcm.size * 1000L / audio.sampleRate + 1000
            while (id == generation.get() && track.playbackHeadPosition < pcm.size &&
                SystemClock.elapsedRealtime() < deadline) Thread.sleep(35)
        } finally {
            track.release()
        }
    }
}
