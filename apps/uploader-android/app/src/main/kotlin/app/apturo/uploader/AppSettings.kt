package app.apturo.uploader

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.apturo.uploader.core.DetectionMode
import app.apturo.uploader.core.KeyStore
import app.apturo.uploader.core.LedgerJson
import app.apturo.uploader.core.LineSetup
import app.apturo.uploader.core.SimButton
import app.apturo.uploader.core.TimingMode
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import java.io.File
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Everything the phone remembers between launches (apart from the key and the queue). */
@Serializable
data class AppSettings(
  val ledgerUrl: String = APTURO_LEDGER,
  /** What the ledger calls this phone when it pairs. People can rename it in the console. */
  val name: String = "Finish phone",
  /** Set-up is done: open straight onto the camera or the Tap button. */
  val connected: Boolean = false,
  val setup: LineSetup = LineSetup(),
  /** Frames a second asked for: 30, 60, 120 or 240 (the camera may do less). */
  val frameRate: Int = 60,
  /** Draw the heads the phone sees, to help line it up. */
  val showDetections: Boolean = true,
  /** A beep and a buzz for every time. */
  val feedback: Boolean = true,
  /** The mode chosen last time, marked on the opening screen. */
  val lastMode: TimingMode? = null,
  /** The camera check failed last time, said on the opening screen; null until it has run. */
  val cameraTooSlow: Boolean? = null,
  /** The simulator's buttons; null until changed. */
  val simulator: List<SimButton>? = null,
) {
  val simButtons: List<SimButton> get() = simulator ?: SimButton.defaults

  companion object {
    const val APTURO_LEDGER = "https://ledger.apturo.app"
    private const val KEY = "settings.v1"

    fun load(context: Context): AppSettings {
      val text = prefs(context).getString(KEY, null) ?: return AppSettings()
      val s = runCatching { LedgerJson.decodeFromString(serializer(), text) }.getOrNull() ?: return AppSettings()
      // Heads only: times from "anything moving" just filled the list.
      return s.copy(setup = s.setup.copy(mode = DetectionMode.HEAD))
    }

    fun prefs(context: Context) = context.getSharedPreferences("app", Context.MODE_PRIVATE)
  }

  fun save(context: Context) {
    prefs(context).edit().putString(KEY, LedgerJson.encodeToString(serializer(), this)).apply()
  }
}

/**
 * The ledger key, one per ledger address, encrypted with a key that never leaves the phone's
 * Android Keystore. Never backed up (see the manifest).
 */
class KeystoreKeyStore(context: Context, private val ledger: String) : KeyStore {
  private val prefs = context.getSharedPreferences("ledger-keys", Context.MODE_PRIVATE)

  private fun secret(): SecretKey {
    val ks = java.security.KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    gen.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .build(),
    )
    return gen.generateKey()
  }

  override fun load(): String? = runCatching {
    val stored = Base64.decode(prefs.getString(ledger, null) ?: return null, Base64.NO_WRAP)
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.DECRYPT_MODE, secret(), GCMParameterSpec(128, stored, 0, 12))
    String(c.doFinal(stored, 12, stored.size - 12))
  }.getOrNull()

  override fun save(key: String) {
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.ENCRYPT_MODE, secret())
    val stored = c.iv + c.doFinal(key.toByteArray())
    prefs.edit().putString(ledger, Base64.encodeToString(stored, Base64.NO_WRAP)).commit()
  }

  override fun clear() {
    prefs.edit().remove(ledger).commit()
  }

  private companion object {
    const val ALIAS = "app.apturo.uploader.ledger-key"
  }
}

/** One time recorded on this phone, for the list. */
@Serializable
data class CrossingRecord(
  val id: String,
  val kind: Kind,
  val deviceTime: String,
  /** Milliseconds since 1970. */
  val recordedAt: Long,
  val raw: String? = null,
  val synced: Boolean,
  /** The channel, for simulated times (the others' channels follow from their kind). */
  val channel: String? = null,
  /** Pictures from either side of the crossing, kept on the phone only. */
  val frames: List<Frame> = emptyList(),
  /** Where the line was, to draw it on the pictures. */
  val lineX: Double? = null,
  /** The ledger has it. */
  val delivered: Boolean? = null,
) {
  @Serializable
  enum class Kind { head, motion, tap, test, simulated }

  @Serializable
  data class Frame(
    val file: String,
    /** Milliseconds from the crossing (negative = before). */
    val offsetMs: Double,
  )

  /** What made this time, in a few words. */
  val headline: String
    get() = when (kind) {
      Kind.head -> "Head crossed"
      Kind.motion -> "Something crossed"
      Kind.tap -> "Tapped"
      Kind.test -> "Test impulse"
      Kind.simulated -> "Simulated ${channel ?: ""}"
    }
}

/** The phone's own files: the list of times and the pictures, kept for a day. */
class LocalFiles(context: Context) {
  private val root = context.filesDir

  val frames: File get() = File(root, "frames").also { it.mkdirs() }

  /** One queue per ledger, so changing ledgers never sends times to the wrong one. */
  fun queue(ledger: String): File {
    val safe = ledger.replace("://", "_").map { if (it.isLetterOrDigit() || it == '.' || it == '_') it else '-' }.joinToString("")
    return File(root, "queues/$safe")
  }

  private val crossingsFile get() = File(root, "crossings.json")
  private val listSerializer = ListSerializer(CrossingRecord.serializer())

  fun loadCrossings(): List<CrossingRecord> =
    runCatching { LedgerJson.decodeFromString(listSerializer, crossingsFile.readText()) }.getOrDefault(emptyList())

  fun saveCrossings(list: List<CrossingRecord>) {
    runCatching {
      val tmp = File(root, "crossings.json.tmp")
      tmp.writeText(LedgerJson.encodeToString(listSerializer, list))
      tmp.renameTo(crossingsFile)
    }
  }

  /** Times and pictures older than a day go. */
  fun pruned(list: List<CrossingRecord>, now: Long = System.currentTimeMillis()): List<CrossingRecord> {
    val keep = list.filter { now - it.recordedAt < 24 * 3600 * 1000L }
    val files = keep.flatMap { r -> r.frames.map { it.file } }.toSet()
    frames.listFiles()?.forEach { if (it.name !in files) it.delete() }
    return keep
  }

  fun deleteAllFrames(list: List<CrossingRecord>): List<CrossingRecord> {
    frames.listFiles()?.forEach { it.delete() }
    return list.map { it.copy(frames = emptyList()) }
  }
}

/** e.g. "Google Pixel 9". */
fun deviceModel(): String {
  val maker = Build.MANUFACTURER.replaceFirstChar { it.uppercase() }
  return if (Build.MODEL.startsWith(maker, ignoreCase = true)) Build.MODEL else "$maker ${Build.MODEL}"
}
