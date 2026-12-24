import type { NextFunction, Request, Response } from 'express';

/**
 * The run sheet only loads its own script and styles, talks only to this app, and can't be
 * framed. Inline style attributes are allowed (the page builds HTML with them); inline scripts
 * are not. Hosting that serves the page separately (Apturo's, from S3) sends the same policy.
 */
export const SLALOM_CSP = [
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

/** Standard security headers on every response; HSTS only when the app is served over https. */
export function securityHeaders(opts: { https: boolean }) {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('Content-Security-Policy', SLALOM_CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()');
    if (opts.https) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    // API answers (sessions, people, times) are never cached.
    if (req.path.startsWith('/v1/') || req.path.startsWith('/auth/') || req.path === '/health') res.setHeader('Cache-Control', 'no-store');
    // Entered lists and start lists name paddlers, many of them children: ask search engines not to index them.
    if (req.path.startsWith('/v1/')) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  };
}
