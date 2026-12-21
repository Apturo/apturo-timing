import type { NextFunction, Request, Response } from 'express';

/**
 * The console only loads its own script and styles, talks only to this
 * server, and can't be framed. Inline style attributes are allowed (the page
 * builds HTML with them); inline scripts are not.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** Standard security headers on every response; HSTS only when the site is served over https. */
export function securityHeaders(opts: { https: boolean }) {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()');
    if (opts.https) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    // API answers (sessions, people, times) are never cached.
    if (req.path.startsWith('/v1/') || req.path === '/health') res.setHeader('Cache-Control', 'no-store');
    next();
  };
}
