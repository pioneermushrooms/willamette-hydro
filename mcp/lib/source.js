'use strict';
/*
 * Where the MCP server gets Willamette Hydro's published data.
 *
 * Default ("remote"): the files the site's GitHub Actions commit to the branch `data`, read from raw.githubusercontent.com
 * (data/glance.json is rewritten every ~15 min), cached in memory for CACHE_MS. If the fetch fails, the copy in
 * this repository checkout is used and the answer says so.
 * "local": read only the checkout (tests, offline use).
 *
 * Environment:
 *   HYDRO_DATA        remote (default) | local
 *   HYDRO_DATA_BASE   base URL ending in /, under which data/… paths are served as-is (e.g. the Pages site).
 *                     Default: the raw branch `data`, whose root is the site's data/ folder.
 *
 * The reader is injectable (createSource({ readLocal })) so a Cloudflare Worker can swap the file system for
 * fetches or KV later.
 */
const DEFAULT_BASE = 'https://raw.githubusercontent.com/pioneermushrooms/willamette-hydro/data/';
// The branch `data` holds what the site serves at data/, so 'data/glance.json' is 'glance.json' there.
function remoteUrl(base, rel) { return base === DEFAULT_BASE ? base + rel.replace(/^data\//, '') : base + rel; }
const CACHE_MS = 5 * 60 * 1000;
// Node-only globals are touched lazily so the module also loads in a Cloudflare Worker (no __dirname / process there).
const ENV = typeof process !== 'undefined' && process.env ? process.env : {};

function readLocalFs(rel) {
  if (typeof __dirname === 'undefined') throw new Error('no local copy here');
  const fs = require('fs'), path = require('path');
  return JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8'));
}

function createSource(opts) {
  opts = opts || {};
  const mode = opts.mode || ENV.HYDRO_DATA || 'remote';
  const base = opts.base || ENV.HYDRO_DATA_BASE || DEFAULT_BASE;
  const readLocal = opts.readLocal || readLocalFs;
  const fetchFn = opts.fetch || (typeof fetch === 'function' ? fetch : null);
  const cache = new Map();

  async function fetchRemote(rel) {
    if (!fetchFn) throw new Error('no fetch');
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), opts.timeoutMs || 15000) : null;
    try {
      const r = await fetchFn(remoteUrl(base, rel), ctl ? { signal: ctl.signal } : {});
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { if (timer) clearTimeout(timer); }
  }

  // -> { data, from: 'remote' | 'local', url, note? }. Throws only when no copy exists at all.
  async function get(rel) {
    const hit = cache.get(rel);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.v;
    let v;
    if (mode === 'remote') {
      try { v = { data: await fetchRemote(rel), from: 'remote', url: remoteUrl(base, rel) }; }
      catch (e) {
        v = { data: readLocal(rel), from: 'local', url: rel, note: 'Remote copy unavailable (' + (e.message || e) + '); using this checkout\'s copy, which may be older.' };
      }
    } else v = { data: readLocal(rel), from: 'local', url: rel };
    cache.set(rel, { at: Date.now(), v: v });
    return v;
  }

  // Same, but null instead of throwing when the file is missing everywhere.
  async function tryGet(rel) { try { return await get(rel); } catch (e) { return null; } }

  return { get, tryGet, mode, base, clear: () => cache.clear() };
}

module.exports = { createSource, DEFAULT_BASE };
