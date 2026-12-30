/*
 * Willamette Hydro chat Worker: the backend of the front-page assistant.
 *
 *   GET  /config   public settings for the chat panel (Turnstile site key, limits, disclaimer)
 *   POST /chat     { message, history, session, turnstileToken } -> { reply, refused, tools, sources, asOf, disclaimer, session, remaining }
 *   GET  /health   "ok"
 *
 * Order of checks for /chat: origin -> kill switch -> config -> passcode (optional) -> input -> session or Turnstile ->
 * rate limits + daily caps -> pre-filter -> moderation (optional) -> model with the shared tools -> sanitise -> count tokens.
 * Logs: one line of counts per request; never message text, IPs or tokens.
 */
import { config, DISCLAIMER, llmKey } from './config.js';
import { corsHeaders, originAllowed, json, fail, parseChat, issueSession, readSession, verifyTurnstile, ipKey, safeEqual } from './security.js';
import { chatRules, doLimiter, Limiter } from './limits.js';
import { chatTurn, moderate, UpstreamError } from './llm.js';
import { prefilter, REFUSAL } from './prompt.js';
import { toolContext } from './tools.js';
import { handleMcp } from './mcp.js';

export { Limiter };

function log(deps, o) { (deps.log || console.log)(JSON.stringify(Object.assign({ evt: 'chat' }, o))); }

export async function handle(request, env, deps) {
  const cfg = config(env), url = new URL(request.url), origin = request.headers.get('Origin');
  const now = deps.now();

  if (url.pathname === '/health') return new Response('ok', { headers: { 'Cache-Control': 'no-store' } });
  // Remote MCP (server-to-server: agents send no Origin, so it is handled before the browser origin check).
  if (url.pathname === '/mcp' || url.pathname.indexOf('/mcp/') === 0) return handleMcp(request, env, deps, cfg);
  // Browsers always send Origin on cross-origin fetches; anything else (curl, other sites) is refused.
  if (!originAllowed(origin, cfg)) return fail(403, 'origin_not_allowed', 'This endpoint serves the Willamette Hydro site only.');
  const cors = corsHeaders(origin);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  const turnstileOn = !!env.TURNSTILE_SECRET;
  if (url.pathname === '/config' && request.method === 'GET') {
    return json(200, {
      enabled: cfg.enabled && !!llmKey(env), turnstileSiteKey: turnstileOn ? cfg.TURNSTILE_SITE_KEY || null : null, passcodeRequired: !!env.CHAT_PASSCODE,
      limits: { maxInputChars: cfg.MAX_INPUT_CHARS, maxHistoryTurns: cfg.MAX_HISTORY_TURNS, perSession: cfg.LIMIT_SESSION_WINDOW + ' / 10 min', perDay: cfg.LIMIT_SESSION_DAY },
      disclaimer: DISCLAIMER
    }, cors);
  }
  if (url.pathname !== '/chat' || request.method !== 'POST') return fail(404, 'not_found', 'Unknown endpoint.', cors);

  if (!cfg.enabled) return fail(503, 'disabled', 'The assistant is switched off for now.', cors);
  if (!llmKey(env) || !env.SESSION_SECRET) return fail(503, 'disabled', 'The assistant is not configured yet.', cors);
  if (env.CHAT_PASSCODE) {
    const pc = request.headers.get('X-Chat-Passcode');
    if (!pc) return fail(401, 'passcode_required', 'A passcode is required.', cors);
    if (!(await safeEqual(pc, env.CHAT_PASSCODE, env.SESSION_SECRET))) return fail(401, 'passcode_wrong', 'Wrong passcode.', cors);
  }
  if (+(request.headers.get('Content-Length') || 0) > 32768) return fail(413, 'bad_request', 'Request too large.', cors);
  let body;
  try { body = JSON.parse((await request.text()).slice(0, 32768)); } catch (e) { return fail(400, 'bad_request', 'Body must be JSON.', cors); }
  const req = parseChat(body, cfg);
  if (!req.ok) return fail(400, req.code, req.message, cors);

  // Session: a valid signed token, else a fresh Turnstile pass issues one.
  const ip = request.headers.get('CF-Connecting-IP') || '';
  let sess = await readSession(req.session, env.SESSION_SECRET, now), token = req.session;
  if (!sess) {
    if (turnstileOn) {
      if (!req.turnstileToken) return fail(401, req.session ? 'session_expired' : 'turnstile_required', 'Please complete the check to start a chat.', cors);
      const v = await verifyTurnstile(deps.fetch, env.TURNSTILE_SECRET, req.turnstileToken, ip, cfg);
      if (!v.ok) return fail(401, 'turnstile_failed', 'The check did not pass; please try again.', cors);
    }
    const s = await issueSession(env.SESSION_SECRET, now, cfg.SESSION_TTL_MIN);
    sess = { sid: s.sid }; token = s.token;
  }

  // Rate limits and daily caps (one atomic check).
  const ipk = await ipKey(ip, env.SESSION_SECRET);
  const lim = await deps.limiter.hit(now, chatRules(cfg, ipk, sess.sid));
  if (!lim.ok) {
    log(deps, { ok: false, why: 'limit', key: lim.failed.split(':')[0] });
    if (/^g:/.test(lim.failed)) return fail(503, 'daily_cap', 'The assistant has reached today\'s limit; it will be back tomorrow.', cors, { retryAfter: lim.retryAfter });
    return fail(429, 'rate_limited', 'Too many questions; please wait a bit.', Object.assign({ 'Retry-After': String(lim.retryAfter) }, cors), { retryAfter: lim.retryAfter });
  }
  const remaining = { session: Math.min(lim.remaining['s10:' + sess.sid], lim.remaining['sd:' + sess.sid]), day: lim.remaining['sd:' + sess.sid] };
  const base = { disclaimer: DISCLAIMER, session: token, remaining: remaining };

  const blocked = prefilter(req.message);
  if (blocked) { log(deps, { ok: true, refused: true, reason: 'prefilter_' + blocked }); return json(200, Object.assign({ reply: REFUSAL, refused: true, tools: [], sources: [], asOf: null }, base), cors); }

  const t0 = deps.now();
  try {
    // moderation is an OpenAI-only endpoint: skipped on other providers
    if (cfg.MODERATION === 'on' && cfg.provider === 'openai' && await moderate(deps, cfg, llmKey(env), req.message)) {
      log(deps, { ok: true, refused: true, reason: 'moderation' });
      return json(200, Object.assign({ reply: REFUSAL, refused: true, tools: [], sources: [], asOf: null }, base), cors);
    }
    const out = await chatTurn(Object.assign({ userTag: 's-' + sess.sid.slice(0, 12) }, deps), cfg, llmKey(env), req.message, req.history, { basin: req.basin, page: req.page });
    if (out.tokens) await deps.limiter.add(now, 'g:tok', 86400, out.tokens);
    log(deps, { ok: true, refused: out.refused, reason: out.reason, finish: out.finish, retried: out.retried, forcedTool: out.forcedTool, toolErrors: out.toolErrors, tools: out.tools.length, calls: out.calls, tokens: out.tokens, ms: deps.now() - t0 });
    return json(200, Object.assign({ reply: out.reply, refused: out.refused, tools: out.tools, sources: out.sources, asOf: out.asOf }, base), cors);
  } catch (e) {
    log(deps, { ok: false, why: e instanceof UpstreamError ? e.message : 'error', ms: deps.now() - t0 });
    // A short, non-sensitive cause for the panel (e.g. "model HTTP 429 insufficient_quota"); never OpenAI's message text.
    const detail = e instanceof UpstreamError ? String(e.message).slice(0, 80) : 'worker error';
    return fail(502, 'upstream_error', 'The assistant could not answer just now; please try again.', cors, { detail: detail });
  }
}

export default {
  async fetch(request, env) {
    return handle(request, env, { fetch: (u, o) => fetch(u, o), now: () => Date.now(), limiter: doLimiter(env.LIMITER), toolContext: () => toolContext() });
  }
};
