package expo.modules.tabsvoice

import android.app.KeyguardManager
import android.content.Context
import android.media.*
import android.media.audiofx.AcousticEchoCanceler
import android.net.Uri
import android.os.Build
import android.os.SystemClock.elapsedRealtime
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import kotlin.math.abs

/**
 * One recorder, one worker thread, one state machine.
 *
 *   armed → command → thinking → speaking → command (follow-up, no wake phrase) → armed
 *                 ↘ note → saving → speaking
 *
 * Audio leaves the phone only after the wake phrase or a tap, and only while a state above says so.
 */
internal object VoiceEngine {
    private const val RATE = 16000
    private const val FRAME = WakeWord.FRAME // 80 ms
    private const val MANUAL_LIMIT = RATE * 45
    private const val PREROLL = 24 // 1.9 s, so "Hey Jarvis, what's next?" needs no pause
    private const val PIECE = 250 // 20 s of a note, then split at the next pause
    private const val PIECE_MAX = 525 // 42 s
    private const val NOTE_MAX = 7500 // 10 min
    private val recorder = Executors.newSingleThreadExecutor()
    private val network = Executors.newFixedThreadPool(2)
    private var running = false
    private var session: Session? = null
    private var once: String? = null
    private var manual = false
    private var manualDeadline = 0L
    private var clip = ByteArrayOutputStream()
    private var ends = Endpointer(1, 1, 1)
    private var viaWake = false
    /** Half heard: nothing shows and nothing sounds until the server confirms it was for us. */
    @Volatile private var unsure = false
    private var turn = 0 // So a late answer to an abandoned request is ignored.
    private var goodnight = false
    private var note: NoteTaker? = null
    private var pieceFrames = 0
    private var pieceVoiced = false
    private var error = ""
    private var heard = ""
    private var answer = ""
    private var suppressUntil = 0L
    private var hushed = false // The user, not a fault, ended the speech.
    private var focus: AudioFocusRequest? = null
    @Volatile var listening = false // Stay armed for the wake phrase between requests.
        private set
    @Volatile var wake = "off"
        private set
    /** What to show. A doubtful call stays invisible. */
    val shown get() = if (unsure) "armed" else wake
    @Volatile var muted = false
    @Volatile var sensitivity = 1
    @Volatile var level = 0
        private set

    @Synchronized fun status(): Map<String, Any> {
        val state = mapOf(
            "wake" to shown, "error" to error,
            "level" to if (unsure) 0 else level, "manual" to manual,
            "auto" to listening, "heard" to heard, "answer" to answer,
        )
        error = ""
        return state
    }

    /** `mode` is wake, talk, or note. Talk and note start at once and work with listening off. */
    @Synchronized fun enable(context: Context, mode: String) {
        if (manual) return
        error = ""
        val live = Session.load(context)
        if (live == null) { error = "Open tabs and turn on Hey Jarvis again."; return }
        if (mode == "wake") listening = true
        if (wake == "off") {
            session = live
            once = if (mode == "wake") null else mode
            wake = "loading"
        } else if (wake == "loading") {
            if (mode != "wake") once = mode
        } else if (mode != "wake" && (unsure || wake in listOf("armed", "speaking", "command"))) {
            TabsSpeaker.stop(true)
            begin(context, mode, false)
        }
        ensureWorker(context)
    }

    @Synchronized fun disable(all: Boolean = false) {
        wake = "off"
        unsure = false
        listening = false
        once = null
        session?.cancel()
        session = null
        // Finish, rather than drop, an idea that was being dictated.
        note?.let { taker ->
            if (clip.size() > RATE) taker.add(wav(clip.toByteArray()))
            taker.leave()
        }
        note = null
        TabsSpeaker.stop(true)
        if (all) manual = false
        if (!manual) clear()
    }

    /** The Done button: stop listening now and act on what was said so far. */
    @Synchronized fun finishNow(context: Context) {
        if (wake == "command") { if (clip.size() > RATE) ask(context) else rest() }
        else if (wake == "note") endNote(context)
        else if (wake == "speaking") { hushed = true; TabsSpeaker.stop(true) }
    }

    /** Drop this turn. A note in progress is thrown away because the user asked for that. */
    @Synchronized fun cancelTurn() {
        if (wake !in listOf("command", "speaking", "note", "thinking")) return
        note?.discard()
        note = null
        rest()
        TabsSpeaker.stop(true)
    }

    /** Use a renewed credential without interrupting anything. */
    @Synchronized fun refresh(context: Context) {
        if (wake == "armed") session = Session.load(context) ?: session
    }

    @Synchronized fun start(context: Context) {
        if (unsure) rest()
        check(!manual && wake in listOf("off", "armed")) { "Finish talking to Jarvis first." }
        error = ""
        clear()
        manualDeadline = elapsedRealtime() + 50000
        manual = true
        ensureWorker(context)
    }

    private fun clear() { level = 0; clip = ByteArrayOutputStream() }

    @Synchronized fun takeManual(cancel: Boolean): ByteArray? {
        if (!manual) return null
        manual = false
        val bytes = if (cancel) null else clip.toByteArray()
        clear()
        return bytes
    }

    private fun wav(bytes: ByteArray): ByteArray {
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN).apply {
            put("RIFF".toByteArray()); putInt(bytes.size + 36); put("WAVEfmt ".toByteArray())
            putInt(16); putShort(1); putShort(1); putInt(RATE); putInt(RATE * 2)
            putShort(2); putShort(16); put("data".toByteArray()); putInt(bytes.size)
        }
        return header.array() + bytes
    }

    fun save(context: Context, bytes: ByteArray): String {
        check(bytes.size >= RATE / 2) { "Speak for a moment before tapping Finish." }
        val file = File.createTempFile("tabs-voice-", ".wav", context.cacheDir)
        file.writeBytes(wav(bytes))
        return Uri.fromFile(file).toString()
    }

    // ---- State changes. Call these only while holding the lock.

    private fun begin(
        context: Context, kind: String, fromWake: Boolean, followUp: Boolean = false, sure: Boolean = true,
    ) {
        clear()
        turn++
        unsure = !sure
        viaWake = fromWake
        if (kind == "note") {
            if (note == null) note = NoteTaker(context, session ?: return, "")
            pieceFrames = 0
            pieceVoiced = false
            ends = Endpointer(startWithin = 125, endAfter = 45, maxFrames = NOTE_MAX) // 10 s, 3.6 s
            wake = "note"
        } else {
            ends = if (!sure) Endpointer(startWithin = 20, endAfter = 11, maxFrames = 250, skip = 3)
                else if (followUp) Endpointer(startWithin = 75, endAfter = 11, maxFrames = 500)
                else Endpointer(startWithin = 75, endAfter = 11, maxFrames = 500, skip = if (fromWake) 3 else 0)
            wake = "command"
        }
        if (sure) duck(context, true)
    }

    /** Back to waiting for the wake phrase, or off if it was a single tap-to-talk. */
    private fun rest() {
        clear()
        unsure = false
        if (wake == "off") return
        wake = if (listening) "armed" else "off"
        suppressUntil = elapsedRealtime() + 300
    }

    private fun endNote(context: Context) {
        val taker = note ?: return rest()
        if (pieceVoiced && clip.size() > RATE / 2) taker.add(wav(clip.toByteArray()))
        clear()
        note = null
        wake = "saving"
        taker.finish { text -> synchronized(this) { if (wake == "saving") say(context, text, false) } }
    }

    private fun ask(context: Context) {
        val live = session ?: return rest()
        val data = wav(clip.toByteArray())
        val state = deviceState(context)
        val asked = turn
        clear()
        wake = "thinking"
        network.execute {
            val reply = live.post("/v1/chat/hands-free", "audio/wav", data, state)
            synchronized(this) {
                if (session !== live || wake != "thinking" || turn != asked) return@synchronized
                handle(context, reply)
            }
        }
    }

    private fun handle(context: Context, reply: Session.Reply) {
        val json = reply.json
        // Nobody may have called, so a problem isn't worth saying aloud.
        if (unsure && (reply.code != 200 || json.optString("answer").isBlank())) return rest()
        unsure = false
        heard = json.optString("heard")
        when (reply.code) {
            200 -> {
                json.optJSONArray("reminders")?.let { Alarms.replace(context, it) }
                var text = json.optString("answer")
                val commands = json.optJSONArray("commands") ?: JSONArray()
                for (i in 0 until commands.length()) {
                    FocusStore.command(context, commands.getJSONObject(i))?.let { text = it }
                }
                if (json.optString("mode") == "note") {
                    note = NoteTaker(context, session ?: return rest(), json.optString("text"))
                    say(context, text, true, "note")
                } else if (text.isBlank()) {
                    goodnight = json.optBoolean("sleep")
                    rest()
                }
                else say(context, text, json.optBoolean("listen"))
            }
            401 -> {
                Session.clear(context)
                say(context, "Your voice session has expired. Please open tabs to turn me back on.", false)
                listening = false
            }
            422 -> if (viaWake) say(context, "Sorry, I missed that.", true) else rest()
            429 -> say(context, "I'm being asked too much at once. Give me a minute.", false)
            0 -> say(context, "I can't reach the server. Please check your connection.", false)
            else -> say(context, "Something went wrong on my side. Please try again.", false)
        }
    }

    private fun say(context: Context, text: String, listen: Boolean, next: String = "command") {
        answer = text
        hushed = false
        wake = "speaking"
        val live = session
        TabsSpeaker.speak(context, text, true) { ok ->
            synchronized(this) {
                if (session !== live || wake != "speaking") return@synchronized
                if (!ok && !hushed) error = "Speech stopped. Check the speech engine in Android settings."
                if (listen) begin(context, next, false, followUp = true) else rest()
            }
        }
    }

    private fun deviceState(context: Context): String {
        val locked = context.getSystemService(KeyguardManager::class.java).isKeyguardLocked
        val json = JSONObject().put("locked", locked).put("wake", viaWake)
            .put("sure", !unsure)
        if (!locked) {
            runCatching { UsageReader.today(context) }.getOrNull()?.let { day ->
                json.put("screen_min", day.screenMin).put("pickups", day.pickups)
                json.put("apps", JSONArray(day.apps.take(6).map {
                    JSONObject().put("app", it.label.take(60)).put("minutes", it.minutes)
                }))
            }
            FocusStore.describe(context)?.let { json.put("focus", it) }
        }
        return Base64.encodeToString(json.toString().toByteArray(), Base64.NO_WRAP)
    }

    /** Turn music down while listening and speaking, then give it back. */
    private fun duck(context: Context, on: Boolean) {
        if (Build.VERSION.SDK_INT < 26) return
        val audio = context.getSystemService(AudioManager::class.java)
        if (on && focus == null) {
            focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .build().also { audio.requestAudioFocus(it) }
        } else if (!on) {
            focus?.let { audio.abandonAudioFocusRequest(it) }
            focus = null
        }
    }

    // ---- The recorder thread.

    private fun ensureWorker(context: Context) {
        if (running) return
        running = true
        recorder.execute {
            try {
                listen(context.applicationContext)
            } catch (failure: Throwable) {
                synchronized(this) {
                    error = if (failure is LinkageError || failure is ai.onnxruntime.OrtException)
                        "Voice detection is unavailable on this phone."
                    else "Microphone unavailable. Close other recording apps and check mic access."
                    disable(true)
                }
            } finally {
                synchronized(this) {
                    running = false
                    duck(context, false)
                    if (manual || wake != "off") ensureWorker(context)
                }
            }
        }
    }

    private fun openRecorder(): AudioRecord {
        val mono = AudioFormat.CHANNEL_IN_MONO
        val pcm = AudioFormat.ENCODING_PCM_16BIT
        val size = maxOf(AudioRecord.getMinBufferSize(RATE, mono, pcm), FRAME * 16)
        val mic = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, mono, pcm, size)
        try {
            check(mic.state == AudioRecord.STATE_INITIALIZED)
            if (AcousticEchoCanceler.isAvailable()) {
                runCatching { AcousticEchoCanceler.create(mic.audioSessionId)?.enabled = true }
            }
            mic.startRecording()
            check(mic.recordingState == AudioRecord.RECORDSTATE_RECORDING)
            return mic
        } catch (e: Exception) {
            mic.release()
            throw e
        }
    }

    private fun listen(context: Context) {
        var nets: OrtNets? = null
        var detector: WakeWord? = null
        var mic: AudioRecord? = null
        val tone = runCatching { ToneGenerator(AudioManager.STREAM_MUSIC, 60) }.getOrNull()
        val frame = ShortArray(FRAME)
        val pcm = ByteBuffer.allocate(FRAME * 2).order(ByteOrder.LITTLE_ENDIAN)
        val recent = ArrayDeque<ByteArray>()
        var previous = ""
        try {
            while (true) {
                val state = synchronized(this) {
                    if (manual && elapsedRealtime() >= manualDeadline) {
                        takeManual(true)
                        error = "Recording expired. Tap the microphone to try again."
                    }
                    if (wake == "loading" && nets != null && mic != null) {
                        val kind = once
                        once = null
                        if (kind == null) wake = "armed" else begin(context, kind, false)
                    }
                    if (manual) "manual" else wake
                }
                if (state == "off") return
                if (mic == null) mic = openRecorder()
                if (state != "manual" && nets == null) {
                    nets = OrtNets(context)
                    detector = WakeWord(nets)
                }
                var filled = 0
                while (filled < FRAME) {
                    val n = mic.read(frame, filled, FRAME - filled)
                    check(n > 0) { "Microphone stopped" }
                    filled += n
                }
                if (state != previous) {
                    if (state == "command" || state == "note") nets?.resetSpeech()
                    if (state == "command" && previous != "armed") tone?.startTone(ToneGenerator.TONE_PROP_BEEP, 70)
                    if (state == "armed" || state == "speaking") detector?.reset()
                    if (state == "armed") synchronized(this) {
                        duck(context, false)
                        // The sleep word was heard.
                        if (goodnight) tone?.startTone(ToneGenerator.TONE_PROP_NACK, 120)
                        goodnight = false
                    }
                    recent.clear()
                    previous = state
                }
                pcm.clear()
                var total = 0L
                for (s in frame) { total += abs(s.toInt()); pcm.putShort(s) }
                val energy = (total / FRAME).toInt()
                if (unsure && (state == "command" || state == "thinking")) {
                    // With no beep, people call again. A clear second call takes over.
                    recent.addLast(pcm.array().copyOf())
                    if (recent.size > PREROLL) recent.removeFirst()
                    if (detector?.feed(frame) == WakeWord.Heard.SURE) {
                        val took = synchronized(this) {
                            if (!unsure || wake != state) return@synchronized false
                            begin(context, "command", true)
                            recent.forEach { clip.write(it) }
                            nets?.resetSpeech()
                            previous = "command"
                            true
                        }
                        if (took) tone?.startTone(ToneGenerator.TONE_PROP_BEEP, 70)
                        continue
                    }
                }
                when (state) {
                    "manual" -> synchronized(this) {
                        if (manual && clip.size() < MANUAL_LIMIT * 2) {
                            level = energy
                            clip.write(pcm.array(), 0, minOf(FRAME * 2, MANUAL_LIMIT * 2 - clip.size()))
                        }
                    }
                    "armed", "speaking" -> {
                        if (muted || elapsedRealtime() < suppressUntil) continue
                        recent.addLast(pcm.array().copyOf())
                        if (recent.size > PREROLL) recent.removeFirst()
                        val spotter = detector ?: continue
                        // Saying the phrase over the answer interrupts it, at a stricter level.
                        spotter.sensitivity = if (state == "speaking") 0 else sensitivity
                        val call = spotter.feed(frame)
                        if (call == WakeWord.Heard.NO) continue
                        val sure = call == WakeWord.Heard.SURE
                        synchronized(this) {
                            if (wake != state || manual || muted) return@synchronized
                            val before = recent.toList()
                            begin(context, "command", true, sure = sure)
                            before.forEach { clip.write(it) }
                            if (state == "speaking") TabsSpeaker.stop(true)
                            nets?.resetSpeech()
                            previous = "command"
                        }
                        if (sure) tone?.startTone(ToneGenerator.TONE_PROP_BEEP, 70)
                    }
                    "command", "note" -> {
                        val speech = nets?.speech(frame) ?: 0f
                        synchronized(this) {
                            if (wake != state) return@synchronized
                            level = energy
                            clip.write(pcm.array())
                            val now = ends.feed(speech, energy.toFloat())
                            if (state == "command") {
                                if (now == Endpointer.State.DONE) ask(context)
                                else if (now == Endpointer.State.NOTHING) {
                                    // Only the wake phrase was said: let the server answer "Yes?".
                                    if (viaWake) ask(context) else rest()
                                }
                                return@synchronized
                            }
                            pieceFrames++
                            if (speech > .5f) pieceVoiced = true
                            if (now == Endpointer.State.DONE || now == Endpointer.State.NOTHING) endNote(context)
                            else if ((pieceFrames >= PIECE && ends.silence >= 4) || pieceFrames >= PIECE_MAX) {
                                if (pieceVoiced) note?.add(wav(clip.toByteArray()))
                                clear()
                                pieceFrames = 0
                                pieceVoiced = false
                            }
                        }
                    }
                }
            }
        } finally {
            mic?.release()
            nets?.close()
            tone?.release()
        }
    }
}
