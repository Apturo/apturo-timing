package app.apturo.uploader.ui

import android.os.SystemClock
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.background
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.TouchApp
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.apturo.uploader.AppModel
import app.apturo.uploader.Page
import app.apturo.uploader.core.Channels
import app.apturo.uploader.core.hostSeconds
import app.apturo.uploader.core.pressTime
import kotlin.math.hypot
import kotlin.math.min

/**
 * Tap only: no camera, just a big button tapped as each competitor crosses, like a push button.
 * Portrait, one-handed. Each tap goes to the ledger on channel C1, as a manual time.
 */
@Composable
fun TapScreen(model: AppModel) {
  val context = LocalContext.current
  var pairingHidden by remember { mutableStateOf(false) }
  val code = model.status.pairingCode
  LaunchedEffect(code) { if (code != null) pairingHidden = false }

  Box(Modifier.fillMaxSize().safeDrawingPadding()) {
    Column(Modifier.fillMaxSize().padding(horizontal = 20.dp, vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
      Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Icon(Icons.Filled.TouchApp, null, Modifier.size(20.dp))
        Text("Tap only", fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.weight(1f))
        FilledTonalButton(onClick = { model.open(Page.Times) }, Modifier.semantics { contentDescription = "Times" }) {
          Icon(Icons.AutoMirrored.Filled.List, null, Modifier.size(18.dp))
          Text("  ${model.crossings.size}")
        }
        FilledTonalIconButton(onClick = { model.open(Page.Settings) }) { Icon(Icons.Filled.Settings, "Settings") }
      }
      StatusBar(model, Modifier.fillMaxWidth())
      LastTime(model)
      // The button takes whatever height the text leaves, so nothing overlaps on a small phone.
      BoxWithConstraints(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
        TapButton(model, min(maxWidth.value, maxHeight.value).dp, enabled = true)
      }
      Text(
        "Tap the moment each competitor crosses the line. Times go to the ledger on channel ${Channels.TAP} as manual times.",
        fontSize = 13.sp, color = Palette.muted, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 12.dp),
      )
      Recent(model)
    }
    if (code != null && !pairingHidden) {
      Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.5f)).padding(16.dp), contentAlignment = Alignment.Center) {
        PairingCard(model, code, context) { pairingHidden = true }
      }
    }
  }
}

@Composable
private fun LastTime(model: AppModel) {
  val last = model.crossings.firstOrNull()
  Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.semantics(mergeDescendants = true) {}) {
    if (last != null) {
      BigTime(last.deviceTime, Color.Unspecified)
      Text(last.headline + if (model.isDelivered(last)) " · ledger has it ✓" else " · waiting to send", fontSize = 15.sp, color = Palette.muted)
    } else {
      BigTime("--:--:--.---", Palette.line)
      Text("No times yet", fontSize = 15.sp, color = Palette.muted)
    }
  }
}

/** A time on one line, always shown in full: smaller on a narrow phone or with large text. */
@Composable
private fun BigTime(time: String, color: Color) {
  Text(
    time, color = color, fontWeight = FontWeight.SemiBold, fontFamily = FontFamily.Monospace, letterSpacing = 0.sp,
    maxLines = 1, softWrap = false, autoSize = TextAutoSize.StepBased(minFontSize = 20.sp, maxFontSize = 44.sp, stepSize = 1.sp),
  )
}

/** The few times before the last, so a missed or double tap is easy to spot. */
@Composable
private fun Recent(model: AppModel) {
  Column(Modifier.fillMaxWidth().heightIn(min = 70.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
    for (r in model.crossings.drop(1).take(3)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text(r.deviceTime, fontFamily = FontFamily.Monospace, fontSize = 15.sp)
        Spacer(Modifier.weight(1f))
        Text(r.headline, fontSize = 12.sp, color = Palette.muted, modifier = Modifier.padding(end = 6.dp))
        DeliveredIcon(model.isDelivered(r), 14.dp)
      }
    }
  }
}

/** A touch's time on the host clock. Android stamps touches on the uptime clock, in milliseconds. */
private fun touchHost(uptimeMillis: Long): Double {
  val now = hostSeconds()
  return pressTime(now - (SystemClock.uptimeMillis() - uptimeMillis) / 1000.0, now)
}

/**
 * The Tap button. The time is taken when the finger touches it, not when it lifts, using the touch's
 * own timestamp: a press can last a tenth of a second or more. Every finger that lands counts (two
 * close together are one time, see TapGuard).
 */
@Composable
fun TapButton(model: AppModel, size: Dp, enabled: Boolean) {
  var pressing by remember { mutableStateOf(false) }
  val flash = model.flashing && enabled
  val scale by animateFloatAsState(if (pressing) 0.96f else 1f, tween(80), label = "press")
  val ring by animateFloatAsState(if (flash || pressing) 0.95f else 0.25f, tween(if (flash) 300 else 80), label = "ring")
  Box(
    Modifier.size(size).scale(scale)
      .semantics {
        role = Role.Button
        contentDescription = "Tap"
        stateDescription = if (enabled) "Records a time" else "Records a time while recording"
        onClick { if (enabled) model.tap(); true }
      }
      .pointerInput(enabled) {
        awaitPointerEventScope {
          while (true) {
            val event = awaitPointerEvent()
            val r = this.size.width / 2f
            val c = Offset(r, this.size.height / 2f)
            for (ch in event.changes) {
              val inside = hypot(ch.position.x - c.x, ch.position.y - c.y) <= r
              if (ch.pressed && !ch.previousPressed && inside) {
                if (enabled) model.tap(touchHost(ch.uptimeMillis))
                ch.consume()
              }
            }
            pressing = event.changes.any { it.pressed && hypot(it.position.x - c.x, it.position.y - c.y) <= r }
          }
        }
      },
    contentAlignment = Alignment.Center,
  ) {
    Canvas(Modifier.fillMaxSize()) {
      val r = this.size.minDimension / 2
      drawCircle(if (enabled) Palette.tap.copy(alpha = if (pressing) 1f else 0.92f) else Color.Gray.copy(alpha = 0.35f), r)
      val w = if (flash) maxOf(6.dp.toPx(), r * 0.06f) else 2.dp.toPx()
      drawCircle(Color.White.copy(alpha = ring), r - w / 2, style = Stroke(w))
    }
    Text("Tap", fontSize = (size.value * 0.22f).sp, fontWeight = FontWeight.Bold, color = if (enabled) Color.White else Palette.muted)
  }
}
