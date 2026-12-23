import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { APTURO_URL, type AppSettings, DEFAULT_SIM_BUTTONS, isSimChannel, type SimButton, type UploaderSettings } from '../shared/types.js';

const DEFAULTS: AppSettings = { version: 1, uploaders: [], startAtLogin: true, keepAwake: true, apturoUrl: APTURO_URL };

/** settings.json in the app's data folder, written whole and atomically. */
export class SettingsStore {
  private chain: Promise<void> = Promise.resolve();

  private constructor(private readonly file: string, public current: AppSettings) {}

  static async open(dir: string): Promise<SettingsStore> {
    const file = path.join(dir, 'settings.json');
    let s: AppSettings = structuredClone(DEFAULTS);
    try {
      const raw = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<AppSettings>;
      s = { ...s, ...raw, uploaders: (raw.uploaders ?? []).map(normalise) };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Keep the unreadable file for a person to look at, and start afresh.
        await fs.rename(file, `${file}.unreadable-${Date.now()}`).catch(() => {});
      }
    }
    return new SettingsStore(file, s);
  }

  /** Change and save. Saves run one at a time, in order. */
  update(fn: (s: AppSettings) => void): Promise<void> {
    fn(this.current);
    const snapshot = JSON.stringify(this.current, null, 2);
    this.chain = this.chain.then(async () => {
      const tmp = `${this.file}.tmp`;
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(tmp, snapshot);
      await fs.rename(tmp, this.file);
    });
    return this.chain;
  }

  get(id: string): UploaderSettings | undefined {
    return this.current.uploaders.find((u) => u.id === id);
  }
}

function normalise(u: Partial<UploaderSettings>): UploaderSettings {
  return {
    id: u.id ?? randomUUID(),
    name: u.name ?? 'Timy',
    timy: u.timy ?? '',
    ledgerUrl: u.ledgerUrl ?? null,
    ledgerKind: u.ledgerKind ?? null,
    paused: u.paused ?? false,
    timyInit: u.timyInit ?? '',
    syncClock: u.syncClock ?? false,
    simButtons: simButtons(u.simButtons),
  };
}

/** Buttons as saved, or the defaults; anything that isn't a usable button is dropped. */
export function simButtons(v: unknown): SimButton[] {
  if (!Array.isArray(v)) return structuredClone(DEFAULT_SIM_BUTTONS);
  return v
    .filter((b): b is SimButton => !!b && typeof b === 'object' && typeof (b as SimButton).channel === 'string' && isSimChannel((b as SimButton).channel))
    .slice(0, 16)
    .map((b) => ({ channel: b.channel, label: typeof b.label === 'string' ? b.label.trim().slice(0, 30) : '' }));
}

export function newUploader(name: string): UploaderSettings {
  return normalise({ id: randomUUID(), name });
}
