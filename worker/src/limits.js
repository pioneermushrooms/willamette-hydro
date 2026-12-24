/*
 * Rate limits and cost caps: fixed-window counters, checked and charged atomically.
 *
 *   hit(store, now, rules)   rules = [{ key, limit, windowSec, cost? }]: all pass -> each charged `cost` (default 1);
 *                            any over -> nothing charged; -> { ok, retryAfter (s), failed (key), remaining { key: n } }
 *   add(store, now, key, windowSec, n)   charge after the fact (tokens used)
 *   peek(store, now, key, windowSec)     current count
 *
 * store: { get(k) -> Promise<value>, put(k, v) -> Promise } — a Durable Object's storage in production (Limiter below:
 * one instance for the whole site, so counts are exact), a Map wrapper in tests. Each record is { w: window index, n }.
 */

function slot(now, windowSec) { return Math.floor(now / (windowSec * 1000)); }

export async function peek(store, now, key, windowSec) {
  const r = await store.get(key), w = slot(now, windowSec);
  return r && r.w === w ? r.n : 0;
}

export async function hit(store, now, rules) {
  const cur = [];
  for (const r of rules) cur.push(await peek(store, now, r.key, r.windowSec));
  const remaining = {};
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i], cost = r.cost == null ? 1 : r.cost;
    if (cur[i] + cost > r.limit) {
      const w = slot(now, r.windowSec), retryAfter = Math.max(1, Math.ceil(((w + 1) * r.windowSec * 1000 - now) / 1000));
      return { ok: false, failed: r.key, retryAfter: retryAfter, remaining: {} };
    }
  }
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i], cost = r.cost == null ? 1 : r.cost;
    if (cost) await store.put(r.key, { w: slot(now, r.windowSec), n: cur[i] + cost });
    remaining[r.key] = Math.max(0, r.limit - cur[i] - cost);
  }
  return { ok: true, remaining: remaining };
}

export async function add(store, now, key, windowSec, n) {
  const c = await peek(store, now, key, windowSec);
  await store.put(key, { w: slot(now, windowSec), n: c + n });
  return c + n;
}

// The rules for one chat message.
export function chatRules(cfg, ipk, sid) {
  const TEN = 600, DAY = 86400;
  return [
    { key: 'g:req', limit: cfg.GLOBAL_DAILY_REQUESTS, windowSec: DAY },
    { key: 'g:tok', limit: cfg.GLOBAL_DAILY_TOKENS, windowSec: DAY, cost: 0 },     // checked, charged after the call
    { key: 'ip10:' + ipk, limit: cfg.LIMIT_IP_WINDOW, windowSec: TEN },
    { key: 'ipd:' + ipk, limit: cfg.LIMIT_IP_DAY, windowSec: DAY },
    { key: 's10:' + sid, limit: cfg.LIMIT_SESSION_WINDOW, windowSec: TEN },
    { key: 'sd:' + sid, limit: cfg.LIMIT_SESSION_DAY, windowSec: DAY }
  ];
}

export function memoryStore() {
  const m = new Map();
  return { get: async (k) => m.get(k), put: async (k, v) => { m.set(k, v); }, map: m };
}

/*
 * Durable Object holding the counters. POST JSON { op: 'hit', rules } | { op: 'add', key, windowSec, n }.
 * A daily alarm deletes records from past windows so storage stays small.
 */
export class Limiter {
  constructor(state) { this.state = state; this.storage = state.storage; }
  async fetch(request) {
    const body = await request.json(), now = Date.now();
    if (!(await this.storage.getAlarm())) await this.storage.setAlarm(now + 6 * 3600e3);
    if (body.op === 'hit') return Response.json(await hit(this.storage, now, body.rules));
    if (body.op === 'add') return Response.json({ n: await add(this.storage, now, body.key, body.windowSec, body.n) });
    return new Response('bad op', { status: 400 });
  }
  async alarm() {
    const now = Date.now(), all = await this.storage.list(), old = [];
    all.forEach((v, k) => { const win = /^(g:|ipd:|sd:)/.test(k) ? 86400 : 600; if (!v || v.w !== slot(now, win)) old.push(k); });
    for (let i = 0; i < old.length; i += 128) await this.storage.delete(old.slice(i, i + 128));
    await this.storage.setAlarm(now + 6 * 3600e3);
  }
}

// Client for the Durable Object (production), same interface as the in-memory limiter used in tests.
export function doLimiter(ns) {
  const stub = () => ns.get(ns.idFromName('global'));
  const call = async (body) => { const r = await stub().fetch('https://limiter/', { method: 'POST', body: JSON.stringify(body) }); return r.json(); };
  return {
    hit: (now, rules) => call({ op: 'hit', rules: rules }),
    add: (now, key, windowSec, n) => call({ op: 'add', key: key, windowSec: windowSec, n: n })
  };
}
export function localLimiter(store) {
  store = store || memoryStore();
  return { store: store, hit: (now, rules) => hit(store, now, rules), add: (now, key, windowSec, n) => add(store, now, key, windowSec, n) };
}
