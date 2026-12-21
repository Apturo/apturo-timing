import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMailer, LogMailer, MemoryMailer, simpleEmail, withPromotion } from './index.js';

const msg = simpleEmail({
  to: 'sam@example.org',
  subject: 'Join <Club>',
  heading: 'You are invited',
  paragraphs: ['Pat & Lee invited you.'],
  button: { label: 'Accept', url: 'https://t.example.org/#/invite/abc?x=1&y=2' },
  footer: 'Expires soon.',
});

describe('simpleEmail', () => {
  it('escapes the HTML and keeps the text part readable', () => {
    expect(msg.html).toContain('Pat &amp; Lee invited you.');
    expect(msg.html).toContain('<title>Join &lt;Club&gt;</title>');
    expect(msg.html).toContain('href="https://t.example.org/#/invite/abc?x=1&amp;y=2"');
    expect(msg.text).toContain('Pat & Lee invited you.');
    expect(msg.text).toContain('Accept: https://t.example.org/#/invite/abc?x=1&y=2');
  });
});

describe('mailers', () => {
  it('log mailer saves .html and .txt and logs the text', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mail-'));
    const lines: string[] = [];
    try {
      await new LogMailer(dir, (l) => lines.push(l)).send(msg);
      const files = (await readdir(dir)).sort();
      expect(files.map((f) => f.split('.').pop())).toEqual(['html', 'txt']);
      expect(await readFile(join(dir, files[1]!), 'utf8')).toBe(msg.text);
      expect(lines[0]).toContain('Email (not sent) to sam@example.org: Join <Club>');
      expect(lines[0]).toContain('#/invite/abc');
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it('memory mailer records and can fail', async () => {
    const m = new MemoryMailer();
    await m.send(msg);
    expect(m.last('SAM@example.org')?.subject).toBe('Join <Club>');
    m.failWith = new Error('down');
    await expect(m.send(msg)).rejects.toThrow('down');
  });

  it('createMailer checks its settings', () => {
    expect(() => createMailer({ transport: 'ses', from: 'a@b.c' })).toThrow(/region/);
    expect(() => createMailer({ transport: 'smtp', from: 'a@b.c' })).toThrow(/SMTP_URL/);
    expect(createMailer({ transport: 'ses', from: 'Club <a@b.c>', ses: { region: 'us-west-2' } }).description).toBe('Amazon SES (us-west-2) from Club <a@b.c>');
    expect(createMailer({ transport: 'smtp', from: 'a@b.c', smtpUrl: 'smtps://u:p@smtp.example.org:465' }).description).toBe('SMTP via smtp.example.org from a@b.c');
  });
});

describe('promotion', () => {
  const p = { line: 'Free timing from Apturo, the coaching marketplace for every sport', url: 'https://apturo.app/?utm_source=apturo-timing&utm_medium=email' };

  it('adds one quiet line at the very foot, in both versions', () => {
    const m = withPromotion(msg, p);
    expect(m.html).toMatch(/<a href="https:\/\/apturo\.app\/\?utm_source=apturo-timing&amp;utm_medium=email"[^>]*>Free timing from Apturo, the coaching marketplace for every sport<\/a><\/p>\n<\/body>/);
    expect(m.text.endsWith(`\n\n--\n${p.line}: ${p.url}\n`)).toBe(true);
    expect(m.text.startsWith(msg.text.trimEnd())).toBe(true);
    expect([m.to, m.subject]).toEqual([msg.to, msg.subject]);
  });

  it('is added to everything a mailer sends when configured, and not otherwise', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mail-'));
    try {
      await createMailer({ transport: 'log', from: 'x', logDir: dir, promotion: p }).send(msg);
      await createMailer({ transport: 'log', from: 'x', logDir: join(dir, 'plain') }).send(msg);
      const texts = async (d: string) => Promise.all((await readdir(d)).filter((f) => f.endsWith('.txt')).map((f) => readFile(join(d, f), 'utf8')));
      expect((await texts(dir)).join()).toContain(p.url);
      expect((await texts(join(dir, 'plain'))).join()).not.toContain('apturo.app');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
