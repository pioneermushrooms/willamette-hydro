# Chat Worker: deploy guide

This Cloudflare Worker backs the front-page chat panel. It calls OpenAI with tool calling, limited to the MCP
server's read-only tools (`../mcp/tools.js`, shared with `mcp/server.js`). The security design is in
[../SECURITY.md](../SECURITY.md#chat-assistant-worker).

## What you need
- A Cloudflare account. The free plan is enough: Workers, a Durable Object (SQLite) and Turnstile are all free at this
  scale.
- Your OpenAI API key.
- Node 18 or newer.

> **The key must be set in Cloudflare.** A GitHub Actions secret can't be read by a Worker, and the key must never go
> into the repository or the web page. Set it with `wrangler secret put` (below), which stores it encrypted in
> Cloudflare.

## Deploy (about 15 minutes, once)

```sh
cd willamette-hydro/mcp && npm install          # the shared tools (no runtime deps the Worker needs, but keeps paths valid)
cd ../worker && npm install                     # wrangler
npx wrangler login                              # opens the browser
```

1. **Turnstile:** in the Cloudflare dashboard, open Turnstile › Add widget.
   - Hostnames: `pioneermushrooms.github.io` (plus `localhost` for testing).
   - Mode: Managed (or Invisible).
   - Copy the **site key** into `TURNSTILE_SITE_KEY` in `wrangler.toml`. It's public.
   - Keep the **secret key** for step 2.
2. **Secrets.** Each command prompts for the value, which is stored encrypted and never printed:
   ```sh
   npx wrangler secret put OPENAI_API_KEY      # your OpenAI key
   npx wrangler secret put SESSION_SECRET      # any long random string, e.g. from: openssl rand -base64 32
   npx wrangler secret put TURNSTILE_SECRET    # the Turnstile secret key
   # optional closed beta:  npx wrangler secret put CHAT_PASSCODE
   ```
3. **Deploy:**
   ```sh
   npx wrangler deploy
   ```
   It prints the endpoint, e.g. `https://willamette-hydro-chat.<your-subdomain>.workers.dev`. **Give that URL to the
   ui session.** The chat panel calls `<URL>/config` and `<URL>/chat`.
4. **Set a budget in OpenAI:** platform.openai.com › Settings › Limits › a hard monthly budget, e.g. $10. This is the
   last line of defence behind the Worker's own daily caps.

Check it works: `curl -s https://<URL>/health` should print `ok`. A `curl` to `/chat` is refused (403) because it
sends no allowed Origin. That's expected.

## Settings (wrangler.toml `[vars]`, or the dashboard: Workers › willamette-hydro-chat › Settings › Variables)

| Variable | Default | Meaning |
|---|---|---|
| `CHAT_ENABLED` | `true` | Kill switch: `false` turns the assistant off at once (503) |
| `OPENAI_MODEL` | `gpt-5.4-mini` | Any current small model with function calling; check the OpenAI models page |
| `OPENAI_REASONING_EFFORT` | (unset) | `low` / `minimal` for reasoning models, to keep answers fast and cheap |
| `ALLOWED_ORIGINS` | site + localhost:8765 | Comma-separated origins allowed to call the Worker |
| `TURNSTILE_SITE_KEY` | (empty) | Public Turnstile key. Turnstile is enforced whenever `TURNSTILE_SECRET` is set |
| `MODERATION` | `off` | `on`: an OpenAI moderation call before each message |
| `GLOBAL_DAILY_REQUESTS` / `GLOBAL_DAILY_TOKENS` | 400 / 800000 | Whole-site daily caps (UTC day) |
| `LIMIT_SESSION_WINDOW` / `LIMIT_SESSION_DAY` | 10 / 50 | Per chat session, per 10 min / per day |
| `LIMIT_IP_WINDOW` / `LIMIT_IP_DAY` | 15 / 80 | Per IP address |
| `MAX_INPUT_CHARS`, `MAX_HISTORY_TURNS`, `MAX_OUTPUT_TOKENS`, `MAX_TOOL_CALLS` | 500, 6, 900, 4 | Per message |

Rough cost: a typical question uses 2 model calls and about 4–8k tokens. With a small model that is a fraction of a
cent, so the default caps bound a bad day to well under a dollar. Check your model's price.

## Local development

```sh
cd worker
printf 'OPENAI_API_KEY=sk-...\nSESSION_SECRET=dev-secret\n' > .dev.vars   # git-ignored; omit TURNSTILE_SECRET to skip Turnstile locally
npx wrangler dev                          # http://localhost:8787
```

Then serve the site (`python3 -m http.server 8765` in the repo root) and point the chat panel at
`http://localhost:8787`.

Tests (no network): `node worker/test.mjs`. `node check.js` runs them as well. `npm run check-bundle` checks that
wrangler can bundle the Worker.

## API (for the chat panel)
- `GET /config` returns `{ enabled, turnstileSiteKey, passcodeRequired, limits, disclaimer }`.
- `POST /chat` takes `{ message, history: [{ role, content }], session, turnstileToken }` and returns
  `{ reply, refused, tools, sources, asOf, disclaimer, session, remaining: { session, day } }`.
- Errors come back as `{ error: { code, message, retryAfter? } }`. The codes are:
  - `bad_request` 400
  - `origin_not_allowed` 403
  - `passcode_required` / `passcode_wrong` 401
  - `turnstile_required` / `turnstile_failed` / `session_expired` 401
  - `rate_limited` 429
  - `daily_cap` / `disabled` 503
  - `upstream_error` 502
- The reply is plain text with `**bold**` and `- ` bullets. Render it with HTML escaped.
- Also accepted, for the chat panel: `{ messages: [...history, { role: 'user', content }], turnstile, basin: 'willamette' | 'rogue', page: '#/…' }`.
  `basin` and `page` are hints: they tell the model which basin the visitor is viewing. Each source carries both `what` and `label`.
- After the first Turnstile check, send back the `session` from each reply. A fresh Turnstile token on every request also works, but it costs a verification each time.
