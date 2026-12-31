package app.apturo.uploader

import android.app.Application
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.os.Bundle
import android.os.SystemClock
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import app.apturo.uploader.core.HostClock
import app.apturo.uploader.core.TimingMode
import app.apturo.uploader.ui.ApturoTheme
import app.apturo.uploader.ui.CameraScreen
import app.apturo.uploader.ui.PageHost
import app.apturo.uploader.ui.SetupScreen
import app.apturo.uploader.ui.SplashScreen
import app.apturo.uploader.ui.TapScreen

class UploaderApp : Application() {
  /** One for the whole process, so turning the screen or reopening the window keeps everything. */
  val model: AppModel by lazy { AppModel(this) }

  override fun onCreate() {
    super.onCreate()
    // Camera frames and touches are turned onto this clock: steady, and it counts deep sleep.
    HostClock.nanos = SystemClock::elapsedRealtimeNanos
  }
}

class MainActivity : ComponentActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // The app is always dark, so the clock and battery are always light, whatever the phone's theme.
    enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
    val model = (application as UploaderApp).model
    setContent { ApturoTheme { Root(model, this) } }
  }
}

@Composable
private fun Root(model: AppModel, activity: ComponentActivity) {
  val mode = model.mode
  val connected = model.settings.connected
  val cameraOn = mode == TimingMode.camera && connected

  // The camera works in landscape only (its picture and line are laid out that way), either way up
  // until it records: then the screen stays put, or a knock could move the line. Tap only is
  // portrait, one-handed; the opening screen and set-up take either.
  LaunchedEffect(mode, model.recording) {
    activity.requestedOrientation = when (mode) {
      TimingMode.camera -> if (model.recording) ActivityInfo.SCREEN_ORIENTATION_LOCKED else ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
      TimingMode.tap -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
      null -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }
  }

  // The screen stays on while timing: a backup timer mustn't find it locked.
  val keepOn = mode == TimingMode.tap || cameraOn
  DisposableEffect(keepOn) {
    if (keepOn) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    onDispose {}
  }

  // Dim screen: saves the battery while the camera keeps going.
  LaunchedEffect(model.dimmed) {
    val lp = activity.window.attributes
    lp.screenBrightness = if (model.dimmed) 0.05f else WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
    activity.window.attributes = lp
  }

  // The camera gets the whole screen.
  // Again when the screen turns, which can bring the bars back.
  val orientation = LocalConfiguration.current.orientation
  LaunchedEffect(cameraOn, orientation) {
    val c = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
    if (cameraOn) {
      c.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      c.hide(WindowInsetsCompat.Type.systemBars())
    } else {
      c.show(WindowInsetsCompat.Type.systemBars())
    }
  }

  BackHandler(enabled = model.pages.isNotEmpty()) { model.back() }
  BackHandler(enabled = model.pages.isEmpty() && mode != null && !connected) { model.choose(null) }

  Box(Modifier.fillMaxSize()) {
    when {
      mode == null -> SplashScreen(model)
      !connected -> SetupScreen(model)
      mode == TimingMode.tap -> TapScreen(model)
      else -> CameraScreen(model)
    }
    model.pages.lastOrNull()?.let { PageHost(model, it) }
  }
}
