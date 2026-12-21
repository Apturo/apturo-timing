/**
 * Sending email. Three transports:
 *   log   development: written to the log and saved as .html and .txt files
 *   ses   Amazon SES through the AWS SDK (the hosted Apturo service)
 *   smtp  any SMTP server, through Nodemailer (clubs hosting their own copy)
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SendEmailCommand, SESClient } from '@aws-sdk/client-ses';
import { createTransport } from 'nodemailer';

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  /** Plain-text part, for mail apps that show only text (and spam filters trust it a little more). */
  text: string;
}

export interface Mailer {
  /** Resolves once the provider has accepted the message; throws if it didn't. */
  send(m: MailMessage): Promise<void>;
  /** For the startup message, e.g. "Amazon SES (us-west-2)". */
  readonly description: string;
}

export const MAIL_TRANSPORTS = ['log', 'ses', 'smtp'] as const;
export type MailTransport = (typeof MAIL_TRANSPORTS)[number];

export interface MailConfig {
  transport: MailTransport;
  /** e.g. "Wellington Canoe Club <timing@example.org>". */
  from: string;
  /** log: the folder emails are saved in. */
  logDir?: string;
  /** ses: region, and keys if not using the normal AWS credential chain (e.g. a server role). */
  ses?: { region: string; accessKeyId?: string; secretAccessKey?: string };
  /** smtp: e.g. smtps://user:pass@smtp.example.org:465 */
  smtpUrl?: string;
  /** One quiet line at the foot of every email, linking to whoever hosts the site. */
  promotion?: { line: string; url: string };
}

export function createMailer(c: MailConfig): Mailer {
  const m = baseMailer(c);
  if (!c.promotion) return m;
  const p = c.promotion;
  return { description: m.description, send: (msg) => m.send(withPromotion(msg, p)) };
}

/** Add the host's line at the very foot of an email (after its own footer). */
export function withPromotion(m: MailMessage, p: { line: string; url: string }): MailMessage {
  const line = `<p style="margin:14px auto 0;max-width:520px;font-size:12px;color:#7a8394;text-align:center"><a href="${escapeHtml(p.url)}" style="color:#7a8394">${escapeHtml(p.line)}</a></p>`;
  const html = m.html.includes('</body>') ? m.html.replace('</body>', `${line}\n</body>`) : m.html + line;
  return { ...m, html, text: `${m.text.replace(/\n*$/, '')}\n\n--\n${p.line}: ${p.url}\n` };
}

function baseMailer(c: MailConfig): Mailer {
  switch (c.transport) {
    case 'log': return new LogMailer(c.logDir ?? 'mail-outbox');
    case 'ses':
      if (!c.ses?.region) throw new Error('Amazon SES needs a region');
      return new SesMailer(c.from, c.ses);
    case 'smtp':
      if (!c.smtpUrl) throw new Error('SMTP needs SMTP_URL');
      return new SmtpMailer(c.from, c.smtpUrl);
  }
}

/** Development: nothing is sent. Each email is logged and saved as files you can open. */
export class LogMailer implements Mailer {
  constructor(readonly dir: string, private readonly log: (line: string) => void = (l) => console.log(l)) {}

  get description() { return `not sent; written to the log and saved in ${this.dir}`; }

  async send(m: MailMessage): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const base = join(this.dir, `${stamp}-${m.to.replace(/[^A-Za-z0-9@._-]/g, '_')}`);
    await writeFile(`${base}.html`, m.html);
    await writeFile(`${base}.txt`, m.text);
    this.log(`Email (not sent) to ${m.to}: ${m.subject}\n${m.text.replace(/^/gm, '  | ')}\n  Saved as ${base}.html`);
  }
}

export class SesMailer implements Mailer {
  private readonly client: SESClient;

  constructor(private readonly from: string, private readonly opts: { region: string; accessKeyId?: string; secretAccessKey?: string }) {
    this.client = new SESClient({
      region: opts.region,
      ...(opts.accessKeyId && opts.secretAccessKey
        ? { credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey } }
        : {}),
    });
  }

  get description() { return `Amazon SES (${this.opts.region}) from ${this.from}`; }

  async send(m: MailMessage): Promise<void> {
    await this.client.send(new SendEmailCommand({
      Source: this.from,
      Destination: { ToAddresses: [m.to] },
      Message: {
        Subject: { Charset: 'UTF-8', Data: m.subject },
        Body: { Html: { Charset: 'UTF-8', Data: m.html }, Text: { Charset: 'UTF-8', Data: m.text } },
      },
    }));
  }
}

export class SmtpMailer implements Mailer {
  private readonly transport;
  private readonly host: string;

  constructor(private readonly from: string, url: string) {
    this.transport = createTransport(url);
    this.host = new URL(url).hostname;
  }

  get description() { return `SMTP via ${this.host} from ${this.from}`; }

  async send(m: MailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, to: m.to, subject: m.subject, html: m.html, text: m.text });
  }
}

/** For tests: keeps what was sent. Set `failWith` to make sends fail. */
export class MemoryMailer implements Mailer {
  readonly description = 'memory (tests)';
  readonly sent: MailMessage[] = [];
  failWith: Error | null = null;

  async send(m: MailMessage): Promise<void> {
    if (this.failWith) throw this.failWith;
    this.sent.push(m);
  }

  /** The last email sent to this address. */
  last(to: string): MailMessage | undefined {
    return this.sent.findLast((m) => m.to.toLowerCase() === to.toLowerCase());
  }
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c]!);

/**
 * A plain, readable email with one button: a heading, paragraphs and a link.
 * Paragraphs are plain text (escaped here).
 */
export function simpleEmail(p: { to: string; subject: string; heading: string; paragraphs: string[]; button: { label: string; url: string }; footer: string }): MailMessage {
  const paras = p.paragraphs.map((x) => `<p style="margin:0 0 14px">${escapeHtml(x)}</p>`).join('\n');
  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(p.subject)}</title></head>
<body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1d2330;font-size:15px;line-height:1.5">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:8px;padding:28px">
<h1 style="font-size:20px;margin:0 0 16px">${escapeHtml(p.heading)}</h1>
${paras}
<p style="margin:22px 0"><a href="${escapeHtml(p.button.url)}" style="display:inline-block;background:#1f5fbf;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600">${escapeHtml(p.button.label)}</a></p>
<p style="margin:0 0 14px;font-size:13px;color:#5b6475">If the button doesn't work, copy this address into your browser:<br><span style="word-break:break-all">${escapeHtml(p.button.url)}</span></p>
<p style="margin:18px 0 0;font-size:13px;color:#5b6475">${escapeHtml(p.footer)}</p>
</div></body></html>`;
  const text = [p.heading, '', ...p.paragraphs.flatMap((x) => [x, '']), `${p.button.label}: ${p.button.url}`, '', p.footer, ''].join('\n');
  return { to: p.to, subject: p.subject, html, text };
}
