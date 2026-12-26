import { All, Controller, Inject, Post, Req, Res } from '@nestjs/common';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { Public } from '../auth/access.js';
import { PeopleService } from '../auth/people.service.js';
import { setRequestActor } from '../common/actor.js';
import { RateLimiter } from '../common/rate-limit.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { RaceService } from '../race/race.service.js';
import { ChangeBus } from '../times/bus.js';
import { AssistantKeys, RESTS_AFTER_DAYS } from './keys.js';
import { buildMcpServer, type McpCaller } from './tools.js';

const MIN = 60_000, CALLS = 120, BAD_KEYS = 20;

/** A JSON-RPC error with no id, for refusals before the MCP server sees the request. */
function refuse(res: Response, status: number, message: string, headers: Record<string, string> = {}): null {
  res.set(headers).status(status).json({ jsonrpc: '2.0', error: { code: -32001, message }, id: null });
  return null;
}

/**
 * The MCP server for AI assistants, at /mcp (Streamable HTTP, stateless: every POST stands
 * alone). Network mode: `Authorization: Bearer aps_…`, a person's key; every call acts as them, on
 * the races they're on. Local mode: open to the local network like the app; `?name=` says whose
 * changes they are. It has its own checks, so the access guard lets it through.
 */
@Controller('mcp')
@Public()
export class McpController {
  constructor(
    @Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly keys: AssistantKeys, private readonly limiter: RateLimiter,
    private readonly race: RaceService, private readonly people: PeopleService, private readonly bus: ChangeBus,
  ) {}

  @Post()
  async post(@Req() req: Request, @Res() res: Response): Promise<void> {
    const caller = await this.caller(req, res);
    if (!caller) return;
    const server = buildMcpServer(caller, { race: this.race, people: this.people, bus: this.bus });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }

  /** Stateless: no event stream to open (GET) and no session to end (DELETE). */
  @All()
  other(@Res() res: Response): void { refuse(res, 405, 'Use POST: this server is stateless.', { allow: 'POST' }); }

  private async over(key: string, limit: number): Promise<boolean> {
    return this.config.RATE_LIMITS === 'on' && !!(await this.limiter.hit(key, limit, MIN));
  }

  private async caller(req: Request, res: Response): Promise<McpCaller | null> {
    // A web page must not be able to drive this from someone's browser.
    const own = this.config.SLALOM_MODE === 'network' ? new URL(this.config.SLALOM_PUBLIC_URL!).origin : `${req.protocol}://${req.headers.host}`;
    if (req.headers.origin && req.headers.origin !== own) return refuse(res, 403, 'Requests from web pages are not allowed.');

    if (this.config.SLALOM_MODE === 'local') {
      if (await this.over(`mcp|ip:${req.ip}`, CALLS)) return refuse(res, 429, 'Too many calls. Wait a minute.');
      const typed = typeof req.query['name'] === 'string' ? req.query['name'].trim().slice(0, 40) : '';
      const name = typed ? `${typed} via an assistant` : 'An assistant';
      setRequestActor({ id: typed || name, name });
      return { person: null, name, readOnly: false, origin: own };
    }

    const key = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const h = key ? await this.keys.holder(key) : null;
    if (!h) {
      if (key && await this.over(`mcpbad|ip:${req.ip}`, BAD_KEYS)) return refuse(res, 429, 'Too many wrong keys. Wait a minute.');
      return refuse(res, 401, key ? 'This key is unknown or has been removed.' : `A key is needed: make one at ${own}/#/assistants and send it as Authorization: Bearer aps_…`,
        { 'www-authenticate': `Bearer realm="${own}/mcp"${key ? ', error="invalid_token"' : ''}` });
    }
    if (h.rested) return refuse(res, 401, `Its owner hasn't signed in for ${RESTS_AFTER_DAYS} days, so this key is resting. Sign in at ${own} and it works again.`, { 'www-authenticate': `Bearer realm="${own}/mcp", error="invalid_token"` });
    if (await this.over(`mcp|key:${h.keyId}`, CALLS)) return refuse(res, 429, 'Too many calls with this key. Wait a minute.');
    const name = `${h.person.name} via ${h.keyName}`;
    setRequestActor({ id: h.person.id, name });
    return { person: h.person, name, readOnly: h.readOnly, origin: own };
  }
}
