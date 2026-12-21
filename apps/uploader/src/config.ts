import { z } from 'zod';

/**
 * TIMY is where to reach the Timy:
 *   tcp://host:port                      a serial-to-Ethernet adapter (or the simulator)
 *   serial:///dev/tty.usbserial?baud=9600   a USB-to-RS232 adapter or the Timy's own USB port
 *   serial:///COM3?baud=9600             the same on Windows
 */
const Schema = z.object({
  LEDGER_URL: z.url('LEDGER_URL must be a URL, e.g. http://192.168.1.10:3100'),
  /**
   * This uploader's key. Leave it out and the uploader gets one by itself: in
   * local mode straight away, in network mode by showing a pairing code for
   * someone to type into the console. The key is then kept in QUEUE_DIR/key.json.
   */
  LEDGER_KEY: z.string().regex(/^ldg_/, 'LEDGER_KEY must be an uploader key (ldg_...)').optional(),
  /** What to call this uploader when it registers itself. Defaults to this computer's name. */
  UPLOADER_NAME: z.string().trim().min(1).max(100).optional(),
  /** What's behind it, e.g. "ALGE Timy3", shown in the console. */
  UPLOADER_DEVICE: z.string().trim().max(200).optional(),
  TIMY: z.string().refine((s) => /^(tcp|serial):\/\//.test(s), 'TIMY must start with tcp:// or serial://'),
  QUEUE_DIR: z.string().default('./uploader-data'),
  /** Commands sent to the Timy after connecting, comma separated, e.g. "EMU1". None by default. */
  TIMY_INIT: z.string().default(''),
  /** Set the Timy's clock from this computer on connect. Off by default: never do this mid-race. */
  TIMY_SYNC_CLOCK: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  BATCH_MAX: z.coerce.number().int().min(1).max(500).default(200),
  STATUS_EVERY_SECONDS: z.coerce.number().int().min(0).default(30),
  /** How often to tell the ledger it's alive, with the Timy's connection and clock. 0 for never. */
  CHECKIN_EVERY_SECONDS: z.coerce.number().int().min(0).default(30),
  /** How often to ask whether the pairing code has been typed in. */
  PAIRING_POLL_SECONDS: z.coerce.number().min(0.1).default(3),
});

export type UploaderConfig = z.output<typeof Schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): UploaderConfig {
  const r = Schema.safeParse(env);
  if (!r.success) {
    const lines = r.error.issues.map((i) => `  ${i.path.join('.') || 'config'}: ${i.message}`);
    throw new Error(`Invalid uploader configuration:\n${lines.join('\n')}`);
  }
  return r.data;
}

export type TimyAddress =
  | { kind: 'tcp'; host: string; port: number }
  | { kind: 'serial'; path: string; baudRate: number };

export function parseTimyAddress(s: string): TimyAddress {
  const u = new URL(s);
  if (u.protocol === 'tcp:') {
    if (!u.hostname || !u.port) throw new Error(`TIMY needs a host and port: ${s}`);
    return { kind: 'tcp', host: u.hostname, port: Number(u.port) };
  }
  if (u.protocol === 'serial:') {
    let path = decodeURIComponent(u.pathname);
    // Windows ports: serial:///COM3 names COM3, not /COM3.
    if (/^\/(COM\d+|\\\\\.\\COM\d+)$/i.test(path)) path = path.slice(1);
    if (!path || path === '/') throw new Error(`TIMY needs a serial device path: ${s}`);
    return { kind: 'serial', path, baudRate: Number(u.searchParams.get('baud') ?? 9600) };
  }
  throw new Error(`Unsupported TIMY address: ${s}`);
}
