/*
 * Chat Worker settings. Every value can be overridden by a Worker variable of the same name (wrangler.toml [vars] or
 * the dashboard); secrets (OPENAI_API_KEY, SESSION_SECRET, TURNSTILE_SECRET, CHAT_PASSCODE) are never in this file.
 */
export const DEFAULTS = {
  CHAT_ENABLED: 'true',                       // kill switch: "false" answers 503 disabled
  ALLOWED_ORIGINS: 'https://pioneermushrooms.github.io,http://localhost:8765,http://127.0.0.1:8765',
  OPENAI_MODEL: 'gpt-5.4-mini',               // a current small model; check https://platform.openai.com/docs/models
  OPENAI_BASE: 'https://api.openai.com/v1',
  OPENAI_REASONING_EFFORT: 'low',             // reasoning models (gpt-5*, o*) only; "none" = never sent. Medium (the API
                                              // default) can spend the whole token budget thinking and return no text
  MODERATION: 'off',                          // "on": a moderation call on each message (omni-moderation-latest)
  TURNSTILE_SITE_KEY: '',                     // public; the client renders the widget with it
  MAX_INPUT_CHARS: 500,
  MAX_HISTORY_TURNS: 6,                       // messages of history kept (user + assistant)
  MAX_HISTORY_CHARS: 1200,                    // per history message
  MAX_OUTPUT_TOKENS: 2500,                    // per model call; INCLUDES reasoning tokens on reasoning models
  RETRY_OUTPUT_TOKENS: 4000,                  // one retry when a call stops at the limit with no text (finish_reason length)
  MAX_TOOL_CALLS: 4,                          // tool calls per user message
  MAX_REPLY_CHARS: 2500,
  NO_TOOL_REPLY_CHARS: 400,                   // an answer without any tool call must be short (greeting, clarification)
  SESSION_TTL_MIN: 120,
  LIMIT_SESSION_WINDOW: 10,                   // messages per session per 10 minutes
  LIMIT_SESSION_DAY: 50,
  LIMIT_IP_WINDOW: 15,                        // per IP per 10 minutes (a household can share one)
  LIMIT_IP_DAY: 80,
  GLOBAL_DAILY_REQUESTS: 400,                 // whole site, per UTC day: then 503 daily_cap
  GLOBAL_DAILY_TOKENS: 800000,
  UPSTREAM_TIMEOUT_MS: 25000
};

const NUMERIC = Object.keys(DEFAULTS).filter((k) => typeof DEFAULTS[k] === 'number');

// Models that take reasoning_effort (others reject the parameter).
export function isReasoningModel(m) { return /^(gpt-5|o\d)/i.test(String(m || '')); }

export function config(env) {
  const c = {};
  Object.keys(DEFAULTS).forEach((k) => {
    const v = env && env[k] != null && env[k] !== '' ? env[k] : DEFAULTS[k];
    c[k] = NUMERIC.indexOf(k) >= 0 ? (isFinite(+v) && +v >= 0 ? +v : DEFAULTS[k]) : String(v);
  });
  c.enabled = c.CHAT_ENABLED !== 'false';
  c.origins = c.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  return c;
}

export const DISCLAIMER = 'Provisional data and planning-aid calculations from public sources (USACE, USGS, NOAA) via Willamette Hydro; not official. Not for safety, flood or operating decisions.';
