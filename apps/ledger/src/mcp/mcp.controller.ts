import { All, Controller, Inject, Post, Req, Res } from '@nestjs/common';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AuthService, requestContext } from '@apturo-timing/auth';
import type { Request, Response } from 'express';
import { PersonalKeysService } from '../account/personal-keys.service.js';
import { bearer } from '../auth/keys.js';
import { Limits } from '../common/limits.js';
import { RateLimiter } from '../common/rate-limit.js';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { ConsoleService } from '../console/console.service.js';
import { EventPeopleService } from '../console/event-people.service.js';
import { SitesService } from '../console/sites.service.js';
import { UploadersService } from '../uploaders/uploaders.service.js';
import { buildMcpServer, type McpCaller } from './mcp.tools.js';

/** Calls per minute for one key (or one address in local mode). */
const CALLS_PER_MINUTE = 120;
/** Wrong keys per minute from one address before it gets 429s. */
const BAD_KEYS_PER_MINUTE = 20;

/** A JSON-RPC error with no id, for refusals before the MCP server sees the request. */
function refuse(res: Response, status: number, message: string, headers: Record<string, string> = {}): void {
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.status(status).json({ jsonrpc: '2.0', error: { code: -32001, message }, id: null });
}

/**
 * The MCP server for AI assistants and other MCP clients, at /mcp
 * (Streamable HTTP, stateless: every POST stands alone and gets a JSON
 * answer). Network mode: `Authorization: Bearer apt_…`, a person's key from
 * their Account page; every call acts as that person with their permissions.
 * Local mode: open to the local network like the console; `?name=` says
 * whose changes they are.
 */
@Controller('mcp')
export class McpController {
  constructor(
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
    private readonly keys: PersonalKeysService,
    private readonly limiter: RateLimiter,
    private readonly auth: AuthService,
    private readonly consoleService: ConsoleService,
    private readonly people: EventPeopleService,
    private readonly sites: SitesService,
    private readonly uploaders: UploadersService,
    private readonly limits: Limits,
  ) {}

  @Post()
  async post(@Req() req: Request, @Res() res: Response): Promise<void> {
    const caller = await this.caller(req, res);
    if (!caller) return;
    const server = buildMcpServer(caller, { console: this.consoleService, people: this.people, sites: this.sites, uploaders: this.uploaders, limits: this.limits });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }

  /** Stateless: no event stream to open (GET) and no session to end (DELETE). */
  @All()
  other(@Res() res: Response): void {
    refuse(res, 405, 'Use POST: this server is stateless.', { allow: 'POST' });
  }

  private async caller(req: Request, res: Response): Promise<McpCaller | null> {
    // A web page must not be able to drive this from someone's browser (DNS rebinding, cross-site posts).
    const origin = req.headers.origin;
    const own = this.config.LEDGER_MODE === 'network' ? this.auth.origin : `${req.protocol}://${req.headers.host}`;
    if (origin && origin !== own) { refuse(res, 403, 'Requests from web pages are not allowed.'); return null; }
    const rateOn = this.config.RATE_LIMITS === 'on';

    if (this.config.LEDGER_MODE === 'local') {
      if (rateOn && (await this.limiter.hit(`mcp|ip:${req.ip}`, CALLS_PER_MINUTE, 60_000))) { refuse(res, 429, 'Too many calls; wait a minute.'); return null; }
      const q = typeof req.query['name'] === 'string' ? req.query['name'].trim().slice(0, 40) : '';
      const name = q ? `${q} via MCP` : 'MCP client';
      const c = requestContext();
      if (c) c.actor = { id: null, name };
      return { who: { kind: 'everyone' }, user: null, actor: { name, id: null }, readOnly: false, origin: own, local: true };
    }

    const key = bearer(req.headers.authorization);
    const holder = key ? await this.keys.holder(key) : null;
    if (!holder) {
      if (key && rateOn && (await this.limiter.hit(`badsecret|ip:${req.ip}`, BAD_KEYS_PER_MINUTE, 60_000))) { refuse(res, 429, 'Too many wrong keys; wait a minute.'); return null; }
      refuse(res, 401, key ? 'Unknown or revoked key.' : 'A key is required: make one on your Account page and send it as Authorization: Bearer apt_…',
        { 'www-authenticate': `Bearer realm="${this.auth.origin}/mcp"${key ? ', error="invalid_token"' : ''}` });
      return null;
    }
    if (rateOn && (await this.limiter.hit(`mcp|key:${holder.keyId}`, CALLS_PER_MINUTE, 60_000))) { refuse(res, 429, 'Too many calls with this key; wait a minute.'); return null; }
    const name = `${holder.user.displayName} via ${holder.keyName}`;
    const c = requestContext();
    if (c) c.actor = { id: holder.user.id, name };
    return {
      who: { kind: 'user', user: holder.user }, user: holder.user, actor: { name, id: holder.user.id },
      readOnly: holder.readOnly, origin: this.auth.origin, local: false,
    };
  }
}
