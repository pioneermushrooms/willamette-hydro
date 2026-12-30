/*
 * Remote MCP endpoint (Streamable HTTP, stateless JSON responses) for agents such as Grok (xAI API remote MCP tools,
 * grok.com custom connectors) and other MCP clients. Same read-only tools as the stdio server and the chat
 * (mcp/tools.js). No model is called here, so there is no OpenAI cost; requests are rate-limited per IP and per day.
 *
 *   POST /mcp            JSON-RPC 2.0: initialize, notifications/*, ping, tools/list, tools/call (single or batch)
 *   POST /mcp/<token>    same, with the token in the path (for clients that only take a URL)
 *   GET / DELETE /mcp    405 (no server-initiated stream, no sessions)
 *
 * Auth: when the secret MCP_TOKEN is set, a request needs `Authorization: Bearer <MCP_TOKEN>` or the token as the path
 * segment; otherwise the endpoint is public (read-only, public data). Browsers: an Origin header must be on the
 * allow-list (DNS-rebinding guard from the MCP spec); server-to-server calls send none.
 */
import shared from '../../mcp/tools.js';
import { jsonSchema, toolContext } from './tools.js';
import { safeEqual, ipKey, corsHeaders } from './security.js';
import { hit } from './limits.js';

export const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER = { name: 'willamette-hydro', title: 'Willamette Hydro', version: '0.2.0' };
const INSTRUCTIONS = 'Willamette Hydro: live status, governing targets, drawdown / fill arithmetic, rain outlook, river gauges, travel times, the suggested schedule and the morning brief for USACE reservoirs in Oregon: the 13 Willamette Valley projects (HCR LOP DEX FAL GPR FOS DET BCL CGR BLU FRN COT DOR; default basin) and the Rogue (LOS, APP; pass basin "rogue"). Times are UTC ISO plus Pacific text. All values are provisional, not official; say so when relaying them.';

export function mcpRules(cfg, ipk) {
  return [
    { key: 'g:mcp', limit: cfg.MCP_DAILY_CALLS, windowSec: 86400 },
    { key: 'mip10:' + ipk, limit: cfg.MCP_IP_WINDOW, windowSec: 600 },
    { key: 'mipd:' + ipk, limit: cfg.MCP_IP_DAY, windowSec: 86400 }
  ];
}

function rpcResult(id, result) { return { jsonrpc: '2.0', id: id, result: result }; }
function rpcError(id, code, message, data) { const e = { code: code, message: message }; if (data) e.data = data; return { jsonrpc: '2.0', id: id == null ? null : id, error: e }; }

export function toolList() {
  return shared.TOOLS.map((t) => ({
    name: t.name, title: t.title, description: t.description, inputSchema: jsonSchema(t),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  }));
}

async function one(msg, ctx) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return { reply: rpcError(msg && msg.id, -32600, 'Invalid request') };
  if (!('id' in msg) || msg.id === undefined) return { reply: null };   // a notification: no response
  const id = msg.id, p = msg.params || {};
  switch (msg.method) {
    case 'initialize': {
      const v = PROTOCOLS.indexOf(p.protocolVersion) >= 0 ? p.protocolVersion : PROTOCOLS[0];
      return { reply: rpcResult(id, { protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: INSTRUCTIONS }) };
    }
    case 'ping': return { reply: rpcResult(id, {}) };
    case 'tools/list': return { reply: rpcResult(id, { tools: toolList() }) };
    case 'tools/call': {
      const name = p.name, args = p.arguments && typeof p.arguments === 'object' && !Array.isArray(p.arguments) ? p.arguments : {};
      if (!shared.TOOLS.some((t) => t.name === name)) return { reply: rpcError(id, -32602, 'Unknown tool: ' + String(name).slice(0, 60)) };
      if (!(await ctx.allowCall())) return { reply: rpcError(id, -32000, 'Rate limited: too many tool calls, try again later.'), limited: true, tool: name };
      try {
        const r = await shared.call(name, args, ctx.tools);
        return { reply: rpcResult(id, { content: [{ type: 'text', text: shared.asText(r) }], isError: false }), tool: name, ok: true };
      } catch (e) {
        // A tool that cannot answer reports it in the result (MCP: tool execution errors are results, not protocol errors).
        return { reply: rpcResult(id, { content: [{ type: 'text', text: 'Error: ' + String(e && e.message || e).slice(0, 500) }], isError: true }), tool: name, ok: false };
      }
    }
    default: return { reply: rpcError(id, -32601, 'Method not found: ' + msg.method.slice(0, 60)) };
  }
}

/*
 * -> Response. cfg from config(env); deps { now, limiter, toolContext, log }.
 */
export async function handleMcp(request, env, deps, cfg) {
  const url = new URL(request.url), origin = request.headers.get('Origin');
  const cors = origin && cfg.origins.indexOf(origin) >= 0 ? Object.assign(corsHeaders(origin), { 'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Protocol-Version, Mcp-Session-Id', 'Access-Control-Expose-Headers': 'Mcp-Session-Id' }) : {};
  const send = (status, body, extra) => new Response(body == null ? null : JSON.stringify(body), { status: status, headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }, cors, extra || {}) });
  const log = (o) => (deps.log || console.log)(JSON.stringify(Object.assign({ evt: 'mcp' }, o)));

  if (origin && cfg.origins.indexOf(origin) < 0) return send(403, rpcError(null, -32001, 'Origin not allowed'));
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (cfg.MCP_ENABLED === 'false') return send(503, rpcError(null, -32002, 'The MCP endpoint is switched off.'));
  if (request.method !== 'POST') return send(405, rpcError(null, -32000, 'Use POST (no server stream, no sessions).'), { Allow: 'POST, OPTIONS' });

  if (env.MCP_TOKEN) {
    const seg = url.pathname.replace(/^\/mcp\/?/, '');
    const auth = request.headers.get('Authorization') || '', bearer = /^Bearer\s+(.+)$/i.exec(auth);
    const given = bearer ? bearer[1].trim() : seg ? decodeURIComponent(seg) : '';
    if (!given || !(await safeEqual(given, env.MCP_TOKEN, env.SESSION_SECRET || 'mcp'))) {
      log({ ok: false, why: 'auth' });
      return send(401, rpcError(null, -32001, 'Unauthorized'), { 'WWW-Authenticate': 'Bearer realm="willamette-hydro-mcp"' });
    }
  } else if (url.pathname !== '/mcp' && url.pathname !== '/mcp/') return send(404, rpcError(null, -32601, 'Not found'));

  if (+(request.headers.get('Content-Length') || 0) > 65536) return send(413, rpcError(null, -32600, 'Request too large'));
  let body;
  try { body = JSON.parse((await request.text()).slice(0, 65536)); } catch (e) { return send(400, rpcError(null, -32700, 'Parse error')); }

  const ip = request.headers.get('CF-Connecting-IP') || '';
  const ipk = await ipKey(ip, env.SESSION_SECRET || 'mcp-ip');
  const now = deps.now();
  const ctx = {
    tools: deps.toolContext(),
    allowCall: async () => { const r = deps.limiter.hit ? await deps.limiter.hit(now, mcpRules(cfg, ipk)) : await hit(deps.limiter, now, mcpRules(cfg, ipk)); return r.ok; }
  };
  const batch = Array.isArray(body), msgs = batch ? body.slice(0, 20) : [body];
  if (batch && !msgs.length) return send(400, rpcError(null, -32600, 'Empty batch'));
  const out = [];
  let limited = false;
  for (const m of msgs) {
    const r = await one(m, ctx);
    if (r.limited) limited = true;
    if (r.tool || (m && m.method)) log({ ok: r.ok !== false && !r.limited, method: m && m.method ? String(m.method).slice(0, 40) : null, tool: r.tool || null, limited: !!r.limited });
    if (r.reply) out.push(r.reply);
  }
  if (!out.length) return new Response(null, { status: 202, headers: cors });   // notifications / responses only
  return send(limited && out.length === 1 ? 429 : 200, batch ? out : out[0]);
}
