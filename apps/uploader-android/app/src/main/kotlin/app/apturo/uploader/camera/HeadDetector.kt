package app.apturo.uploader.camera

import android.content.Context
import android.graphics.Bitmap
import android.util.Log
import app.apturo.uploader.core.HeadPoint
import app.apturo.uploader.core.LineSetup
import org.tensorflow.lite.DataType
import org.tensorflow.lite.Interpreter
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.channels.FileChannel
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Finds heads with MoveNet MultiPose Lightning, an open pose model run on the phone by LiteRT: up
 * to six people a frame, each with their nose, eyes, ears and shoulders. The head's centre is the
 * middle of the face points; without them (a helmet from the side, spray) it sits above the middle
 * of the shoulders.
 *
 * Only a band around the line, inside the zone, is searched: it's faster, and the model sees the
 * people there at a higher resolution. Use from one thread.
 */
class HeadDetector private constructor(private val interpreter: Interpreter) {
  /** How far either side of the line to search, as a fraction of the picture's width. */
  var searchHalfWidth = 0.3
  /** The longer side of what the model looks at, in pixels (a multiple of 32). */
  var inputLong = 384

  private var shape = intArrayOf(0, 0)
  private var input: ByteBuffer? = null
  private val output = Array(1) { Array(6) { FloatArray(56) } }
  private var pixels = IntArray(0)

  companion object {
    const val MODEL = "movenet_multipose.tflite"
    private const val POINT_SCORE = 0.25f
    private const val PERSON_SCORE = 0.2f

    /** Null if the model isn't in the app (it's downloaded when the app is built). */
    fun create(context: Context): HeadDetector? = runCatching {
      val fd = context.assets.openFd(MODEL)
      val model = FileInputStream(fd.fileDescriptor).channel.map(FileChannel.MapMode.READ_ONLY, fd.startOffset, fd.declaredLength)
      HeadDetector(Interpreter(model, Interpreter.Options().setNumThreads(4)))
    }.onFailure { Log.w("HeadDetector", "couldn't load the head finder", it) }.getOrNull()
  }

  /** Heads in `frame` (a picture the right way up), in the picture's 0…1 coordinates. */
  fun detect(frame: Bitmap, setup: LineSetup): List<HeadPoint> {
    val fw = frame.width
    val fh = frame.height
    val x0 = max(0.0, setup.lineX - searchHalfWidth)
    val x1 = min(1.0, setup.lineX + searchHalfWidth)
    val top = max(0.0, setup.zoneTop - 0.1)
    val bottom = min(1.0, setup.zoneBottom + 0.05)
    if (x1 - x0 < 0.05 || bottom - top < 0.05) return emptyList()
    val rx = (x0 * fw).toInt()
    val ry = (top * fh).toInt()
    val rw = max(1, min(fw - rx, ((x1 - x0) * fw).toInt()))
    val rh = max(1, min(fh - ry, ((bottom - top) * fh).toInt()))

    // The model takes any size that's a multiple of 32: keep the region's shape, longer side inputLong.
    val scale = inputLong.toDouble() / max(rw, rh)
    val iw = max(32, (rw * scale / 32).roundToInt() * 32)
    val ih = max(32, (rh * scale / 32).roundToInt() * 32)
    val crop = Bitmap.createBitmap(frame, rx, ry, rw, rh)
    val scaled = Bitmap.createScaledBitmap(crop, iw, ih, true)
    fill(scaled, iw, ih)
    interpreter.run(input, output)

    val found = mutableListOf<HeadPoint>()
    for (person in output[0]) {
      if (person[55] < PERSON_SCORE) continue
      head(person, rx, ry, rw, rh, fw, fh)?.let { found.add(it) }
    }
    return found
  }

  private fun fill(bmp: Bitmap, w: Int, h: Int) {
    val type = interpreter.getInputTensor(0).dataType()
    if (shape[0] != w || shape[1] != h || input == null) {
      interpreter.resizeInput(0, intArrayOf(1, h, w, 3))
      interpreter.allocateTensors()
      shape = intArrayOf(w, h)
      val bytesPer = if (type == DataType.UINT8) 1 else 4
      input = ByteBuffer.allocateDirect(w * h * 3 * bytesPer).order(ByteOrder.nativeOrder())
      pixels = IntArray(w * h)
    }
    val buf = input!!
    buf.rewind()
    bmp.getPixels(pixels, 0, w, 0, 0, w, h)
    for (p in pixels) {
      val r = (p shr 16) and 0xFF
      val g = (p shr 8) and 0xFF
      val b = p and 0xFF
      when (type) {
        DataType.UINT8 -> { buf.put(r.toByte()); buf.put(g.toByte()); buf.put(b.toByte()) }
        DataType.INT32 -> { buf.putInt(r); buf.putInt(g); buf.putInt(b) }
        else -> { buf.putFloat(r.toFloat()); buf.putFloat(g.toFloat()); buf.putFloat(b.toFloat()) }
      }
    }
    buf.rewind()
  }

  /**
   * One person's head. The model gives 17 points as (y, x, score), 0…1 across what it looked at:
   * 0 nose, 1–2 eyes, 3–4 ears, 5–6 shoulders.
   */
  private fun head(p: FloatArray, rx: Int, ry: Int, rw: Int, rh: Int, fw: Int, fh: Int): HeadPoint? {
    fun ok(k: Int) = p[k * 3 + 2] >= POINT_SCORE
    // A point in the whole picture's pixels.
    fun px(k: Int) = rx + p[k * 3 + 1] * rw
    fun py(k: Int) = ry + p[k * 3] * rh
    val face = (0..4).filter(::ok)
    val shoulderPx = if (ok(5) && ok(6)) hypot(px(5) - px(6), py(5) - py(6)).toDouble() else null

    val cx: Double
    val cy: Double
    val conf: Double
    if (face.isNotEmpty()) {
      cx = face.map { px(it).toDouble() }.average()
      cy = face.map { py(it).toDouble() }.average()
      conf = face.map { p[it * 3 + 2].toDouble() }.average()
    } else if (shoulderPx != null) {
      // No face points: the head sits above the middle of the shoulders, about half their width up.
      cx = (px(5) + px(6)) / 2.0
      cy = (py(5) + py(6)) / 2.0 - shoulderPx * 0.5
      conf = (p[5 * 3 + 2] + p[6 * 3 + 2]) / 2.0 * 0.7
    } else {
      return null
    }
    // A head is about half as wide as the shoulders; else the distance between the ears.
    var sizePx = (shoulderPx ?: 0.0) * 0.5
    if (sizePx <= 0 && ok(3) && ok(4)) sizePx = hypot(px(3) - px(4), py(3) - py(4)).toDouble()
    val size = if (sizePx > 0) sizePx / fw else 0.03
    return HeadPoint(cx / fw, cy / fh, size, conf)
  }
}
