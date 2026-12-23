package app.apturo.uploader

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.os.Build
import kotlin.math.PI
import kotlin.math.min
import kotlin.math.sin

/**
 * A loud, short beep for each time, heard over wind and water, and a buzz.
 *
 * The beep plays as media, so the phone's media volume sets how loud it is and silent mode doesn't
 * mute it.
 */
class Beeper(context: Context) {
  private val track: AudioTrack?
  private val vibrator: Vibrator? =
    if (Build.VERSION.SDK_INT >= 31) (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
    else @Suppress("DEPRECATION") (context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator)

  init {
    val samples = tone(2000.0, 0.15)
    track = runCatching {
      AudioTrack.Builder()
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
        .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
        .setTransferMode(AudioTrack.MODE_STATIC)
        .setBufferSizeInBytes(samples.size * 2)
        .build()
        .also { it.write(samples, 0, samples.size) }
    }.getOrNull()
  }

  fun beep() {
    val t = track ?: return
    runCatching {
      if (t.playState == AudioTrack.PLAYSTATE_PLAYING) t.stop()
      t.reloadStaticData()
      t.play()
    }
  }

  fun buzz() {
    runCatching { vibrator?.vibrate(VibrationEffect.createOneShot(40, VibrationEffect.DEFAULT_AMPLITUDE)) }
  }

  private companion object {
    const val RATE = 44_100

    /** A sine tone near full scale, with short fades so it doesn't click. */
    fun tone(hz: Double, seconds: Double): ShortArray {
      val n = (RATE * seconds).toInt()
      val fade = RATE / 200 // 5 ms
      return ShortArray(n) { i ->
        val edge = min(1.0, min(i, n - 1 - i).toDouble() / fade)
        (sin(2 * PI * hz * i / RATE) * edge * 0.95 * Short.MAX_VALUE).toInt().toShort()
      }
    }
  }
}
