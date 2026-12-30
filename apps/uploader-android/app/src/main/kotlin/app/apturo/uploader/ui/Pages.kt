package app.apturo.uploader.ui

import android.graphics.BitmapFactory
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material.icons.filled.Apps
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Science
import androidx.compose.material.icons.filled.TouchApp
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.filled.Waves
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.apturo.uploader.AppModel
import app.apturo.uploader.CrossingRecord
import app.apturo.uploader.Page
import app.apturo.uploader.core.SimButton
import app.apturo.uploader.core.TimingMode
import kotlinx.coroutines.delay
import java.io.File
import kotlin.math.abs

/** A screen shown over the main one, full screen, with a title bar. */
@Composable
fun PageHost(model: AppModel, page: Page) {
  Box(Modifier.fillMaxSize().background(Palette.ink).clickable(enabled = false) {}) {
    when (page) {
      Page.Times -> TimesPage(model)
      is Page.Time -> model.crossings.firstOrNull { it.id == page.id }?.let { TimePage(model, it) } ?: LaunchedEffect(Unit) { model.back() }
      Page.Settings -> SettingsPage(model)
      Page.Simulator -> SimulatorPage(model)
      Page.SimButtons -> SimButtonsPage(model)
    }
  }
}

@Composable
private fun PageFrame(model: AppModel, title: String, actions: @Composable () -> Unit = {}, content: @Composable ColumnScope.() -> Unit) {
  Column(Modifier.fillMaxSize().safeDrawingPadding()) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
      IconButton(onClick = { model.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") }
      Text(title, fontSize = 20.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
      actions()
    }
    HorizontalDivider(color = Palette.line)
    content()
  }
}

// Times

/** Every time this phone has recorded today, newest first, with its pictures. */
@Composable
private fun TimesPage(model: AppModel) {
  var confirmClear by remember { mutableStateOf(false) }
  PageFrame(model, "Times", actions = {
    TextButton(onClick = { confirmClear = true }, enabled = model.crossings.isNotEmpty()) { Text("Clear list", color = if (model.crossings.isEmpty()) Palette.muted else Palette.bad) }
  }) {
    if (model.crossings.isEmpty()) {
      Text(
        if (model.mode == TimingMode.tap) "No times yet. Each tap shows up here." else "No times yet. Press Record, and each crossing shows up here.",
        color = Palette.muted, modifier = Modifier.padding(20.dp),
      )
    }
    LazyColumn(Modifier.fillMaxSize()) {
      items(model.crossings, key = { it.id }) { r ->
        Row(
          Modifier.fillMaxWidth().clickable { model.open(Page.Time(r.id)) }.padding(horizontal = 20.dp, vertical = 10.dp),
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
          Icon(kindIcon(r.kind), null, Modifier.size(24.dp), tint = if (r.kind == CrossingRecord.Kind.tap) Palette.tap else Palette.muted)
          Column(Modifier.weight(1f)) {
            Text(r.deviceTime, fontSize = 20.sp, fontWeight = FontWeight.SemiBold, fontFamily = FontFamily.Monospace)
            Text(subtitle(r), fontSize = 12.sp, color = if (r.synced) Palette.muted else Color(0xFFFF9F0A))
          }
          DeliveredIcon(model.isDelivered(r), 22.dp)
        }
        HorizontalDivider(color = Palette.line, modifier = Modifier.padding(start = 58.dp))
      }
    }
  }
  if (confirmClear) {
    AlertDialog(
      onDismissRequest = { confirmClear = false },
      title = { Text("Clear this phone's list and pictures?") },
      text = { Text("Times the ledger already has stay there. Times still waiting are still sent.") },
      confirmButton = { TextButton(onClick = { model.clearList(); confirmClear = false }) { Text("Clear list", color = Palette.bad) } },
      dismissButton = { TextButton(onClick = { confirmClear = false }) { Text("Cancel") } },
    )
  }
}

private fun kindIcon(k: CrossingRecord.Kind) = when (k) {
  CrossingRecord.Kind.head -> Icons.Filled.AccountCircle
  CrossingRecord.Kind.motion -> Icons.Filled.Waves
  CrossingRecord.Kind.tap -> Icons.Filled.TouchApp
  CrossingRecord.Kind.test -> Icons.Filled.Science
  CrossingRecord.Kind.simulated -> Icons.Filled.Apps
}

private fun subtitle(r: CrossingRecord): String {
  val what = when (r.kind) {
    CrossingRecord.Kind.head -> "Head"
    CrossingRecord.Kind.motion -> "Motion"
    CrossingRecord.Kind.tap -> "Tap (C1)"
    CrossingRecord.Kind.test -> "Test impulse"
    CrossingRecord.Kind.simulated -> "Simulated (${r.channel ?: "?"})"
  }
  return what + if (r.synced) "" else " · before the clock was synced"
}

@Composable
private fun TimePage(model: AppModel, r: CrossingRecord) {
  PageFrame(model, "Time") {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
      Text(r.deviceTime, fontSize = 34.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
      r.raw?.let { Text(it, fontSize = 13.sp, fontFamily = FontFamily.Monospace, color = Palette.muted) }
      if (r.frames.isEmpty()) {
        Text(
          if (r.kind in listOf(CrossingRecord.Kind.tap, CrossingRecord.Kind.test, CrossingRecord.Kind.simulated)) "No pictures: the camera didn't record this time."
          else "No pictures kept for this time.",
          color = Palette.muted,
        )
      }
      Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        for (f in r.frames) {
          Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            FrameImage(File(model.files.frames, f.file), r.lineX)
            Text("%+.0f ms %s".format(f.offsetMs, if (f.offsetMs < 0) "before" else "after"), fontSize = 12.sp, color = Palette.muted)
          }
        }
      }
      Text("Pictures stay on this phone and are deleted after a day.", fontSize = 13.sp, color = Palette.muted)
    }
  }
}

@Composable
private fun FrameImage(file: File, lineX: Double?) {
  val bmp = remember(file) { BitmapFactory.decodeFile(file.path) }
  if (bmp == null) {
    Text("Picture missing", color = Palette.muted)
    return
  }
  Box(Modifier.fillMaxWidth().aspectRatio(bmp.width.toFloat() / bmp.height)) {
    Image(bmp.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
    if (lineX != null) {
      Canvas(Modifier.fillMaxSize()) {
        val x = size.width * lineX.toFloat()
        drawLine(Palette.green, Offset(x, 0f), Offset(x, size.height), 2.dp.toPx())
      }
    }
  }
}

// Settings

@Composable
private fun Section(title: String?, footer: String? = null, content: @Composable ColumnScope.() -> Unit) {
  Column(Modifier.fillMaxWidth().padding(top = 18.dp)) {
    if (title != null) Text(title.uppercase(), fontSize = 12.sp, color = Palette.muted, modifier = Modifier.padding(start = 20.dp, bottom = 6.dp))
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp).background(Palette.panel, RoundedCornerShape(12.dp)).padding(vertical = 4.dp), content = content)
    if (footer != null) Text(footer, fontSize = 12.sp, color = Palette.muted, modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 6.dp))
  }
}

@Composable
private fun Item(label: String, value: String? = null, color: Color = Color.White, onClick: (() -> Unit)? = null, trailing: @Composable (() -> Unit)? = null) {
  Row(
    Modifier.fillMaxWidth().heightIn(min = 48.dp).then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).padding(horizontal = 16.dp, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(label, color = if (onClick != null && color == Color.White) Palette.green else color, modifier = Modifier.weight(1f))
    if (value != null) Text(value, color = Palette.muted, modifier = Modifier.padding(start = 12.dp), maxLines = 2, overflow = TextOverflow.Ellipsis)
    trailing?.invoke()
  }
}

@Composable
private fun Toggle(label: String, on: Boolean, change: (Boolean) -> Unit) {
  Item(label, trailing = { Switch(on, change) })
}

@Composable
private fun SettingsPage(model: AppModel) {
  val context = LocalContext.current
  var confirmForget by remember { mutableStateOf(false) }
  var testSent by remember { mutableStateOf(false) }
  val s = model.status
  PageFrame(model, "Settings") {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
      Section(null, "Goes back to the opening screen. Times already recorded are kept and still sent.") {
        Item("Mode", if (model.mode == TimingMode.tap) "Tap only" else "Camera + Tap")
        Item("Change mode…", onClick = { model.choose(null) })
      }
      Section("Ledger") {
        Item("Ledger", model.settings.ledgerUrl)
        Item("This phone", s.uploaderName ?: model.settings.name)
        Item("Ledger mode", when (s.ledgerMode) { "local" -> "Local (no sign-in)"; "network" -> "Network (sign-in)"; else -> "Not known yet" })
        Item("Waiting to send", "${s.queued}")
        s.lastError?.let { Item("Last problem", it) }
        Item("Send a test impulse", onClick = { model.sendTest(); testSent = true })
        if (testSent) {
          Text(
            "Sent on channel TEST. The console shows it in the Activity view and the ready check, never on a race sheet.",
            fontSize = 12.sp, color = Palette.muted, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
          )
        }
        Item("Use another ledger or pair again…", color = Palette.bad, onClick = { confirmForget = true })
      }
      Section("Clock", "The start and finish phones each sync with the ledger, so their times agree.") {
        if (s.clockSynced) {
          Item("Times are on", "the ledger's clock")
          s.clockUncertaintyMs?.let { Item("Within", "±%.0f ms".format(maxOf(1.0, it))) }
          s.phoneMinusLedgerMs?.let { Item("Phone's own clock", "%.0f ms %s".format(abs(it), if (it >= 0) "ahead" else "behind")) }
        } else {
          Text("Not synced yet. Times use the phone's own clock until it is, and are marked so.", modifier = Modifier.padding(16.dp))
        }
      }
      if (model.mode == TimingMode.tap) {
        Section("Tap", "The beep plays as media: the media volume sets how loud it is, and silent mode doesn't mute it.") {
          Toggle("Beep and buzz for each time", model.settings.feedback) { v -> model.update { it.copy(feedback = v) } }
        }
      } else {
        CameraSections(model)
      }
      Section("Trying it out", "Buttons that send real times on channels C0, C1… as if this phone had recorded them, to try out a race sheet.") {
        Item("Simulator", onClick = { model.open(Page.Simulator) })
      }
      Section(null) {
        Item("Version", app.apturo.uploader.AppModel.software)
        Item("How it works", onClick = { openUrl(context, HOW_IT_WORKS) })
        Item("Privacy", onClick = { openUrl(context, PRIVACY_LINK) })
      }
    }
  }
  if (confirmForget) {
    AlertDialog(
      onDismissRequest = { confirmForget = false },
      title = { Text("Use another ledger?") },
      text = { Text("This phone forgets its key for ${model.settings.ledgerUrl}. Times not yet sent wait here until you connect to it again.") },
      confirmButton = {
        TextButton(onClick = {
          confirmForget = false
          model.forgetLedger()
          model.back()
        }) { Text("Forget this ledger", color = Palette.bad) }
      },
      dismissButton = { TextButton(onClick = { confirmForget = false }) { Text("Cancel") } },
    )
  }
}

/** The camera's own settings, in Camera + Tap only. */
@Composable
private fun CameraSections(model: AppModel) {
  Section(
    "Detection",
    "The time is when the centre of a head reaches the line. The beep plays as media: the media volume sets how loud it is. " +
      "The camera films at ${model.cameraRate} frames a second now." +
      (model.stats.betweenLooksMs?.let { " This phone looks for heads every %.0f ms (150 or less is needed, 100 or less is good).".format(it) } ?: ""),
  ) {
    Item("Frame rate", trailing = {
      Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        for (r in model.supportedRates) {
          val on = model.settings.frameRate == r
          Text(
            "$r", fontWeight = FontWeight.SemiBold, color = if (on) Color.Black else Color.White,
            modifier = Modifier.background(if (on) Palette.green else Palette.line, RoundedCornerShape(50))
              .clickable { model.update { it.copy(frameRate = r) }; model.applyFrameRate() }
              .padding(horizontal = 12.dp, vertical = 6.dp)
              .semantics { contentDescription = "$r frames a second" },
          )
        }
      }
    })
    Item("Ignore after a time", trailing = {
      val v = model.settings.setup.refractory
      TextButton(onClick = { model.updateSetup { it.copy(refractory = maxOf(0.3, ((v - 0.1) * 10).toLong() / 10.0)) } }) { Text("−") }
      Text("%.1f s".format(v), fontFamily = FontFamily.Monospace)
      TextButton(onClick = { model.updateSetup { it.copy(refractory = minOf(10.0, ((v + 0.1) * 10 + 0.5).toLong() / 10.0)) } }) { Text("+") }
    })
    Toggle("Show the heads it sees", model.settings.showDetections) { v -> model.update { it.copy(showDetections = v) } }
    Toggle("Beep and buzz for each time", model.settings.feedback) { v -> model.update { it.copy(feedback = v) } }
  }
  Section("Pictures", "Pictures of each crossing stay on this phone, never go to the ledger, and are deleted after a day.") {
    Item("Delete all pictures", color = Palette.bad, onClick = { model.deleteAllPictures() })
  }
}

// Simulator

/**
 * Buttons that send real times on channels, as if this phone had recorded them: for trying out a
 * race sheet without anyone crossing a line. Reached from Settings.
 */
@Composable
private fun SimulatorPage(model: AppModel) {
  PageFrame(model, "Simulator", actions = { TextButton(onClick = { model.open(Page.SimButtons) }) { Text("Edit") } }) {
    LazyVerticalGrid(
      GridCells.Adaptive(140.dp), Modifier.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
      horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      item(span = { androidx.compose.foundation.lazy.grid.GridItemSpan(maxLineSpan) }) {
        Row(
          Modifier.background(Color(0xFFFF9F0A).copy(alpha = 0.12f), RoundedCornerShape(12.dp)).padding(12.dp),
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Icon(Icons.Filled.Warning, null, tint = Color(0xFFFF9F0A))
          Text(
            "These are real times. If one of this phone's channels is in a race that's live, a press lands on its race sheet like a crossing would. In the console they're marked “simulated”.",
            fontSize = 13.sp,
          )
        }
      }
      if (model.settings.simButtons.isEmpty()) {
        item(span = { androidx.compose.foundation.lazy.grid.GridItemSpan(maxLineSpan) }) { Text("No buttons. Add some with Edit.", color = Palette.muted) }
      }
      items(model.settings.simButtons, key = { it.id }) { b -> SimButtonTile(model, b) }
      item(span = { androidx.compose.foundation.lazy.grid.GridItemSpan(maxLineSpan) }) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          model.status.lastError?.let { Text(it, fontSize = 13.sp, color = Palette.bad) }
          Text(
            "Each press is timed on the ledger's clock and goes through the same queue as the camera's times. They're also in the list of times.",
            fontSize = 13.sp, color = Palette.muted,
          )
        }
      }
    }
  }
}

@Composable
private fun SimButtonTile(model: AppModel, b: SimButton) {
  var flash by remember { mutableStateOf(false) }
  LaunchedEffect(flash) {
    if (flash) {
      delay(350)
      flash = false
    }
  }
  val last = model.lastSimulated(b.channel)
  val shape = RoundedCornerShape(16.dp)
  Column(
    Modifier.fillMaxWidth().heightIn(min = 120.dp)
      .background(if (flash) Palette.green.copy(alpha = 0.35f) else Palette.panel, shape)
      .border(2.dp, if (flash) Palette.green else Palette.line, shape)
      .clickable {
        model.simulate(b.channel)
        flash = true
      }
      .semantics { contentDescription = "Send a time on ${b.channel}" + if (b.label.isEmpty()) "" else ", ${b.label}" }
      .padding(10.dp),
    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
  ) {
    Text(b.label.ifEmpty { b.channel }, fontSize = 28.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
    if (b.label.isNotEmpty()) Text(b.channel, fontSize = 12.sp, color = Palette.muted)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
      if (last != null) {
        Text(last.deviceTime, fontSize = 12.sp, color = Palette.muted, fontFamily = FontFamily.Monospace)
        DeliveredIcon(model.isDelivered(last), 14.dp)
      } else {
        Text(" ", fontSize = 12.sp)
      }
    }
  }
}

/** Change the buttons: channel and label each, add, remove, reorder. */
@Composable
private fun SimButtonsPage(model: AppModel) {
  val buttons = remember { mutableStateListOf<SimButton>().apply { addAll(model.settings.simButtons) } }
  var problem by remember { mutableStateOf<String?>(null) }
  fun save() {
    val cleaned = buttons.map { it.copy(channel = it.channel.trim(), label = it.label.trim().take(30)) }
    val bad = cleaned.firstOrNull { !SimButton.isChannel(it.channel) }
    if (bad != null) {
      problem = if (bad.channel.isEmpty()) "Each button needs a channel, such as C0." else "“${bad.channel}” can't be a channel: use letters and digits, such as C0."
      return
    }
    model.update { it.copy(simulator = cleaned) }
    model.back()
  }
  PageFrame(model, "Buttons", actions = { TextButton(onClick = { save() }) { Text("Save") } }) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
      Section("Channel and label", "A channel is what the ledger calls it: C0, C1… The camera line is C0 and Tap is C1. The label, such as Start, is only for this screen.") {
        buttons.forEachIndexed { i, b ->
          Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            OutlinedTextField(
              b.channel, { v -> buttons[i] = b.copy(channel = v.uppercase()); problem = null }, Modifier.width(88.dp), singleLine = true,
              placeholder = { Text("C0") }, textStyle = androidx.compose.ui.text.TextStyle(fontFamily = FontFamily.Monospace),
              keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false),
            )
            OutlinedTextField(b.label, { v -> buttons[i] = b.copy(label = v) }, Modifier.weight(1f), singleLine = true, placeholder = { Text("Label (optional)") })
            Column {
              IconButton(onClick = { if (i > 0) buttons.add(i - 1, buttons.removeAt(i)) }, Modifier.size(32.dp), enabled = i > 0) { Icon(Icons.Filled.ArrowUpward, "Move up", Modifier.size(18.dp)) }
              IconButton(onClick = { if (i < buttons.lastIndex) buttons.add(i + 1, buttons.removeAt(i)) }, Modifier.size(32.dp), enabled = i < buttons.lastIndex) { Icon(Icons.Filled.ArrowDownward, "Move down", Modifier.size(18.dp)) }
            }
            IconButton(onClick = { buttons.removeAt(i) }) { Icon(Icons.Filled.Close, "Remove", tint = Palette.bad) }
          }
        }
        Item("Add a button", onClick = { if (buttons.size < 16) buttons.add(SimButton(SimButton.nextChannel(buttons))) })
      }
      Section(null) {
        Item("Back to C0 to C3", onClick = {
          buttons.clear()
          buttons.addAll(SimButton.defaults)
        })
      }
      problem?.let { Text(it, color = Palette.bad, modifier = Modifier.padding(20.dp)) }
    }
  }
}
