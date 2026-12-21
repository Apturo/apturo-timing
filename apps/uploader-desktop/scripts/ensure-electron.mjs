// Downloads Electron's binary if it isn't there yet. pnpm doesn't run
// Electron's own install step, so `start` and `test` run this first.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const pkg = path.dirname(require.resolve('electron/package.json'));
let ok = false;
try { ok = existsSync(require('electron')); } catch { /* not downloaded yet */ }
if (!ok) {
  console.log('Downloading Electron…');
  execFileSync(process.execPath, [path.join(pkg, 'install.js')], { stdio: 'inherit' });
}
