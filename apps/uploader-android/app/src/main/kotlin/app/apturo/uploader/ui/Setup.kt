package app.apturo.uploader.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CenterFocusWeak
import androidx.compose.material.icons.filled.TouchApp
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.apturo.uploader.AppModel
import app.apturo.uploader.AppSettings
import app.apturo.uploader.core.TimingMode
import app.apturo.uploader.core.normaliseLedgerAddress

/** First run: choose the ledger and name the phone. Pairing happens on the camera or Tap screen. */
@Composable
fun SetupScreen(model: AppModel) {
  val tapOnly = model.mode == TimingMode.tap
  var useApturo by rememberSaveable { mutableStateOf(model.settings.ledgerUrl == AppSettings.APTURO_LEDGER) }
  var address by rememberSaveable { mutableStateOf(if (model.settings.ledgerUrl == AppSettings.APTURO_LEDGER) "" else model.settings.ledgerUrl) }
  var name by rememberSaveable { mutableStateOf(model.settings.name) }
  var problem by rememberSaveable { mutableStateOf<String?>(null) }

  fun connect() {
    val ledger = if (useApturo) AppSettings.APTURO_LEDGER else normaliseLedgerAddress(address)
    if (ledger == null) {
      problem = "That doesn't look like a ledger address."
      return
    }
    val n = name.trim()
    model.update { it.copy(ledgerUrl = ledger, name = if (n.isEmpty()) (if (tapOnly) "Tap phone" else "Camera phone") else n.take(100), connected = true) }
    model.connect()
  }

  BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
    val wide = maxWidth > maxHeight
    val intro: @Composable () -> Unit = {
      Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        TextButton(onClick = { model.choose(null) }) {
          Icon(Icons.AutoMirrored.Filled.ArrowBack, null, Modifier.size(18.dp))
          Text(if (tapOnly) "  Tap only · change" else "  Camera + Tap · change")
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
          Icon(if (tapOnly) Icons.Filled.TouchApp else Icons.Filled.CenterFocusWeak, null, Modifier.size(34.dp), tint = Palette.green)
          Text("Apturo Uploader", fontSize = 30.sp, fontWeight = FontWeight.Bold)
        }
        if (tapOnly) {
          Text("Time a race with your phone as a push button: tap the big button the moment each competitor crosses the line.", color = Palette.muted)
          Text("Times go to an Apturo ledger, onto the race sheet and into Excel, like any other device's.", color = Palette.muted)
        } else {
          Text("Time a race with your phone. Stand it on the start or finish line, looking along the line, and it records a time when a competitor's head crosses.", color = Palette.muted)
          Text("Times go to an Apturo ledger, onto the race sheet and into Excel, like any other device's. Pictures never leave this phone.", color = Palette.muted)
        }
      }
    }
    val form: @Composable () -> Unit = {
      Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Text("Ledger", fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
          SegmentedButton(useApturo, { useApturo = true }, SegmentedButtonDefaults.itemShape(0, 2)) { Text("Apturo") }
          SegmentedButton(!useApturo, { useApturo = false }, SegmentedButtonDefaults.itemShape(1, 2)) { Text("Another ledger") }
        }
        if (useApturo) {
          Text("ledger.apturo.app: free, hosted by Apturo.", fontSize = 13.sp, color = Palette.muted)
        } else {
          OutlinedTextField(
            address, { address = it; problem = null }, Modifier.fillMaxWidth(),
            placeholder = { Text("Address, e.g. 192.168.1.20:3100") }, singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
          )
        }
        Text("This phone", fontSize = 17.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 6.dp))
        OutlinedTextField(
          name, { name = it }, Modifier.fillMaxWidth(), placeholder = { Text("e.g. Finish phone") }, singleLine = true,
          keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
        )
        Text("What the console calls it. People can rename it there.", fontSize = 13.sp, color = Palette.muted)
        problem?.let { Text(it, color = Palette.bad) }
        Button(onClick = { connect() }, Modifier.fillMaxWidth().padding(top = 6.dp)) {
          Text("Connect", fontSize = 18.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(vertical = 6.dp))
        }
      }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(if (wide) 32.dp else 22.dp), horizontalAlignment = Alignment.CenterHorizontally) {
      if (wide) {
        Row(horizontalArrangement = Arrangement.spacedBy(32.dp)) {
          Column(Modifier.weight(1f).widthIn(max = 360.dp)) { intro() }
          Column(Modifier.weight(1f).widthIn(max = 420.dp)) { form() }
        }
      } else {
        Column(Modifier.widthIn(max = 520.dp), verticalArrangement = Arrangement.spacedBy(24.dp)) {
          intro()
          form()
        }
      }
    }
  }
}
