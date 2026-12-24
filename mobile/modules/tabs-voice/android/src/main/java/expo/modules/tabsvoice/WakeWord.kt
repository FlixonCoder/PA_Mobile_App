package expo.modules.tabsvoice

import kotlin.math.abs

/** The four model calls. Kept behind an interface so the streaming logic runs in plain JVM tests. */
internal interface WakeNets {
    /** 1,760 samples in 16-bit range to rows of 32 mel values. */
    fun mel(samples: FloatArray): FloatArray
    /** 76 rows of 32 mel values to one 96-value embedding. */
    fun embed(window: FloatArray): FloatArray
    /** 16 embeddings to a score from 0 to 1. */
    fun score(embeddings: FloatArray): Float
}

/**
 * "Hey Jarvis" detector. Feed 80 ms frames; SURE means the phrase was just heard. MAYBE means it was
 * half heard, so the words are checked before Jarvis makes any sound.
 * Tuned on synthetic Indian and other accents, quiet, reverberant and noisy audio: one clear
 * frame, or two moderate frames in a row. Models sleep through silence to save battery.
 */
internal class WakeWord(private val nets: WakeNets) {
    private var tail = FloatArray(OVERLAP)
    private var mel = FloatArray(MEL_ROWS * MEL_BINS) { 1f }
    private var emb = FloatArray(EMB_ROWS * EMB_SIZE)
    private val parked = ArrayDeque<ShortArray>()
    private var floor = 60f
    private var quiet = 0
    private var run = 0
    private var maybeRun = 0
    private var doubt = 0
    private var cooldown = 0
    var sensitivity = 1 // 0 strict, 1 normal, 2 keen
    var lastScore = 0f
        private set

    fun reset() {
        tail = FloatArray(OVERLAP)
        mel = FloatArray(MEL_ROWS * MEL_BINS) { 1f }
        emb = FloatArray(EMB_ROWS * EMB_SIZE)
        parked.clear()
        quiet = 0
        run = 0
        maybeRun = 0
        doubt = 0
        cooldown = 0
    }

    enum class Heard { NO, MAYBE, SURE }

    fun feed(frame: ShortArray): Heard {
        require(frame.size == FRAME)
        var total = 0L
        for (s in frame) total += abs(s.toInt())
        val energy = total.toFloat() / FRAME
        // The floor drops quickly and rises slowly, so speech doesn't become the new normal.
        floor += (energy - floor) * (if (energy < floor) .2f else .004f)
        if (energy > floor * 1.25f + 4f) quiet = 0 else quiet++
        if (quiet > SLEEP_AFTER) {
            parked.addLast(frame.copyOf())
            if (parked.size > PARKED) parked.removeFirst()
            return Heard.NO
        }
        var heard = Heard.NO
        while (parked.isNotEmpty()) heard = maxOf(heard, decide(process(parked.removeFirst())))
        return maxOf(heard, decide(process(frame)))
    }

    private fun decide(score: Float): Heard {
        lastScore = score
        if (cooldown > 0) { cooldown--; run = 0; maybeRun = 0; return Heard.NO }
        val (high, low) = if (sensitivity == 0) .75f to .5f else .5f to .25f
        // Impossible scores on Strict, so it never guesses.
        val (maybeHigh, maybeLow) = when (sensitivity) { 0 -> 2f to 2f; 2 -> .2f to .08f; else -> .35f to .15f }
        run = if (score > low) run + 1 else 0
        maybeRun = if (score > maybeLow) maybeRun + 1 else 0
        val certain = score > high || run >= 2
        if (!certain) {
            if (doubt == 0) {
                if (score > maybeHigh || maybeRun >= 2) doubt = DOUBT
                return Heard.NO
            }
            if (--doubt > 0) return Heard.NO
        }
        run = 0
        maybeRun = 0
        doubt = 0
        cooldown = 18
        return if (certain) Heard.SURE else Heard.MAYBE
    }

    private fun process(frame: ShortArray): Float {
        val x = FloatArray(OVERLAP + FRAME)
        tail.copyInto(x)
        for (i in frame.indices) x[OVERLAP + i] = frame[i].toFloat()
        tail = x.copyOfRange(FRAME, FRAME + OVERLAP)
        val rows = nets.mel(x)
        mel = push(mel, rows) { it / 10f + 2f }
        emb = push(emb, nets.embed(mel)) { it }
        return nets.score(emb)
    }

    private inline fun push(ring: FloatArray, add: FloatArray, map: (Float) -> Float): FloatArray {
        val out = FloatArray(ring.size)
        ring.copyInto(out, 0, add.size, ring.size)
        for (i in add.indices) out[ring.size - add.size + i] = map(add[i])
        return out
    }

    companion object {
        const val FRAME = 1280
        const val OVERLAP = 480
        const val MEL_ROWS = 76
        const val MEL_BINS = 32
        const val EMB_ROWS = 16
        const val EMB_SIZE = 96
        private const val SLEEP_AFTER = 25 // 2 s
        private const val DOUBT = 6 // Half a second for a MAYBE to become SURE as the phrase ends.
        private const val PARKED = 15 // 1.2 s, longer than the phrase
    }
}

/**
 * Decides when someone has started and finished talking. Speech much quieter than the speaker's
 * own voice counts as background, so a conversation across the room doesn't hold the mic open.
 */
internal class Endpointer(
    private val startWithin: Int,
    private val endAfter: Int,
    private val maxFrames: Int,
    private val skip: Int = 0,
) {
    enum class State { WAITING, SPEAKING, DONE, NOTHING }
    var state = State.WAITING
        private set
    var silence = 0
        private set
    private var frames = 0
    private var voiced = 0
    private var voice = 0f

    fun feed(speech: Float, energy: Float): State {
        if (state == State.DONE || state == State.NOTHING) return state
        frames++
        if (frames <= skip) return state // The end of the wake phrase itself.
        voice = maxOf(energy, voice * .985f)
        val talking = speech > (if (state == State.SPEAKING) .35f else .5f) && energy > voice * NEAR
        if (talking) { voiced++; silence = 0 } else silence++
        when (state) {
            State.WAITING -> {
                if (voiced >= 2) state = State.SPEAKING
                else if (!talking) voiced = 0
                if (state == State.WAITING && frames >= startWithin) state = State.NOTHING
            }
            else -> if (silence >= endAfter || frames >= maxFrames) state = State.DONE
        }
        return state
    }

    private companion object { const val NEAR = .22f }
}
