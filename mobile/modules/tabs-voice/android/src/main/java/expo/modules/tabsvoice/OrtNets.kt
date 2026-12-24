package expo.modules.tabsvoice

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import java.nio.FloatBuffer
import java.nio.LongBuffer

/** openWakeWord and Silero VAD on ONNX Runtime. Used only from the voice worker thread. */
internal class OrtNets(context: Context) : WakeNets, AutoCloseable {
    private val env = OrtEnvironment.getEnvironment()
    private val assets = context.assets
    private val mel = open("melspectrogram")
    private val embedding = open("embedding_model")
    private val phrase = open("hey_jarvis")
    private val vad = open("silero_vad")
    private var h = FloatArray(128)
    private var c = FloatArray(128)

    private fun open(name: String): OrtSession {
        val bytes = assets.open("tabs/$name.onnx").use { it.readBytes() }
        return OrtSession.SessionOptions().use { options ->
            options.setIntraOpNumThreads(1)
            options.setInterOpNumThreads(1)
            env.createSession(bytes, options)
        }
    }

    private fun tensor(data: FloatArray, vararg shape: Long) =
        OnnxTensor.createTensor(env, FloatBuffer.wrap(data), shape)

    private fun floats(value: Any): FloatArray {
        val buffer = (value as OnnxTensor).floatBuffer
        return FloatArray(buffer.remaining()).also { buffer.get(it) }
    }

    private fun run(session: OrtSession, data: FloatArray, vararg shape: Long): FloatArray =
        tensor(data, *shape).use { input ->
            session.run(mapOf(session.inputNames.first() to input)).use { floats(it.get(0)) }
        }

    override fun mel(samples: FloatArray) = run(mel, samples, 1, samples.size.toLong())
    override fun embed(window: FloatArray) = run(embedding, window, 1, 76, 32, 1)
    override fun score(embeddings: FloatArray) = run(phrase, embeddings, 1, 16, 96).last()

    fun resetSpeech() { h = FloatArray(128); c = FloatArray(128) }

    /** Probability that this 80 ms frame holds speech. */
    fun speech(frame: ShortArray): Float {
        val x = FloatArray(frame.size) { frame[it] / 32768f }
        return tensor(x, 1, x.size.toLong()).use { input ->
            OnnxTensor.createTensor(env, LongBuffer.wrap(longArrayOf(16000)), longArrayOf()).use { rate ->
                tensor(h, 2, 1, 64).use { ht ->
                    tensor(c, 2, 1, 64).use { ct ->
                        vad.run(mapOf("input" to input, "sr" to rate, "h" to ht, "c" to ct)).use { out ->
                            h = floats(out.get("hn").get())
                            c = floats(out.get("cn").get())
                            floats(out.get("output").get())[0]
                        }
                    }
                }
            }
        }
    }

    override fun close() = listOf(mel, embedding, phrase, vad).forEach { it.close() }
}
