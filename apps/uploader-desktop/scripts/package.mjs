// Builds installers: an unsigned .dmg for macOS and an NSIS installer for
// Windows. Bundles the code with esbuild first, so the workspace packages
// and node_modules don't need copying, and puts serialport's prebuilt
// native binaries beside the bundles.
//
//   node scripts/package.mjs            this computer's platform
//   node scripts/package.mjs --mac --win
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.join(root, 'app');
rmSync(path.join(root, 'release'), { recursive: true, force: true });
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const electronVersion = JSON.parse(readFileSync(require.resolve('electron/package.json'), 'utf8')).version;

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// CommonJS bundles: import.meta.url becomes this file's own URL.
const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: true,
  external: ['electron'],
  define: { 'import.meta.url': '__importMetaUrl' },
  banner: { js: 'const __importMetaUrl = require("node:url").pathToFileURL(__filename).href;' },
  logLevel: 'warning',
};
await build({ ...common, entryPoints: [path.join(root, 'src/main/main.ts')], outfile: path.join(out, 'main/main.js') });
await build({ ...common, entryPoints: [path.join(root, 'src/engine/engine.ts')], outfile: path.join(out, 'engine/engine.js') });
cpSync(path.join(root, 'dist/preload'), path.join(out, 'preload'), { recursive: true });
// The window's script is bundled too: it imports shared code (../shared), which a plain
// copy of dist/renderer would leave behind, and the window would stay blank.
cpSync(path.join(root, 'dist/renderer'), path.join(out, 'renderer'), {
  recursive: true, filter: (f) => !/\.js(\.map)?$/.test(f),
});
await build({
  entryPoints: [path.join(root, 'src/renderer/app.ts')], outfile: path.join(out, 'renderer/app.js'),
  bundle: true, platform: 'browser', format: 'esm', target: 'chrome130', sourcemap: true, logLevel: 'warning',
});
// Nothing in the window may load files outside it.
const windowJs = readFileSync(path.join(out, 'renderer/app.js'), 'utf8');
if (/\bfrom\s*["']\.\.?\//.test(windowJs) || /\bimport\(\s*["']\.\.?\//.test(windowJs)) {
  throw new Error("The window's bundle still imports a relative file");
}

// The bundled serialport looks for its native binary in <app>/prebuilds.
const bindings = path.dirname(require.resolve('@serialport/bindings-cpp/package.json', { paths: [require.resolve('serialport')] }));
for (const p of ['darwin-x64+arm64', 'win32-x64']) {
  cpSync(path.join(bindings, 'prebuilds', p), path.join(out, 'prebuilds', p), { recursive: true });
}

writeFileSync(path.join(out, 'package.json'), JSON.stringify({
  name: 'apturo-uploader',
  productName: pkg.productName,
  version: pkg.version,
  description: 'Sends every impulse from an ALGE Timy to an Apturo ledger.',
  license: 'MIT',
  author: 'Apturo',
  main: 'main/main.js',
}, null, 2));

const resources = path.join(root, 'pack');
mkdirSync(resources, { recursive: true });
const { appIconPng } = await import(path.join(root, 'dist/main/icons.js'));
writeFileSync(path.join(resources, 'icon.png'), appIconPng(1024));

const targets = process.argv.slice(2).filter((a) => ['--mac', '--win'].includes(a));
execFileSync(path.join(root, 'node_modules/.bin/electron-builder'), [
  ...(targets.length ? targets : [process.platform === 'win32' ? '--win' : '--mac']),
  '--projectDir', out,
  '--config', path.join(root, 'electron-builder.yml'),
  `-c.electronVersion=${electronVersion}`,
], { stdio: 'inherit', cwd: root, env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });
