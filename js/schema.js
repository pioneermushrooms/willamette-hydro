/*
 * A small JSON Schema validator for the public data contracts (api/v0/schemas/*.schema.json, docs/api.md): the subset
 * of draft 2020-12 those schemas use — type (one or a list, incl. "integer" and "null"), required, properties,
 * additionalProperties (boolean or a schema), items, enum, const, minimum, maximum, minItems, maxItems, minLength,
 * pattern, anyOf, $ref to "#/$defs/<name>". No dependencies, so check.js, the MCP server and the worker can share it.
 *   validate(schema, value) -> [] when valid, else up to 20 messages like "dams[3].pool: expected number|null, got string"
 * Browser: window.HYDRO.schema. Node: module.exports.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (root.HYDRO = root.HYDRO || {}).schema = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var MAX = 20;
  function typeOf(v) {
    if (v === null) return 'null';
    if (Array.isArray(v)) return 'array';
    if (typeof v === 'number') return isFinite(v) && Math.floor(v) === v ? 'integer' : 'number';
    return typeof v;
  }
  function typeOk(want, got) { return want === got || (want === 'number' && got === 'integer'); }
  function resolve(root, s) {
    if (s && s.$ref) {
      var m = /^#\/\$defs\/(.+)$/.exec(s.$ref);
      if (!m || !root.$defs || !root.$defs[m[1]]) throw new Error('unresolved $ref ' + s.$ref);
      return root.$defs[m[1]];
    }
    return s;
  }
  function walk(root, s, v, at, out) {
    if (out.length >= MAX || s === true || s == null) return;
    if (s === false) { out.push(at + ': not allowed'); return; }
    s = resolve(root, s);
    var t = typeOf(v), i, k;
    if (s.anyOf) {
      for (i = 0; i < s.anyOf.length; i++) { var o = []; walk(root, s.anyOf[i], v, at, o); if (!o.length) break; }
      if (i === s.anyOf.length) out.push(at + ': matches none of anyOf');
    }
    if (s.type) {
      var ts = Array.isArray(s.type) ? s.type : [s.type];
      if (!ts.some(function (w) { return typeOk(w, t); })) { out.push(at + ': expected ' + ts.join('|') + ', got ' + t); return; }
    }
    if (s.enum && !s.enum.some(function (e) { return e === v; })) out.push(at + ': ' + JSON.stringify(v) + ' not in ' + JSON.stringify(s.enum));
    if (s.hasOwnProperty('const') && s['const'] !== v) out.push(at + ': expected ' + JSON.stringify(s['const']));
    if (t === 'number' || t === 'integer') {
      if (s.minimum != null && v < s.minimum) out.push(at + ': ' + v + ' < ' + s.minimum);
      if (s.maximum != null && v > s.maximum) out.push(at + ': ' + v + ' > ' + s.maximum);
    }
    if (t === 'string') {
      if (s.minLength != null && v.length < s.minLength) out.push(at + ': shorter than ' + s.minLength);
      if (s.pattern && !new RegExp(s.pattern).test(v)) out.push(at + ': does not match ' + s.pattern);
    }
    if (t === 'array') {
      if (s.minItems != null && v.length < s.minItems) out.push(at + ': fewer than ' + s.minItems + ' items');
      if (s.maxItems != null && v.length > s.maxItems) out.push(at + ': more than ' + s.maxItems + ' items');
      if (s.items) for (i = 0; i < v.length && out.length < MAX; i++) walk(root, s.items, v[i], at + '[' + i + ']', out);
    }
    if (t === 'object') {
      (s.required || []).forEach(function (r) { if (!v.hasOwnProperty(r)) out.push(at + ': missing ' + r); });
      var props = s.properties || {};
      for (k in v) {
        if (!v.hasOwnProperty(k) || out.length >= MAX) continue;
        if (props.hasOwnProperty(k)) walk(root, props[k], v[k], at + '.' + k, out);
        else if (s.additionalProperties !== undefined) walk(root, s.additionalProperties, v[k], at + '.' + k, out);
      }
    }
  }
  function validate(schema, value) { var out = []; walk(schema, schema, value, '$', out); return out; }
  return { validate: validate, typeOf: typeOf };
});
