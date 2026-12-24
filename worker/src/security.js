/*
 * Request hygiene for the chat Worker: origin allow-list and CORS, input validation, session tokens (HMAC-signed,
 * issued after a Turnstile check), Turnstile verification, the optional passcode gate, IP hashing and reply
 * sanitising. Pure functions + Web Crypto, so they run in Workers and in Node 18+ tests.
 */

const enc = new TextEncoder();

export function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Chat-Passcode',
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin'
  };
}
export function originAllowed(origin, cfg) { return !!origin && cfg.origins.indexOf(origin) >= 0; }

export function json(status, body, extra) {
  return new Response(JSON.stringify(body), {
    status: status,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }, extra || {})
  });
}
export function fail(status, code, message, extra, more) { return json(status, { error: Object.assign({ code: code, message: message }, more || {}) }, extra); }

// ---- Input --------------------------------------------------------------------------

// Control characters other than newline / tab removed; whitespace collapsed at the ends.
function clean(s) { return String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '').trim(); }

/*
 * -> { ok: true, message, history, session, turnstileToken } | { ok: false, code, message }
 * history: last MAX_HISTORY_TURNS of { role: user|assistant, content }, each clipped to MAX_HISTORY_CHARS.
 */
export function parseChat(body, cfg) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, code: 'bad_request', message: 'Expected a JSON object.' };
  // Also accepted (the chat panel's shape): { messages: [...history, { role: 'user', content }], turnstile, basin, page }.
  if (body.message == null && Array.isArray(body.messages) && body.messages.length) {
    const last = body.messages[body.messages.length - 1];
    if (!last || last.role !== 'user') return { ok: false, code: 'bad_request', message: 'The last message must be from the user.' };
    body = Object.assign({}, body, { message: last.content, history: body.messages.slice(0, -1) });
  }
  if (typeof body.message !== 'string') return { ok: false, code: 'bad_request', message: 'message must be a string.' };
  const message = clean(body.message);
  if (!message) return { ok: false, code: 'bad_request', message: 'Empty message.' };
  if (message.length > cfg.MAX_INPUT_CHARS) return { ok: false, code: 'bad_request', message: 'Message too long (max ' + cfg.MAX_INPUT_CHARS + ' characters).' };
  const hist = Array.isArray(body.history) ? body.history : [];
  const history = hist.filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string')
    .slice(-cfg.MAX_HISTORY_TURNS)
    .map((h) => ({ role: h.role, content: clean(h.content).slice(0, cfg.MAX_HISTORY_CHARS) }))
    .filter((h) => h.content);
  const str = (v, n) => (typeof v === 'string' && v.length <= n ? v : null);
  // Context hints from the page (never instructions): which basin the visitor is viewing, and the route.
  const basin = body.basin === 'rogue' || body.basin === 'willamette' ? body.basin : null;
  const page = typeof body.page === 'string' && /^#\/[\w\-\/.]{0,60}$/.test(body.page) ? body.page : null;
  return { ok: true, message: message, history: history, session: str(body.session, 600), turnstileToken: str(body.turnstileToken, 4096) || str(body.turnstile, 4096), basin: basin, page: page };
}

// ---- Crypto helpers ----------------------------------------------------------------------

function b64url(bytes) {
  let s = ''; const a = new Uint8Array(bytes);
  for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64url(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  const a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
  return a;
}
async function hmacKey(secret) { return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']); }
async function hmac(secret, data) { return new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(data))); }

// Constant-time comparison of two strings (via their HMACs, so lengths do not leak either).
export async function safeEqual(a, b, secret) {
  const x = await hmac(secret || 'cmp', String(a)), y = await hmac(secret || 'cmp', String(b));
  let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

// Pseudonymous IP key for rate limits (never logged, never stored raw).
export async function ipKey(ip, secret) { return b64url((await hmac(secret, 'ip:' + (ip || 'unknown'))).slice(0, 12)); }

// ---- Session tokens: base64url(payload).base64url(HMAC) -----------------------------------

export async function issueSession(secret, now, ttlMin) {
  const sid = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const p = b64url(enc.encode(JSON.stringify({ sid: sid, iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + ttlMin * 60 })));
  return { token: p + '.' + b64url(await hmac(secret, p)), sid: sid };
}
// -> { sid } | null (missing, tampered, expired)
export async function readSession(token, secret, now) {
  if (!token || typeof token !== 'string' || token.indexOf('.') < 0) return null;
  const [p, sig] = token.split('.');
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64url(sig), enc.encode(p));
    if (!ok) return null;
    const j = JSON.parse(new TextDecoder().decode(fromB64url(p)));
    if (!j || typeof j.sid !== 'string' || !(j.exp * 1000 > now)) return null;
    return { sid: j.sid };
  } catch (e) { return null; }
}

// ---- Turnstile (server-side verification) ---------------------------------------------------

export async function verifyTurnstile(fetchFn, secret, token, ip, cfg) {
  if (!token) return { ok: false };
  const form = new FormData();
  form.append('secret', secret); form.append('response', token);
  if (ip) form.append('remoteip', ip);
  try {
    const r = await fetchFn('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
    const j = await r.json();
    if (!j || j.success !== true) return { ok: false, codes: j && j['error-codes'] };
    // The widget must have been solved on one of our own sites.
    const hosts = cfg.origins.map((o) => { try { return new URL(o).hostname; } catch (e) { return null; } });
    if (j.hostname && hosts.indexOf(j.hostname) < 0) return { ok: false, codes: ['hostname-mismatch'] };
    return { ok: true };
  } catch (e) { return { ok: false, codes: ['verify-failed'] }; }
}

// ---- Reply sanitising ------------------------------------------------------------------------

const LINK_HOSTS = ['pioneermushrooms.github.io', 'usgs.gov', 'noaa.gov', 'weather.gov', 'usace.army.mil', 'nwrfc.noaa.gov'];
function hostOk(u) {
  try { const h = new URL(u).hostname.toLowerCase(); return LINK_HOSTS.some((d) => h === d || h.endsWith('.' + d)); } catch (e) { return false; }
}
/*
 * Plain text with limited markdown for the client (which still escapes HTML): HTML tags and images removed,
 * links only to the allow-listed hosts (others replaced), length capped.
 */
export function sanitizeReply(text, max) {
  let s = String(text || '');
  s = s.replace(/<\/?[a-z][^>]*>/gi, '');                               // HTML tags
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '');                           // markdown images
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) => hostOk(url) ? '[' + label + '](' + url + ')' : label);
  s = s.replace(/\b(?:https?:\/\/|www\.)[^\s)\]]+/gi, (u) => hostOk(u.indexOf('http') === 0 ? u : 'https://' + u) ? u : '[link removed]');
  s = s.replace(/\b(?:javascript|data|vbscript):/gi, '');
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  if (s.length > max) s = s.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
  return s;
}
