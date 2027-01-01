import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const pages = ['timing.html', 'setup.html'].map((name) => ({ name, html: readFileSync(root + name, 'utf8') }));
const attrs = (html: string, re: RegExp) => [...html.matchAll(re)].map((m) => m[1]!);

describe.each(pages)('$name', ({ html }) => {
  it('has no broken links within the site or into the repository', () => {
    for (const href of attrs(html, /href="([^"]+)"/g)) {
      if (href.startsWith('#')) expect(html, href).toContain(`id="${href.slice(1)}"`);
      else if (/^\/[a-z]+\.html$/.test(href)) expect(existsSync(root + href.slice(1)), href).toBe(true);
      const inRepo = /^https:\/\/github\.com\/Apturo\/apturo-timing\/(?:blob|tree)\/main\/([^#]+)/.exec(href);
      if (inRepo) expect(existsSync(repo + inRepo[1]), href).toBe(true);
    }
  });

  it('has its pictures, each described', () => {
    for (const src of attrs(html, /(?:src|srcset)="(\.\/[^"]+)"/g)) expect(existsSync(root + src), src).toBe(true);
    for (const img of html.match(/<img [^>]*>/g) ?? []) expect(img).toMatch(/ alt="[^"]{10,}"/);
  });

  it('has nothing inline that the Content Security Policy would block', () => {
    expect(html).not.toMatch(/<style|<script(?![^>]*\ssrc=)|\son[a-z]+="/);
  });
});

it('gives both pages the same footer', () => {
  const [a, b] = pages.map((p) => /<footer[\s\S]*<\/footer>/.exec(p.html)?.[0]);
  expect(a).toBeTruthy();
  expect(a).toBe(b);
});
