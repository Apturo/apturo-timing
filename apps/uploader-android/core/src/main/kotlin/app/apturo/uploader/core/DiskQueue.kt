package app.apturo.uploader.core

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/**
 * A crash-safe first-in, first-out queue on disk, like the desktop uploader's. Every entry is
 * appended to `journal.jsonl` and synced to the disk before [append] returns, so a time is never
 * lost once queued. `cursor.json` records how many entries have been delivered.
 *
 * If the app dies between delivering a batch and saving the cursor, that batch is sent again next
 * time. That's safe: each impulse carries its own id and the ledger stores an id only once.
 *
 * Safe from any thread.
 */
class DiskQueue<T>(
  private val dir: File,
  private val serializer: KSerializer<T>,
  private val compactAfter: Int = 2000,
) {
  @Serializable
  private data class Cursor(val acked: Int)

  private val lock = Any()
  private val journalFile = File(dir, "journal.jsonl")
  private val cursorFile = File(dir, "cursor.json")
  private var journal: FileOutputStream
  private val pending = ArrayDeque<T>()
  private var acked = 0

  init {
    dir.mkdirs()
    var text = if (journalFile.exists()) journalFile.readText() else ""
    if (text.isNotEmpty() && !text.endsWith("\n")) {
      // A half-written last line from a crash: it was never acknowledged as queued.
      val i = text.lastIndexOf('\n')
      text = if (i >= 0) text.substring(0, i + 1) else ""
      writeAtomically(journalFile, text)
    }
    val entries = text.split('\n').filter { it.isNotEmpty() }
      .mapNotNull { runCatching { LedgerJson.decodeFromString(serializer, it) }.getOrNull() }
    val saved = runCatching { LedgerJson.decodeFromString(Cursor.serializer(), cursorFile.readText()).acked }.getOrDefault(0)
    acked = saved.coerceIn(0, entries.size)
    pending.addAll(entries.drop(acked))
    journal = FileOutputStream(journalFile, true)
  }

  val count: Int get() = synchronized(lock) { pending.size }
  val delivered: Int get() = synchronized(lock) { acked }

  fun append(entry: T) = synchronized(lock) {
    val line = LedgerJson.encodeToString(serializer, entry) + "\n"
    journal.write(line.toByteArray())
    journal.flush()
    journal.fd.sync()
    pending.addLast(entry)
  }

  /** The oldest entries, without removing them. */
  fun peek(max: Int): List<T> = synchronized(lock) { pending.take(max) }

  /** The oldest `n` entries were delivered. */
  fun ack(n: Int) = synchronized(lock) {
    val k = minOf(n, pending.size)
    if (k <= 0) return@synchronized
    repeat(k) { pending.removeFirst() }
    acked += k
    writeAtomically(cursorFile, LedgerJson.encodeToString(Cursor.serializer(), Cursor(acked)))
    if (acked >= compactAfter && pending.isEmpty()) compact()
  }

  /** Start a fresh journal once everything in it has been delivered. */
  private fun compact() {
    journal.close()
    writeAtomically(journalFile, "")
    writeAtomically(cursorFile, LedgerJson.encodeToString(Cursor.serializer(), Cursor(0)))
    journal = FileOutputStream(journalFile, true)
    acked = 0
  }

  private fun writeAtomically(f: File, text: String) {
    val tmp = File(f.parentFile, f.name + ".tmp")
    FileOutputStream(tmp).use {
      it.write(text.toByteArray())
      it.fd.sync()
    }
    Files.move(tmp.toPath(), f.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
  }
}
