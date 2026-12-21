// Copies the window's HTML and CSS next to the compiled renderer script.
import { cpSync } from 'node:fs';

for (const f of ['index.html', 'style.css']) cpSync(`src/renderer/${f}`, `dist/renderer/${f}`);
