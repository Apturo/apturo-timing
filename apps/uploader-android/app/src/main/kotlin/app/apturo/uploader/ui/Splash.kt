package app.apturo.uploader.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.CenterFocusWeak
import androidx.compose.material.icons.filled.TouchApp
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.apturo.uploader.AppModel
import app.apturo.uploader.core.TimingMode

/** The opening screen, every time the app starts: Apturo's mark and line, then how this phone times. Either way up. */
@Composable
fun SplashScreen(model: AppModel) {
  BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding()) {
    val wide = maxWidth > maxHeight
    Box(
      Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 20.dp).heightIn(min = maxHeight - 40.dp),
      contentAlignment = Alignment.Center,
    ) {
      if (wide) {
        Row(horizontalArrangement = Arrangement.spacedBy(44.dp), verticalAlignment = Alignment.CenterVertically) {
          // Half each, so the choices aren't squeezed on a small phone.
          Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) { Brand(wide = true) }
          Box(Modifier.weight(1f)) { Choices(model) }
        }
      } else {
        Column(verticalArrangement = Arrangement.spacedBy(36.dp), horizontalAlignment = Alignment.CenterHorizontally) {
          Brand(wide = false)
          Choices(model)
        }
      }
    }
  }
}

@Composable
private fun Brand(wide: Boolean) {
  val context = LocalContext.current
  Column(
    Modifier.widthIn(max = 380.dp),
    horizontalAlignment = if (wide) Alignment.Start else Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    Row(Modifier.semantics(mergeDescendants = true) { contentDescription = "Apturo" }, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
      ApturoMark(58.dp)
      Text("Apturo", fontSize = 48.sp, fontWeight = FontWeight.Bold)
    }
    Text("Uploader", fontSize = 28.sp, fontWeight = FontWeight.SemiBold)
    Row(Modifier.clickable(role = Role.Button) { openUrl(context, APTURO_LINK) }, verticalAlignment = Alignment.CenterVertically) {
      Text(
        "Free timing from Apturo, the coaching marketplace for every sport",
        color = Palette.muted, fontSize = 15.sp, textAlign = if (wide) TextAlign.Start else TextAlign.Center,
        modifier = Modifier.weight(1f, fill = false),
      )
      Icon(Icons.AutoMirrored.Filled.OpenInNew, null, Modifier.padding(start = 4.dp).size(14.dp), tint = Palette.muted)
    }
    Row(
      Modifier.clickable(role = Role.Button) { openUrl(context, HOW_IT_WORKS) }.heightIn(min = 48.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text("How it works", color = MaterialTheme.colorScheme.primary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
      Icon(Icons.AutoMirrored.Filled.OpenInNew, null, Modifier.padding(start = 4.dp).size(14.dp), tint = MaterialTheme.colorScheme.primary)
    }
  }
}

@Composable
private fun Choices(model: AppModel) {
  Column(Modifier.widthIn(max = 440.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
    Text("How will this phone time?", fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
    ModeCard(
      model, TimingMode.camera, Icons.Filled.CenterFocusWeak, "Camera + Tap",
      "Stand the phone on the start or finish line. It records a time when a head crosses, and you tap for any it misses. Landscape.",
    )
    ModeCard(
      model, TimingMode.tap, Icons.Filled.TouchApp, "Tap only",
      "A big button to tap as each competitor crosses, like a push button. Good as a backup, or with nowhere to stand the phone. Portrait.",
    )
  }
}

/** One of the two choices: a big button. */
@Composable
private fun ModeCard(model: AppModel, mode: TimingMode, icon: ImageVector, title: String, text: String) {
  val last = model.settings.lastMode == mode
  // The camera check failed last time. It can still be opened, which checks again.
  val tooSlow = mode == TimingMode.camera && model.settings.cameraTooSlow == true
  val shape = RoundedCornerShape(18.dp)
  Row(
    Modifier.fillMaxWidth()
      .background(Color.White.copy(alpha = 0.07f), shape)
      .border(BorderStroke(1.dp, Color.White.copy(alpha = if (last) 0.35f else 0.12f)), shape)
      .clickable(role = Role.Button) { model.choose(mode) }
      .padding(16.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(16.dp),
  ) {
    Box(Modifier.size(60.dp).background(Palette.green.copy(alpha = 0.16f), RoundedCornerShape(14.dp)), contentAlignment = Alignment.Center) {
      Icon(icon, null, Modifier.size(32.dp), tint = Palette.green)
    }
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
      if (tooSlow) Text("TOO SLOW ON THIS PHONE", fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Palette.warn)
      else if (last) Text("LAST TIME", fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Palette.green)
      Text(title, fontSize = 20.sp, fontWeight = FontWeight.Bold)
      Text(
        if (tooSlow) "It couldn't find heads often enough when it was last checked. Open it to check again, or use Tap only." else text,
        fontSize = 13.sp, color = Palette.muted,
      )
    }
    Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Palette.muted)
  }
}
