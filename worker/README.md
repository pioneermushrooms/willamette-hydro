# Chat Worker: deploy guide

This Cloudflare Worker backs the front-page chat panel. It calls OpenAI with tool calling, limited to the MCP
server's read-only tools (`../mcp/tools.js`, shared with `mcp/server.js`). The security design is in
[../SECURITY.md](../SECURITY.md#chat-assistant-worker).

## Deploy from GitHub (no local setup)

Everything happens in the browser. The workflow `.github/workflows/deploy-worker.yml` builds, tests and deploys the
Worker, then sets its secrets from the repository's GitHub secrets.

1. **Cloudflare account:** sign up (free) at dash.cloudflare.com. Open **Workers & Pages** once and choose your
   `workers.dev` subdomain.
2. **API token and account ID:**
   - Go to My Profile › API Tokens › Create Token › template **Edit Cloudflare Workers** › Continue › Create. Copy the
     token.
   - The **Account ID** is on the Workers & Pages overview (right-hand side).
3. **Turnstile widget:** in the dashboard, open Turnstile › Add widget.
   - Hostname: `pioneermushrooms.github.io`.
   - Mode: Managed.
   - Copy the site key and the secret key.
4. **GitHub settings:** in this repository, open Settings › Secrets and variables › Actions.

   | Kind | Name | Value |
   |---|---|---|
   | Secret | `CLOUDFLARE_API_TOKEN` | the token from step 2 |
   | Secret | `CLOUDFLARE_ACCOUNT_ID` | the account ID |
   | Secret | `OPENAI_API_KEY` | your OpenAI key (see the note below) |
   | Secret | `TURNSTILE_SECRET` | the Turnstile secret key |
   | Variable | `TURNSTILE_SITE_KEY` | the Turnstile site key (public) |
   | Secret (optional) | `SESSION_SECRET` | a long random string; if absent, the workflow generates one in the Worker once |
   | Secret (optional) | `CHAT_PASSCODE` | a passcode for a closed beta |
   | Variable (optional) | `OPENAI_MODEL` | another model ID (default `gpt-5.4-mini`) |
   | Variable (optional) | `AUTO_DEPLOY_WORKER` | `true` to redeploy on every push to main that touches worker/, mcp/ or js/ |

   **Already added your OpenAI key?** Check its name under Secrets. If it isn't `OPENAI_API_KEY` (or `OPENAI_KEY` /
   `OPENAI_TOKEN`), add a **variable** `OPENAI_SECRET_NAME` holding that secret's name. GitHub never shows secret
   values, and the workflow never prints them.
5. **Run it:** Actions › **Deploy chat worker** › Run workflow. It takes about 2 minutes. At the end, the run summary
   shows the endpoint, `https://willamette-hydro-chat.<subdomain>.workers.dev/chat`, and confirms `/health` answers.
6. **Send the endpoint** to the ui session, or put it into `js/assistant-config.js`. Then set a **hard monthly budget**
   in the OpenAI dashboard (Settings › Limits).

Run the workflow again whenever you change a secret or the Worker code. Secrets are replaced, never printed.

## Use OpenRouter (instead of an OpenAI key)

The Worker can call models through [OpenRouter](https://openrouter.ai/) with the same tools and safeguards.

1. Create an account at openrouter.ai and add some **credits** (Settings › Credits). Optionally set a credit limit on
   the key.
2. Create an **API key** (Settings › Keys). It starts with `sk-or-`.
3. In this repository, open Settings › Secrets and variables › Actions and add the secret **`OPENROUTER_API_KEY`**.
   Optionally add the variable **`LLM_MODEL`**: any OpenRouter model ID with tool calling, e.g. `openai/gpt-5.4-mini`
   (the default). A bare ID such as `gpt-5.4-mini` gets `openai/` added.
4. Actions › **Deploy chat worker** › Run workflow.

How the provider is chosen:
- With `OPENROUTER_API_KEY` set and no `LLM_BASE` variable, the workflow points the Worker at OpenRouter and stores
  the key there as `LLM_API_KEY`.
- To go back to OpenAI, delete `OPENROUTER_API_KEY`, or set the variable `LLM_BASE` to `https://api.openai.com/v1`,
  and run again.
- The OpenAI key is never sent to OpenRouter, and the OpenRouter key never to OpenAI.

On OpenRouter:
- Each call carries OpenRouter's attribution headers (`HTTP-Referer` = the site, `X-Title` = Willamette Hydro).
- Reasoning effort goes in its `reasoning: { effort }` field, and the output limit in `max_tokens`.
- The optional moderation check is skipped, because it is an OpenAI-only endpoint.

## Deploy from your computer (alternative)

### What you need
- A Cloudflare account. The free plan is enough: Workers, a Durable Object (SQLite) and Turnstile are all free at this
  scale.
- Your OpenAI API key.
- Node 18 or newer.

> **The key ends up as a Cloudflare secret of the Worker.** A Worker can't read GitHub secrets directly. The GitHub
> workflow above copies them into the Worker. Locally, `wrangler secret put` does the same. Never put the key in the
> repository or the web page.

### Steps (about 15 minutes, once)

```sh
cd willamette-hydro/worker && npm install       # wrangler (the shared tools in mcp/ and js/ need no packages)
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
| `LLM_BASE` / `LLM_PROVIDER` / `LLM_MODEL` | (empty) | Another OpenAI-compatible provider. `LLM_BASE` `https://openrouter.ai/api/v1`, or `LLM_PROVIDER` `openrouter`, selects OpenRouter (an `sk-or-` key alone does too). `LLM_MODEL` overrides `OPENAI_MODEL`. Key: secret `LLM_API_KEY` |
| `OPENAI_REASONING_EFFORT` | `low` | Sent only to reasoning models (gpt-5*, o*); `none` never sends it. The API default (medium) can spend the whole output budget thinking and return no text |
| `ALLOWED_ORIGINS` | site + localhost:8765 | Comma-separated origins allowed to call the Worker |
| `TURNSTILE_SITE_KEY` | (empty) | Public Turnstile key. Turnstile is enforced whenever `TURNSTILE_SECRET` is set |
| `MODERATION` | `off` | `on`: an OpenAI moderation call before each message |
| `GLOBAL_DAILY_REQUESTS` / `GLOBAL_DAILY_TOKENS` | 400 / 800000 | Whole-site daily caps (UTC day) |
| `LIMIT_SESSION_WINDOW` / `LIMIT_SESSION_DAY` | 10 / 50 | Per chat session, per 10 min / per day |
| `LIMIT_IP_WINDOW` / `LIMIT_IP_DAY` | 15 / 80 | Per IP address |
| `MAX_INPUT_CHARS`, `MAX_HISTORY_TURNS`, `MAX_OUTPUT_TOKENS`, `MAX_TOOL_CALLS` | 500, 6, 2500, 4 | Per message. The output budget includes reasoning tokens. A call that stops at the limit with no text is retried once at `RETRY_OUTPUT_TOKENS` (4000) |

Rough cost: a typical question uses 2 model calls and about 6–15k tokens, including reasoning. With a small model that is a fraction of a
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

## Remote MCP endpoint

`POST /mcp` serves the same tools to MCP clients such as Grok and Claude. Setup and client snippets are in
[../mcp/README.md](../mcp/README.md#use-with-grok-and-other-remote-mcp-clients-no-install). Protect it with the GitHub
secret `MCP_TOKEN`.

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
