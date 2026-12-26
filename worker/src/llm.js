/*
 * One chat turn with an OpenAI-compatible Chat Completions API (OpenAI or OpenRouter) and tool calling, limited to the shared Willamette Hydro tools.
 * At most cfg.MAX_TOOL_CALLS tool calls per turn; when the budget is spent the model must answer (tool_choice none).
 * Tool internals never reach the client: only the final text, the tool names and the sources.
 */
import { openaiTools, checkArgs, compact, dataTime, runTool } from './tools.js';
import { systemPrompt, OFF_TOPIC, REFUSAL } from './prompt.js';
import { sanitizeReply } from './security.js';
import { isReasoningModel, SITE_URL } from './config.js';

export class UpstreamError extends Error {}

function todayPT(now) { return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(now)); }

// Optional request fields a model may reject (HTTP 400 naming the param). A rejected one is dropped and the call
// retried once; the drop is remembered for this Worker instance so later calls skip it.
const OPTIONAL = ['reasoning_effort', 'reasoning', 'parallel_tool_calls', 'user'];
const DROPPED = new Set();
export function _resetDropped() { DROPPED.clear(); }

// OpenRouter's optional attribution headers (its docs: HTTP-Referer, X-Title).
function headers(cfg, apiKey) {
  const h = { 'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json' };
  if (cfg.provider === 'openrouter') { h['HTTP-Referer'] = SITE_URL; h['X-Title'] = 'Willamette Hydro'; }
  return h;
}
// The output limit field: OpenAI max_completion_tokens (includes reasoning); OpenRouter documents max_tokens.
function withLimit(cfg, body, n) {
  const b = Object.assign({}, body);
  delete b.max_completion_tokens; delete b.max_tokens;
  b[cfg.provider === 'openrouter' ? 'max_tokens' : 'max_completion_tokens'] = n;
  return b;
}

async function complete(deps, cfg, apiKey, body) {
  DROPPED.forEach((k) => { delete body[k]; });
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), cfg.UPSTREAM_TIMEOUT_MS);
    let r;
    try {
      r = await deps.fetch(cfg.OPENAI_BASE + '/chat/completions', {
        method: 'POST', signal: ctl.signal,
        headers: headers(cfg, apiKey),
        body: JSON.stringify(body)
      });
      if (r.ok) return await r.json();
    } catch (e) {
      throw new UpstreamError(e && e.name === 'AbortError' ? 'model timeout' : 'model unreachable');
    } finally { clearTimeout(timer); }
    // Only OpenAI's error code / param are kept (the message may echo the request).
    let code = '', param = '', named = '';
    try {
      const j = await r.json(), er = (j && j.error) || {};
      code = String(er.code || er.type || '').slice(0, 60); param = String(er.param || '').slice(0, 60);
      // some rejections name the field only in the message ("Function tools with reasoning_effort are not supported …")
      named = OPTIONAL.indexOf(param) >= 0 ? param : (OPTIONAL.filter((k) => String(er.message || '').indexOf(k) >= 0)[0] || '');
    } catch (e) { /* not JSON */ }
    if (r.status === 400 && attempt === 0 && named && named in body) { DROPPED.add(named); delete body[named]; continue; }
    throw new UpstreamError('model HTTP ' + r.status + (code ? ' ' + code : '') + (param ? ' param=' + param : ''));
  }
}

export async function moderate(deps, cfg, apiKey, text) {
  try {
    const r = await deps.fetch(cfg.OPENAI_BASE + '/moderations', { method: 'POST', headers: { 'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'omni-moderation-latest', input: text }) });
    if (!r.ok) return false;   // moderation is a bonus layer: failing open keeps the tool-only answer path
    const j = await r.json();
    return !!(j && j.results && j.results[0] && j.results[0].flagged);
  } catch (e) { return false; }
}

/*
 * -> { reply, refused, tools: [names], sources: [{ what, url }], asOf, tokens }
 */
export async function chatTurn(deps, cfg, apiKey, message, history, hint) {
  hint = hint || {};
  const sys = systemPrompt(todayPT(deps.now())) + (hint.basin ? '\nThe visitor is viewing the ' + (hint.basin === 'rogue' ? 'Rogue' : 'Willamette') + ' basin pages' + (hint.page ? ' (' + hint.page + ')' : '') + '; assume that basin when a question does not name one.' : '');
  const messages = [{ role: 'system', content: sys }]
    .concat(history.map((h) => ({ role: h.role, content: h.content })))
    .concat([{ role: 'user', content: message }]);
  const tools = openaiTools(), used = [], sources = [], times = [];
  let calls = 0, tokens = 0, final = null, lastFinish = null, retried = false, forced = false, toolErrors = 0;
  const ctx = deps.toolContext();

  for (let round = 0; round <= cfg.MAX_TOOL_CALLS && final == null; round++) {
    const budgetLeft = cfg.MAX_TOOL_CALLS - calls;
    const body = withLimit(cfg, { model: cfg.OPENAI_MODEL, messages: messages, tools: tools, tool_choice: budgetLeft > 0 ? 'auto' : 'none', user: deps.userTag || undefined }, cfg.MAX_OUTPUT_TOKENS);
    if (budgetLeft > 0) body.parallel_tool_calls = true;
    if (cfg.OPENAI_REASONING_EFFORT && cfg.OPENAI_REASONING_EFFORT !== 'none' && isReasoningModel(cfg.OPENAI_MODEL)) {
      if (cfg.provider === 'openrouter') body.reasoning = { effort: cfg.OPENAI_REASONING_EFFORT };   // OpenRouter's unified reasoning object
      else body.reasoning_effort = cfg.OPENAI_REASONING_EFFORT;
    }
    let j = await complete(deps, cfg, apiKey, body);
    tokens += (j.usage && j.usage.total_tokens) || 0;
    let ch = j.choices && j.choices[0], m = ch && ch.message;
    if (!m) throw new UpstreamError('empty model reply');
    let tc = (m.tool_calls || []).filter((c) => c && c.type === 'function' && c.function);
    // Stopped at the token limit with nothing usable (a reasoning model thinking too long): one retry with more room.
    if (ch.finish_reason === 'length' && !tc.length && !(m.content || '').trim()) {
      retried = true;
      j = await complete(deps, cfg, apiKey, withLimit(cfg, body, Math.max(cfg.RETRY_OUTPUT_TOKENS, cfg.MAX_OUTPUT_TOKENS)));
      tokens += (j.usage && j.usage.total_tokens) || 0;
      ch = j.choices && j.choices[0]; m = ch && ch.message;
      if (!m) throw new UpstreamError('empty model reply');
      tc = (m.tool_calls || []).filter((c) => c && c.type === 'function' && c.function);
    }
    // Answered a long text without looking anything up (a question about the reservoirs needs the tools): one retry
    // that must call a tool, instead of refusing it later under the no-tool length rule.
    if (!tc.length && !used.length && !forced && budgetLeft > 0 && (m.content || '').indexOf(OFF_TOPIC) < 0 && (m.content || '').trim().length > cfg.NO_TOOL_REPLY_CHARS) {
      forced = true;
      j = await complete(deps, cfg, apiKey, Object.assign({}, body, { tool_choice: 'required' }));
      tokens += (j.usage && j.usage.total_tokens) || 0;
      ch = j.choices && j.choices[0]; m = ch && ch.message;
      if (!m) throw new UpstreamError('empty model reply');
      tc = (m.tool_calls || []).filter((c) => c && c.type === 'function' && c.function);
    }
    lastFinish = ch.finish_reason || null;
    if (!tc.length || budgetLeft <= 0) { final = m.content || ''; break; }
    messages.push({ role: 'assistant', content: m.content || null, tool_calls: tc });
    for (const c of tc) {
      let content;
      if (calls >= cfg.MAX_TOOL_CALLS) content = JSON.stringify({ error: 'Tool budget for this question is used up; answer with what you have.' });
      else {
        calls++;
        const chk = checkArgs(c.function.name, c.function.arguments);
        if (!chk.ok) content = JSON.stringify({ error: chk.error });
        else {
          try {
            const r = await runTool(c.function.name, chk.args, ctx);
            if (used.indexOf(c.function.name) < 0) used.push(c.function.name);
            (r.sources || []).forEach((s) => { if (s.url && !sources.some((x) => x.url === s.url)) sources.push({ what: s.what, label: s.what, url: s.url }); });
            const t = dataTime(r); if (t) times.push(t);
            content = compact(r, 6000);
          } catch (e) { toolErrors++; content = JSON.stringify({ error: String(e && e.message || e).slice(0, 300) }); }
        }
      }
      messages.push({ role: 'tool', tool_call_id: c.id, content: content });
    }
  }

  // reason (for the logs, never content): why the reply is not a normal answer, or null.
  let reply = String(final || '').trim(), refused = false, reason = null;
  if (reply.indexOf(OFF_TOPIC) >= 0) { reply = REFUSAL; refused = true; reason = 'off_topic'; }
  else if (!reply) {
    // An empty answer is a failure to finish, never an off-topic refusal.
    reason = lastFinish === 'length' ? 'length' : calls >= cfg.MAX_TOOL_CALLS ? 'tool_budget' : 'empty';
    reply = reason === 'tool_budget' ? 'I could not finish that answer within the tool limit for one question; please ask something narrower (one dam or one gauge).'
      : 'Sorry, I could not finish that answer just now. Please try again, or ask about one dam or one gauge at a time.';
  }
  else if (!used.length && reply.length > cfg.NO_TOOL_REPLY_CHARS) { reply = REFUSAL; refused = true; reason = 'no_tool_long'; }   // long answers must rest on tool data
  return {
    reply: sanitizeReply(reply, cfg.MAX_REPLY_CHARS), refused: refused, tools: used, sources: sources.slice(0, 8),
    asOf: times.length ? times.sort().slice(-1)[0] : null, tokens: tokens, calls: calls, reason: reason, finish: lastFinish, retried: retried, forcedTool: forced, toolErrors: toolErrors
  };
}
