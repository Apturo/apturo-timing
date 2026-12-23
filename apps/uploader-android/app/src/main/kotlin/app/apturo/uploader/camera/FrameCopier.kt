package app.apturo.uploader.camera

import android.graphics.Bitmap
import androidx.camera.core.ImageProxy

/**
 * Copies camera frames into half-size pictures of our own, so the camera's few buffers are never
 * held up while heads are looked for or pictures are saved.
 *
 * The pictures come from a ring: one is only reused once [RING] more have been copied, which is
 * longer ago than the recent frames are kept.
 */
class FrameCopier {
  companion object {
    const val RING = 36
  }

  private var ring: Array<Bitmap?> = arrayOfNulls(RING)
  private var next = 0
  private var key = ""
  private var y = ByteArray(0)
  private var u = ByteArray(0)
  private var v = ByteArray(0)
  private var argb = IntArray(0)

  /**
   * A copy of `image` (YUV 4:2:0) at half its width and height. `upsideDown`: the camera gives this
   * phone's frames upside down in landscape, so the copy is turned the right way up.
   */
  fun copy(image: ImageProxy, upsideDown: Boolean): Bitmap? {
    val w = image.width / 2
    val h = image.height / 2
    if (w <= 0 || h <= 0 || image.planes.size < 3) return null
    val k = "${w}x$h"
    if (k != key) {
      key = k
      ring = arrayOfNulls(RING)
      argb = IntArray(w * h)
    }
    val yp = image.planes[0]
    val up = image.planes[1]
    val vp = image.planes[2]
    y = read(yp.buffer, y)
    u = read(up.buffer, u)
    v = read(vp.buffer, v)
    val yRow = yp.rowStride
    val uvRow = up.rowStride
    val uvPix = up.pixelStride
    val last = w * h - 1
    var i = 0
    for (row in 0 until h) {
      val yBase = row * 2 * yRow
      val cBase = row * uvRow
      for (col in 0 until w) {
        val yy = (y.getOrElse(yBase + col * 2) { 0 }.toInt() and 0xFF)
        val ci = cBase + col * uvPix
        val cb = (u.getOrElse(ci) { -128 }.toInt() and 0xFF) - 128
        val cr = (v.getOrElse(ci) { -128 }.toInt() and 0xFF) - 128
        // BT.601 full range, as the camera's YUV is.
        var r = yy + ((91881 * cr) shr 16)
        var g = yy - ((22554 * cb + 46802 * cr) shr 16)
        var b = yy + ((116130 * cb) shr 16)
        if (r < 0) r = 0 else if (r > 255) r = 255
        if (g < 0) g = 0 else if (g > 255) g = 255
        if (b < 0) b = 0 else if (b > 255) b = 255
        argb[if (upsideDown) last - i++ else i++] = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
      }
    }
    val bmp = ring[next] ?: Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).also { ring[next] = it }
    next = (next + 1) % RING
    bmp.setPixels(argb, 0, w, 0, 0, w, h)
    return bmp
  }

  private fun read(b: java.nio.ByteBuffer, into: ByteArray): ByteArray {
    val n = b.remaining()
    val out = if (into.size >= n) into else ByteArray(n)
    b.duplicate().get(out, 0, n)
    return out
  }
}
