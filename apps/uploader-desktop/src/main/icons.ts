import { crc32, deflateSync } from 'node:zlib';
import type { Health } from '../shared/types.js';

/** Colours for the menu bar / tray icon. */
const COLOURS: Record<Health, [number, number, number]> = {
  green: [34, 160, 80],
  amber: [230, 150, 20],
  red: [215, 45, 45],
  grey: [140, 140, 140],
};

function png(width: number, height: number, rgba: Uint8Array): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // no filter
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * A stopwatch in the state's colour: a disc with a crown on top and a white
 * hand. Drawn at `size` pixels with 4×4 supersampling for smooth edges.
 */
export function statusIconPng(health: Health, size: number): Buffer {
  return stopwatchPng(COLOURS[health], size);
}

/** The app's own icon (installers, Dock, Start menu): the stopwatch in Apturo blue. */
export function appIconPng(size: number): Buffer {
  return stopwatchPng([20, 99, 216], size);
}

function stopwatchPng([r, g, b]: [number, number, number], size: number): Buffer {
  const out = new Uint8Array(size * size * 4);
  const S = 4;
  const cx = size / 2;
  const cy = size * 0.56;
  const R = size * 0.4;
  const inside = (x: number, y: number): 'disc' | 'hand' | null => {
    const dx = x - cx;
    const dy = y - cy;
    // The hand: from the centre straight up.
    const onHand = Math.abs(dx) < size * 0.06 && dy < size * 0.02 && dy > -R * 0.62;
    if (dx * dx + dy * dy <= R * R) return onHand ? 'hand' : 'disc';
    // The crown.
    if (Math.abs(dx) <= size * 0.09 && y >= cy - R - size * 0.13 && y <= cy - R + size * 0.02) return 'disc';
    return null;
  };
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let disc = 0;
      let hand = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const hit = inside(px + (sx + 0.5) / S, py + (sy + 0.5) / S);
          if (hit === 'disc') disc++;
          else if (hit === 'hand') hand++;
        }
      }
      const n = S * S;
      const a = (disc + hand) / n;
      if (!a) continue;
      const w = hand / (disc + hand);
      const i = (py * size + px) * 4;
      out[i] = Math.round(r + (255 - r) * w);
      out[i + 1] = Math.round(g + (255 - g) * w);
      out[i + 2] = Math.round(b + (255 - b) * w);
      out[i + 3] = Math.round(a * 255);
    }
  }
  return png(size, size, out);
}
