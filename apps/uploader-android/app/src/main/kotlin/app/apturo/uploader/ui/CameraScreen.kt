package app.apturo.uploader.ui

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.hardware.display.DisplayManager
import android.net.Uri
import android.provider.Settings
import android.view.Display
import android.view.Surface
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.DarkMode
import androidx.compose.material.icons.filled.FiberManualRecord
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.apturo.uploader.AppModel
import app.apturo.uploader.Page
import app.apturo.uploader.core.Direction
import app.apturo.uploader.core.HeadSpeed
import app.apturo.uploader.core.TimingMode
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

/** The column of buttons on the right; the status bar and hint stop short of it. */
private val ControlsWidth = 130.dp

/** The camera with its line. Stopped: line it up. Recording: it times. */
@Composable
fun CameraScreen(model: AppModel) {
  val context = LocalContext.current
  val owner = LocalLifecycleOwner.current
  var allowed by remember { mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) }
  var asked by remember { mutableStateOf(false) }
  val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
    allowed = it
    asked = true
  }
  LaunchedEffect(Unit) { if (!allowed) ask.launch(Manifest.permission.CAMERA) }

  val previewView = remember {
    PreviewView(context).apply {
      scaleType = PreviewView.ScaleType.FIT_CENTER
      implementationMode = PreviewView.ImplementationMode.COMPATIBLE
    }
  }
  val rotation = rememberDisplayRotation(context)
  DisposableEffect(allowed) {
    if (allowed) model.startCamera(owner, previewView.surfaceProvider, rotation)
    onDispose { model.stopCamera() }
  }
  var cameraRotation by remember { mutableIntStateOf(rotation) }
  LaunchedEffect(rotation) {
    // The screen often finishes turning to landscape just after the camera starts. A quarter turn
    // needs the camera started again: the preview keeps its old shape otherwise.
    val quarterTurn = (rotation - cameraRotation) % 2 != 0
    cameraRotation = rotation
    if (quarterTurn && allowed) model.startCamera(owner, previewView.surfaceProvider, rotation) else model.camera.setRotation(rotation)
  }
  LevelSensor(model, context, rotation)

  var pairingHidden by remember { mutableStateOf(false) }
  val code = model.status.pairingCode
  LaunchedEffect(code) { if (code != null) pairingHidden = false }

  BoxWithConstraints(Modifier.fillMaxSize().background(Color.Black)) {
    val density = LocalDensity.current
    val s = model.stats
    val aspect = if (s.width > 0 && s.height > 0) s.width.toFloat() / s.height else 16f / 9
    val rect = with(density) { fitted(aspect, maxWidth.toPx(), maxHeight.toPx()) }
    with(density) {
      AndroidView(
        { previewView },
        Modifier.offset { IntOffset(rect.left.roundToInt(), rect.top.roundToInt()) }.size(rect.width.toDp(), rect.height.toDp()),
      )
    }
    LineOverlay(model, rect)

    if (model.dimmed) {
      Box(
        Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.85f))
          .clickable(remember { MutableInteractionSource() }, null) { model.undim() },
        contentAlignment = Alignment.Center,
      ) { Text("Timing. Tap anywhere to see the camera.", fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = Palette.muted) }
    }

    StatusBar(model, Modifier.align(Alignment.TopStart).padding(start = 12.dp, top = 8.dp, end = ControlsWidth + 12.dp))
    Controls(model, Modifier.align(Alignment.CenterEnd).padding(end = 12.dp).width(ControlsWidth))
    LastTime(model, Modifier.align(Alignment.BottomStart).padding(start = 14.dp, bottom = 10.dp))

    if (!model.recording || model.cameraFailed) {
      val message = when {
        model.cameraFailed -> "The camera couldn't start. Tap still works while recording. Close any other app using the camera, then open this app again."
        s.notLandscape -> "Turn the phone on its side: the camera times in landscape."
        !model.camera.hasHeadFinder -> "This build has no head finder (its model wasn't downloaded). Tap still works."
        model.checkingSpeed -> "Checking that this phone is fast enough to time with its camera…"
        s.speed == HeadSpeed.Verdict.borderline -> "This phone is only just fast enough. It can miss fast or distant competitors, so have someone tap for each one too."
        else -> "Drag the green line onto the finish line, and the dashed lines to the top and bottom of where competitors pass. Then Record."
      }
      Text(
        message,
        Modifier.align(Alignment.TopCenter).padding(top = 48.dp, start = 12.dp, end = ControlsWidth + 24.dp).widthIn(max = 460.dp)
          .background(Color.Black.copy(alpha = 0.6f), RoundedCornerShape(10.dp)).padding(10.dp),
        fontSize = 15.sp, textAlign = TextAlign.Center,
      )
    }
    if (code != null && !pairingHidden) {
      Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { PairingCard(model, code, context) { pairingHidden = true } }
    }
    if (model.tooSlow && !model.recording) TooSlow(model)
    if (!allowed && asked) NoCamera(context)
  }
}

@Composable
private fun Controls(model: AppModel, modifier: Modifier) {
  Column(modifier, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
      FilledTonalIconButton(onClick = { model.open(Page.Settings) }) { Icon(Icons.Filled.Settings, "Settings") }
      FilledTonalIconButton(onClick = { model.open(Page.Times) }) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
          Icon(Icons.AutoMirrored.Filled.List, "Times", Modifier.size(16.dp))
          Text("${model.crossings.size}", fontSize = 10.sp)
        }
      }
    }
    TapButton(model, 96.dp, enabled = model.recording)
    Button(
      onClick = { model.changeRecording(!model.recording) },
      Modifier.width(118.dp),
      enabled = model.recording || !(model.tooSlow || model.checkingSpeed),
      colors = ButtonDefaults.buttonColors(containerColor = if (model.recording) Color.Gray else Palette.bad, contentColor = Color.White),
    ) {
      Icon(if (model.recording) Icons.Filled.Stop else Icons.Filled.FiberManualRecord, null, Modifier.size(18.dp))
      Text(if (model.recording) " Stop" else " Record", fontWeight = FontWeight.SemiBold)
    }
    if (model.recording && !model.dimmed) {
      FilledTonalButton(onClick = { model.dim() }, Modifier.width(118.dp), contentPadding = PaddingValues(horizontal = 8.dp)) {
        Icon(Icons.Filled.DarkMode, null, Modifier.size(16.dp))
        Text(" Dim screen", fontSize = 13.sp, maxLines = 1, softWrap = false)
      }
    }
  }
}

@Composable
private fun LastTime(model: AppModel, modifier: Modifier) {
  val last = model.crossings.firstOrNull() ?: return
  Column(modifier.background(Color.Black.copy(alpha = 0.55f), RoundedCornerShape(10.dp)).padding(horizontal = 12.dp, vertical = 6.dp)) {
    Text(last.deviceTime, fontSize = 32.sp, fontWeight = FontWeight.SemiBold, fontFamily = FontFamily.Monospace)
    Text(last.headline + if (model.isDelivered(last)) " · ledger has it ✓" else " · waiting to send", fontSize = 12.sp, color = Palette.muted)
  }
}

/** The line, the zone, the direction of travel and the heads the phone sees. Drag the line and the zone's edges while lining up. */
@Composable
private fun LineOverlay(model: AppModel, rect: androidx.compose.ui.geometry.Rect) {
  val s = model.settings.setup
  val density = LocalDensity.current
  val current by rememberUpdatedState(model)
  val recording = model.recording
  Box(Modifier.fillMaxSize()) {
    Canvas(
      Modifier.fillMaxSize().pointerInput(rect, recording) {
        if (recording) return@pointerInput
        val lineGrab = 30.dp.toPx()
        val edgeGrab = 18.dp.toPx()
        awaitEachGesture {
          val down = awaitFirstDown(requireUnconsumed = true)
          val st = current.settings.setup
          val x = rect.left + st.lineX.toFloat() * rect.width
          val top = rect.top + st.zoneTop.toFloat() * rect.height
          val bottom = rect.top + st.zoneBottom.toFloat() * rect.height
          val p = down.position
          if (!rect.contains(p)) return@awaitEachGesture
          // The line first (it crosses both edges), then whichever edge is nearer.
          val target = when {
            abs(p.x - x) <= lineGrab -> 0
            abs(p.y - top) <= edgeGrab && abs(p.y - top) <= abs(p.y - bottom) -> 1
            abs(p.y - bottom) <= edgeGrab -> 2
            else -> return@awaitEachGesture
          }
          down.consume()
          fun move(at: Offset) {
            when (target) {
              0 -> current.updateSetup { it.copy(lineX = ((at.x - rect.left) / rect.width).toDouble().coerceIn(0.05, 0.95)) }
              1 -> current.updateSetup { it.copy(zoneTop = ((at.y - rect.top) / rect.height).toDouble().coerceIn(0.0, it.zoneBottom - 0.1)) }
              else -> current.updateSetup { it.copy(zoneBottom = ((at.y - rect.top) / rect.height).toDouble().coerceIn(it.zoneTop + 0.1, 1.0)) }
            }
          }
          move(p)
          while (true) {
            val e = awaitPointerEvent()
            val ch = e.changes.firstOrNull { it.id == down.id } ?: break
            if (!ch.pressed) break
            move(ch.position)
            ch.consume()
          }
        }
      },
    ) {
      val x = rect.left + s.lineX.toFloat() * rect.width
      val top = rect.top + s.zoneTop.toFloat() * rect.height
      val bottom = rect.top + s.zoneBottom.toFloat() * rect.height
      // Outside the zone is shaded: nothing there counts.
      val shade = Color.Black.copy(alpha = 0.45f)
      drawRect(shade, Offset(rect.left, rect.top), Size(rect.width, maxOf(0f, top - rect.top)))
      drawRect(shade, Offset(rect.left, bottom), Size(rect.width, maxOf(0f, rect.bottom - bottom)))
      val dash = PathEffect.dashPathEffect(floatArrayOf(8.dp.toPx(), 6.dp.toPx()))
      for (y in listOf(top, bottom)) {
        drawLine(Color.White.copy(alpha = 0.8f), Offset(rect.left, y), Offset(rect.right, y), 1.5.dp.toPx(), pathEffect = dash)
        if (!recording) {
          drawRoundRect(
            Color.White.copy(alpha = 0.9f), Offset(rect.left + 18.dp.toPx(), y - 4.dp.toPx()), Size(44.dp.toPx(), 8.dp.toPx()),
            androidx.compose.ui.geometry.CornerRadius(4.dp.toPx()),
          )
        }
      }
      // The line.
      val w = if (model.flashing) 6.dp.toPx() else 3.dp.toPx()
      drawLine(Color.Black.copy(alpha = 0.5f), Offset(x + 1.dp.toPx(), rect.top), Offset(x + 1.dp.toPx(), rect.bottom), w + 2.dp.toPx())
      drawLine(if (model.flashing) Color.White else Palette.green, Offset(x, rect.top), Offset(x, rect.bottom), w)
      // Heads, while lining up (or always, if asked).
      if (model.settings.showDetections) {
        for (h in model.heads) {
          val r = maxOf(7.dp.toPx(), (h.size * rect.width / 2).toFloat())
          drawCircle(Color.Yellow, r, Offset(rect.left + h.x.toFloat() * rect.width, rect.top + h.y.toFloat() * rect.height), style = Stroke(2.dp.toPx()))
        }
      }
    }
    // Direction of travel, below the zone: the status bar and the hint use the top.
    with(density) {
      val x = rect.left + s.lineX.toFloat() * rect.width
      val bottom = rect.top + s.zoneBottom.toFloat() * rect.height
      val y = minOf(rect.bottom - 30.dp.toPx(), bottom + 28.dp.toPx())
      FilledTonalIconButton(
        onClick = { model.updateSetup { it.copy(direction = it.direction.reversed) } },
        enabled = !recording,
        modifier = Modifier.offset { IntOffset((x - 24.dp.toPx()).roundToInt(), (y - 24.dp.toPx()).roundToInt()) }.size(48.dp),
      ) {
        Icon(
          if (s.direction == Direction.LEFT_TO_RIGHT) Icons.AutoMirrored.Filled.ArrowForward else Icons.AutoMirrored.Filled.ArrowBack,
          if (s.direction == Direction.LEFT_TO_RIGHT) "Competitors go left to right" else "Competitors go right to left",
        )
      }
    }
  }
}

/** Below the minimum: say so plainly, and offer what does work. */
@Composable
private fun TooSlow(model: AppModel) {
  Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.6f)).clickable(remember { MutableInteractionSource() }, null) {}, contentAlignment = Alignment.Center) {
    Column(
      Modifier.widthIn(max = 460.dp).background(Palette.panel, RoundedCornerShape(18.dp)).padding(24.dp),
      horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Text("This phone is too slow for camera timing", fontSize = 22.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
      val ms = model.stats.betweenLooksMs
      Text(
        "It would miss most competitors, or all of them. " +
          (if (ms != null) "It looks for heads every ${ms.roundToInt()} ms, and needs to manage ${(HeadSpeed.MINIMUM * 1000).roundToInt()} ms or less. " else "") +
          "Tap only works well on any phone.",
        color = Palette.muted, textAlign = TextAlign.Center,
      )
      Button(onClick = { model.choose(TimingMode.tap) }) { Text("Use Tap only", fontWeight = FontWeight.SemiBold) }
      Row(verticalAlignment = Alignment.CenterVertically) {
        TextButton(onClick = { model.checkSpeed() }) { Text("Check again") }
        TextButton(onClick = { model.choose(null) }) { Text("Back") }
      }
      Text("If it's hot or saving battery, let it cool or turn battery saver off, then check again.", fontSize = 13.sp, color = Palette.muted, textAlign = TextAlign.Center)
    }
  }
}

@Composable
private fun NoCamera(context: Context) {
  Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
    Column(
      Modifier.widthIn(max = 420.dp).background(Palette.panel, RoundedCornerShape(18.dp)).padding(24.dp),
      horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Text("Apturo Uploader needs the camera", fontSize = 22.sp, fontWeight = FontWeight.Bold)
      Text("Allow it in Settings › Apps › Apturo Uploader › Permissions.", color = Palette.muted, textAlign = TextAlign.Center)
      Button(onClick = {
        context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }) { Text("Open Settings") }
    }
  }
}

/** The display's rotation (Surface.ROTATION_*), read again whenever the screen turns. */
@Suppress("DEPRECATION")
/**
 * The display's rotation, kept up to date. Turning the phone over from one landscape to the
 * other doesn't change the configuration, so this listens to the display itself. The display can
 * report a change before its rotation can be read, with nothing after it, so it's also read twice a
 * second: a wrong one would leave the picture sideways and find no heads.
 */
@Composable
private fun rememberDisplayRotation(context: Context): Int {
  val dm = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
  fun read() = dm.getDisplay(Display.DEFAULT_DISPLAY)?.rotation ?: Surface.ROTATION_0
  var rotation by remember { mutableIntStateOf(read()) }
  DisposableEffect(dm) {
    val listener = object : DisplayManager.DisplayListener {
      override fun onDisplayAdded(id: Int) {}
      override fun onDisplayRemoved(id: Int) {}
      override fun onDisplayChanged(id: Int) {
        if (id == Display.DEFAULT_DISPLAY) rotation = read()
      }
    }
    dm.registerDisplayListener(listener, android.os.Handler(android.os.Looper.getMainLooper()))
    rotation = read()
    onDispose { dm.unregisterDisplayListener(listener) }
  }
  LaunchedEffect(dm) {
    while (true) {
      delay(500)
      rotation = read()
    }
  }
  return rotation
}

/** How far the phone leans left or right, for the Level chip, while lining up. */
@Composable
private fun LevelSensor(model: AppModel, context: Context, rotation: Int) {
  val recording = model.recording
  DisposableEffect(recording, rotation) {
    val sm = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    val gravity = sm.getDefaultSensor(Sensor.TYPE_GRAVITY) ?: sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
    val listener = object : SensorEventListener {
      override fun onSensorChanged(e: SensorEvent) {
        val (gx, gy) = e.values[0].toDouble() to e.values[1].toDouble()
        // Level when gravity runs straight down the screen as it's shown.
        val deg = when (rotation) {
          Surface.ROTATION_90 -> atan2(gy, gx)
          Surface.ROTATION_270 -> atan2(-gy, -gx)
          Surface.ROTATION_180 -> atan2(gx, -gy)
          else -> atan2(-gx, gy)
        } * 180 / Math.PI
        model.tilt = deg
      }

      override fun onAccuracyChanged(s: Sensor?, a: Int) {}
    }
    if (!recording && gravity != null) sm.registerListener(listener, gravity, SensorManager.SENSOR_DELAY_UI)
    onDispose { sm.unregisterListener(listener) }
  }
}
