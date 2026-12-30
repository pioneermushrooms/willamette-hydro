# Security

Willamette Hydro is a static site (GitHub Pages) that reads public data. It holds no user accounts and no personal
data. Report a problem by opening a GitHub issue. If the report is sensitive, ask the owner for a private contact
first.

## Chat assistant (worker/)

The front-page assistant is a Cloudflare Worker (`worker/`). It answers **only** by calling the same read-only tools as
the MCP server (`mcp/tools.js`), with an OpenAI model choosing the tools. These are the threats it is built against.

| Threat | Control |
|---|---|
| **Leaking the OpenAI key** | The key lives only in the Worker as a secret (`wrangler secret put OPENAI_API_KEY`). It is never in the repository, the page or responses. Upstream error bodies are not passed on. |
| **Use from other sites or scripts** | Origin allow-list (`ALLOWED_ORIGINS`): other origins and requests without an Origin header get 403, and CORS echoes only allowed origins, with no credentials. |
| **Bots and automation** | Cloudflare Turnstile, verified server-side (including the hostname it was solved on) before a session is issued. A session is an HMAC-signed token that lasts 2 h. |
| **Cost abuse / runaway bills** | Per session: 10 messages / 10 min and 50 / day. Per IP (pseudonymous HMAC): 15 / 10 min and 80 / day. Global daily caps: 400 requests and 800k tokens; past them the assistant pauses until the next UTC day. Counters live in a Durable Object, so they are exact. Per message: 500-character input, 6 turns of history, 2,500 output tokens per model call (one retry at 4,000 when cut off), at most 4 tool calls. Kill switch: `CHAT_ENABLED=false`. **Also set a hard monthly budget in the OpenAI dashboard** (Settings › Limits). |
| **Off-topic use / general chatbot** | Strict system prompt: Willamette / Rogue hydrology through the tools only. Coding, injection and secret-extraction requests are refused before any model call. The model's off-topic marker becomes a fixed polite refusal. An answer that used no tool must be short (greetings, clarifications), or it is refused. |
| **Prompt injection** | User text and tool output are declared data, not instructions. Tools are read-only and take no URLs: their arguments are checked against closed schemas and undeclared keys are dropped. They read only Willamette Hydro's published JSON and one fixed USACE series. There is no web browsing and no code execution. |
| **Harmful content** | Optional moderation call per message (`MODERATION=on`, OpenAI `omni-moderation-latest`). |
| **Unsafe output (XSS, phishing links)** | Replies are plain text with limited markdown. The Worker strips HTML, images and `javascript:` / `data:` URLs, and keeps links only to the site, USGS, NOAA / NWS and USACE. The chat panel must still escape HTML when it renders. |
| **Misplaced trust in answers** | Every response carries the provisional / not-official disclaimer and a data time. The system prompt forbids invented numbers and safety advice. |
| **Privacy** | One log line of counts per request (tools, tokens, time). No message text, IPs, tokens or session ids are logged. IPs are kept only as HMAC keys inside the rate-limit counters, which are cleared every few hours once their window has passed. The model receives a pseudonymous session tag, not an IP. |
| **Remote MCP endpoint (`/mcp`)** | Read-only tools only, and no model runs behind it, so there is no API cost. Optional bearer token (`MCP_TOKEN`, as a header or `/mcp/<token>`), compared in constant time and never logged. Rate limits: 60 tool calls per IP per 10 min, 600 per day, 5,000 per day overall. Browser Origin headers must be on the allow-list (MCP's DNS-rebinding guard). Requests are capped at 64 KB and batches at 20. Off switch: `MCP_ENABLED=false`. |
| **Later: a closed beta** | Set the `CHAT_PASSCODE` secret to require a shared passcode (header `X-Chat-Passcode`). Or put the Worker behind Cloudflare Access. |

Tests for these controls: `worker/test.mjs`, which `node check.js` also runs.
