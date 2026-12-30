/*
 * The chat assistant's tools ARE the MCP server's tools: mcp/tools.js is the shared, transport-agnostic module
 * (mcp/server.js registers it over stdio; this file turns it into OpenAI function tools). Read-only: the tools only
 * read Willamette Hydro's published JSON (raw.githubusercontent.com, branch data) and, for get_tdg, one fixed USACE CWMS
 * series. The model cannot pass URLs or reach anything else.
 */
import shared from '../../mcp/tools.js';
import src from '../../mcp/lib/source.js';

export const TOOLS = shared.TOOLS;

// JSON Schema of a tool's input, from its plain spec (OpenAI function parameters and MCP inputSchema).
export function jsonSchema(t) {
  const props = {}, required = [];
  Object.keys(t.input).forEach((k) => {
    const s = t.input[k], p = { type: s.type, description: s.description };
    if (s.enum) p.enum = s.enum;
    props[k] = p;
    if (!s.optional) required.push(k);
  });
  return { type: 'object', properties: props, required: required, additionalProperties: false };
}

// OpenAI function definitions from the plain input specs.
export function openaiTools() {
  return TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: jsonSchema(t) } }));
}

// Arguments from the model: JSON object, only declared keys, right types. -> { ok, args } | { ok: false, error }
export function checkArgs(name, raw) {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return { ok: false, error: 'Unknown tool ' + name };
  let a;
  try { a = raw ? JSON.parse(raw) : {}; } catch (e) { return { ok: false, error: 'Arguments are not JSON.' }; }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { ok: false, error: 'Arguments must be an object.' };
  const out = {};
  for (const k of Object.keys(a)) {
    const s = t.input[k];
    if (!s || a[k] == null) continue;   // undeclared keys dropped
    let v = a[k];
    if (s.type === 'number') { v = +v; if (!isFinite(v)) return { ok: false, error: k + ' must be a number.' }; }
    else if (s.type === 'string') { if (typeof v !== 'string' && typeof v !== 'number') return { ok: false, error: k + ' must be a string.' }; v = String(v).slice(0, 80); }
    if (s.enum && s.enum.indexOf(v) < 0) return { ok: false, error: k + ' must be one of ' + s.enum.join(', ') + '.' };
    out[k] = v;
  }
  return { ok: true, args: out };
}

// A tool result trimmed for the model: long arrays cut, long strings clipped, at most maxChars of JSON.
export function compact(r, maxChars) {
  const trim = (v, depth) => {
    if (Array.isArray(v)) { const a = v.length > 14 ? v.slice(0, 6).concat(['… ' + (v.length - 12) + ' more …'], v.slice(-6)) : v; return a.map((x) => trim(x, depth + 1)); }
    if (v && typeof v === 'object') { if (depth > 6) return '…'; const o = {}; Object.keys(v).forEach((k) => { if (k !== 'provisional' && k !== 'site') o[k] = trim(v[k], depth + 1); }); return o; }
    if (typeof v === 'string' && v.length > 600) return v.slice(0, 600) + '…';
    return v;
  };
  let s = JSON.stringify(trim(r, 0));
  if (s.length > maxChars) s = JSON.stringify({ tool: r.tool, summary: r.summary, sources: (r.sources || []).map((x) => x.what), note: 'Result shortened.' }).slice(0, maxChars);
  return s;
}

// The newest data time a result mentions (snapshot / generated / issue time), ISO, or null.
export function dataTime(r) {
  const c = [r.snapshot, r.generated, r.issuedAt, r.issued, r.fetched, r.dams && r.dams[0] && r.dams[0].generated, r.pool && r.pool.time && r.pool.time.t, r.from && r.from.time && r.from.time.t]
    .map((x) => (x ? Date.parse(x) : NaN)).filter(isFinite);
  return c.length ? new Date(Math.max.apply(null, c)).toISOString() : null;
}

// One context per isolate: remote data only (no file system in a Worker), cached 5 min by the source.
let shared_ctx = null;
export function toolContext(opts) {
  if (opts && opts.source) return shared.createContext(opts.source, opts);
  if (!shared_ctx) shared_ctx = shared.createContext(src.createSource({ mode: 'remote', readLocal: () => { throw new Error('no local copy in the Worker'); } }));
  return shared_ctx;
}

export async function runTool(name, args, ctx) { return shared.call(name, args, ctx); }
