import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../', import.meta.url));
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const pages = ['index.html', 'race-sheet.html', 'slalom.html', 'setup.html'].map((name) => ({ name, html: readFileSync(root + name, 'utf8') }));
const attrs = (html: string, re: RegExp) => [...html.matchAll(re)].map((m) => m[1]!);

describe.each(pages)('$name', ({ html }) => {
  it('has no broken links within the site or into the repository', () => {
    for (const href of attrs(html, /href="([^"]+)"/g)) {
      if (href.startsWith('#')) expect(html, href).toContain(`id="${href.slice(1)}"`);
      const page = /^\/([a-z-]+\.html)?(?:#(.+))?$/.exec(href);
      if (page) {
        const target = pages.find((p) => p.name === (page[1] ?? 'index.html'));
        expect(target, href).toBeTruthy();
        if (page[2]) expect(target!.html, href).toContain(`id="${page[2]}"`);
      }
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

it('gives every page the same menu and footer', () => {
  const part = (re: RegExp) => pages.map((p) => re.exec(p.html)?.[0].replace(/ (aria-current="page"|class="here")/g, ''));
  for (const re of [/<header[\s\S]*<\/header>/, /<footer[\s\S]*<\/footer>/]) {
    const [first, ...rest] = part(re);
    expect(first).toBeTruthy();
    for (const other of rest) expect(other).toBe(first);
  }
});

it('keeps canoe slalom off the front page, apart from its summary', () => {
  expect(pages[0]!.html).not.toContain('https://slalom.apturo.app');
});
