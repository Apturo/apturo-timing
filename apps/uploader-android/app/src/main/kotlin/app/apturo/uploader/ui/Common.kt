package app.apturo.uploader.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Camera
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.CloudQueue
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.Straighten
import androidx.compose.material.icons.filled.Thermostat
import androidx.compose.material.icons.filled.Upload
import androidx.compose.material.icons.outlined.AccessTime
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.apturo.uploader.AppModel
import app.apturo.uploader.core.HeadSpeed
import app.apturo.uploader.core.TimingMode
import java.net.URI
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

object Palette {
  val ink = Color(0xFF13181E)
  val panel = Color(0xFF1C222A)
  val line = Color(0xFF2C343E)
  /** The iPhone app's accent. */
  val green = Color(0xFF4AD94D)
  val tap = Color(0xFF8E5CF7)
  val warn = Color(0xFFFFD60A)
  val bad = Color(0xFFFF453A)
  val muted = Color(0xFF9AA3AD)
}

private val scheme: ColorScheme = darkColorScheme(
  primary = Palette.green,
  onPrimary = Color.Black,
  secondary = Palette.tap,
  // Tonal buttons and the selected segment: a neutral grey, not Material's default violet.
  secondaryContainer = Color(0xFF39424D),
  onSecondaryContainer = Color.White,
  background = Palette.ink,
  surface = Palette.ink,
  surfaceVariant = Palette.panel,
  surfaceContainer = Palette.panel,
  surfaceContainerHigh = Palette.panel,
  surfaceContainerHighest = Color(0xFF242B34),
  onSurfaceVariant = Palette.muted,
  outline = Palette.line,
  error = Palette.bad,
)

@Composable
fun ApturoTheme(content: @Composable () -> Unit) {
  MaterialTheme(colorScheme = scheme) {
    Surface(color = Palette.ink, contentColor = Color.White, content = content)
  }
}

/** apturo.app, tagged with where the link was (no trackers: the link only carries these tags). */
const val APTURO_LINK = "https://apturo.app/?utm_source=apturo-timing&utm_medium=uploader&utm_content=android-opening"

/** What the app and Apturo's ledger keep, and for how long. Google Play asks for it in the app. */
const val PRIVACY_LINK = "https://ledger.apturo.app/#/privacy"

/** The website: how the phones, the ledger and the race fit together. */
const val HOW_IT_WORKS = "https://slalom.apturo.app/timing.html"

fun openUrl(context: Context, url: String) {
  runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}

fun copyText(context: Context, label: String, text: String) {
  (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText(label, text))
}

fun shareText(context: Context, text: String) {
  val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
  runCatching { context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}

/** Apturo's mark (from apturo.app/logo): six blades round a dot, in one colour. */
@Composable
fun ApturoMark(size: Dp, color: Color = Color.White) {
  Canvas(Modifier.size(size)) {
    // Drawn on the logo's own 220-unit square, centred: blades from radius 100 in to 38, a dot of 15.
    val s = this.size.minDimension / 220f
    val c = center
    fun at(deg: Double, r: Double) = Offset(c.x + (cos(deg * PI / 180) * r * s).toFloat(), c.y + (sin(deg * PI / 180) * r * s).toFloat())
    val p = Path()
    for (k in 0 until 6) {
      val a = -90.0 + k * 60
      val start = at(a, 100.0)
      p.moveTo(start.x, start.y)
      for (i in 1..24) at(a + 60.0 * i / 24, 100.0).let { p.lineTo(it.x, it.y) }
      at(a + 60, 38.0).let { p.lineTo(it.x, it.y) }
      p.close()
    }
    p.addOval(Rect(Offset(c.x - 15 * s, c.y - 15 * s), Size(30 * s, 30 * s)))
    drawPath(p, color)
  }
}

enum class Tone(val color: Color) { Plain(Color.White), Good(Palette.green), Warn(Palette.warn), Bad(Palette.bad) }

/** A small label on a dark pill. */
@Composable
fun Chip(text: String, icon: ImageVector, tone: Tone = Tone.Plain) {
  Row(
    Modifier.background(Color.Black.copy(alpha = 0.6f), RoundedCornerShape(50)).padding(horizontal = 10.dp, vertical = 5.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(5.dp),
  ) {
    Icon(icon, null, Modifier.size(14.dp), tint = tone.color)
    Text(text, color = tone.color, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
  }
}

/** Small chips along the top: the ledger, the clock and, with the camera, the camera, heat and level. */
@Composable
fun StatusBar(model: AppModel, modifier: Modifier = Modifier) {
  val s = model.status
  Row(modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    val name = s.uploaderName ?: model.settings.name
    val e = s.lastError
    when {
      s.keyRefused -> Chip("Key refused: pair again in Settings", Icons.Filled.Block, Tone.Bad)
      s.pairingCode != null -> Chip("Not paired yet", Icons.Filled.Link, Tone.Warn)
      e != null && (s.queued > 0 || s.lastLedgerContact == null) -> Chip("${s.queued} waiting · $e", Icons.Filled.CloudOff, Tone.Warn)
      s.queued > 0 -> Chip("$name · sending ${s.queued}", Icons.Filled.Upload)
      s.lastLedgerContact == null -> Chip("Connecting…", Icons.Filled.CloudQueue)
      else -> Chip(name, Icons.Filled.CloudDone, Tone.Good)
    }
    val u = s.clockUncertaintyMs
    if (s.clockSynced && u != null) Chip("Clock ±%.0f ms".format(maxOf(1.0, u)), Icons.Filled.Schedule, if (u < 50) Tone.Good else Tone.Warn)
    else Chip("Clock not synced", Icons.Outlined.AccessTime, Tone.Warn)
    if (model.mode == TimingMode.camera) {
      val fps = model.stats.fps.toInt()
      Chip("$fps fps" + if (model.stats.awake) " · looking" else "", Icons.Filled.Camera, if (model.cameraRate > 0 && fps < model.cameraRate / 2) Tone.Warn else Tone.Plain)
      when (model.stats.speed) {
        HeadSpeed.Verdict.tooSlow -> Chip("Too slow: tap each one", Icons.Filled.Speed, Tone.Bad)
        HeadSpeed.Verdict.borderline -> Chip("Only just fast enough: tap too", Icons.Filled.Speed, Tone.Warn)
        else -> {}
      }
      if (model.hot) Chip("Hot: 30 fps", Icons.Filled.Thermostat, Tone.Warn)
      val t = model.tilt
      if (!model.recording && t != null) {
        val off = abs(t)
        Chip(if (off < 1) "Level" else "Tilted %.0f°".format(off), Icons.Filled.Straighten, if (off < 1) Tone.Good else if (off < 3) Tone.Plain else Tone.Warn)
      }
    }
  }
}

/** Shown over the camera or Tap until someone types the pairing code into the console (network mode). */
@Composable
fun PairingCard(model: AppModel, code: String, context: Context, onHide: () -> Unit) {
  val host = runCatching { URI(model.settings.ledgerUrl).host }.getOrNull() ?: model.settings.ledgerUrl
  Column(
    Modifier.widthIn(max = 460.dp).background(Palette.panel, RoundedCornerShape(18.dp)).padding(20.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Text("Pair this phone", fontSize = 22.sp, fontWeight = FontWeight.Bold)
    Text("On a computer or another phone, sign in at $host, open Uploaders and type in this code:", color = Palette.muted)
    SelectionContainer(Modifier.fillMaxWidth()) {
      Text(code, Modifier.fillMaxWidth(), fontSize = 50.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
    }
    // Wraps whole buttons, not their words, when the phone is narrow.
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
      val padding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)
      OutlinedButton(onClick = { copyText(context, "Pairing code", code) }, contentPadding = padding) { Text("Copy code") }
      OutlinedButton(onClick = { shareText(context, model.settings.ledgerUrl + "/#/pair/" + code) }, contentPadding = padding) { Text("Send link") }
      TextButton(onClick = onHide) { Text("Hide") }
    }
    Text(
      if (model.mode == TimingMode.tap) "Taps already record times. They wait on this phone until it's paired."
      else "The camera already records times. They wait on this phone until it's paired.",
      fontSize = 13.sp, color = Palette.muted,
    )
  }
}

/** Ticks once the ledger has a time, a clock while it waits. */
@Composable
fun DeliveredIcon(delivered: Boolean, size: Dp = 18.dp) {
  Icon(
    if (delivered) Icons.Filled.CheckCircle else Icons.Filled.Schedule,
    if (delivered) "The ledger has it" else "Waiting to send",
    Modifier.size(size),
    tint = if (delivered) Palette.green else Palette.muted,
  )
}

/** The largest rectangle of `aspect` that fits in `size`, centred: where the camera picture is drawn. */
fun fitted(aspect: Float, width: Float, height: Float): Rect {
  if (width <= 0 || height <= 0) return Rect.Zero
  var w = width
  var h = width / aspect
  if (h > height) {
    h = height
    w = h * aspect
  }
  return Rect(Offset((width - w) / 2, (height - h) / 2), Size(w, h))
}
