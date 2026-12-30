# Willamette Hydro MCP server (MVP)

Lets an AI agent (Claude Desktop, Claude Code or any MCP client) ask Willamette Hydro about the 13 USACE Willamette
Valley reservoirs (and the Rogue's two). It runs locally over stdio from this repository and needs no hosting.

> **Provisional, not official.** Answers are public data and planning-aid arithmetic. They are not affiliated with
> USACE, USGS or NOAA. Do not use them for safety, flood or operating decisions. Every answer carries this note,
> plus its units, data times and sources.

## Setup

You need Node 18 or newer and a clone of this repository. The server reuses the site's own modules in `js/`, so it
must run from a clone.

```sh
git clone https://github.com/pioneermushrooms/willamette-hydro.git
cd willamette-hydro/mcp
npm install
node test.js          # optional: should end "N passed, 0 failed"
```

**Claude Code:**

```sh
claude mcp add willamette-hydro -- node /absolute/path/to/willamette-hydro/mcp/server.js
```

**Claude Desktop:** in `claude_desktop_config.json` (Settings › Developer › Edit config), add:

```json
{
  "mcpServers": {
    "willamette-hydro": {
      "command": "node",
      "args": ["/absolute/path/to/willamette-hydro/mcp/server.js"]
    }
  }
}
```

Restart Claude Desktop after editing. To try it without a client, run
`npx @modelcontextprotocol/inspector node mcp/server.js`.

### Where the data comes from
- By default, live outputs are read from the files the site's GitHub Actions commit to `main`:
  - `data/glance.json`, every ~15 min;
  - schedule, weather, NWS and NWRFC forecasts;
  - ratings, rule curves and levels.

  They are read through `raw.githubusercontent.com` from the branch `data` (where the site's workflows commit them), so they are as fresh as the site.
- If GitHub can't be reached, the server falls back to this checkout's copy and the answer says so.
- `HYDRO_DATA=local` reads only the checkout (offline use, tests).
- `HYDRO_DATA_BASE=<url>/` reads from another mirror, e.g. the Pages site.
- `get_tdg` is the only tool that calls an agency API live (USACE CWMS).

## Basins

Every tool takes an optional `basin`: `willamette` (default) or `rogue` (Lost Creek `LOS`, Applegate `APP`). If you
leave it out, the basin is inferred from the project: "Lost Creek" means Rogue.

On the Rogue:
- **Work as for the Willamette:** status, governing target (the rule curve; the Rogue has no injunction / IRRM targets),
  time to target, required outflow (with the approximate 900 / 170 cfs minimums), river gauges with NWS forecasts, and
  alerts.
- **Reduced:** the rain outlook gives only next 24 h / 72 h medians.
- **Not available yet:** schedule, TDG, travel time and NWRFC inflow. These tools say so.

## Use with Grok and other remote MCP clients (no install)

The chat Worker also serves the same tools as a **remote MCP server** (Streamable HTTP). Nothing runs on your computer.

- **URL:** `https://willamette-hydro-chat.<your-subdomain>.workers.dev/mcp`. The **Deploy chat worker** run summary
  prints it.
- **Token (recommended):** add a GitHub secret `MCP_TOKEN`, a long random string (e.g. `openssl rand -hex 24`), and
  run the deploy again. Clients then send `Authorization: Bearer <MCP_TOKEN>`. Clients that take only a URL can use
  `…/mcp/<MCP_TOKEN>`. Without `MCP_TOKEN` the endpoint is public: read-only public data, with tool calls
  rate-limited to 60 per IP per 10 min and 5,000 per day overall. No model runs behind it, so it costs nothing in
  OpenAI or OpenRouter.

| Client | Works? | How |
|---|---|---|
| **xAI API** (Responses API / xai-sdk, "remote MCP tools") | Yes: Streamable HTTP is supported | Add a tool `{"type": "mcp", "server_url": "https://…workers.dev/mcp/<MCP_TOKEN>", "server_label": "willamette-hydro"}` to the request (curl / REST). With the Python SDK: `mcp(server_url=…)`. The path-token URL avoids depending on how the SDK passes headers. |
| **grok.com / Grok apps** (custom connectors) | Yes, on plans with custom connectors (xAI's docs say paid / SuperGrok; check your plan) | grok.com/connectors › New Connector › Custom › URL `https://…workers.dev/mcp/<MCP_TOKEN>`. Use the token-in-URL form, since the consumer form may not take a header. |
| **Claude Code** | Yes | `claude mcp add --transport http willamette-hydro https://…workers.dev/mcp --header "Authorization: Bearer <MCP_TOKEN>"` |
| **claude.ai / Claude Desktop** custom connectors | Yes, wherever custom remote connectors are offered | Settings › Connectors › Add custom connector › URL `https://…workers.dev/mcp/<MCP_TOKEN>` |
| **MCP Inspector / other clients** | Yes | Streamable HTTP, URL as above, header `Authorization: Bearer <MCP_TOKEN>` |

Example prompt for any of them: "Using willamette-hydro, when will Lookout Point reach its rule curve at current
flows, and what's in the morning brief?"

Notes:
- Treat a URL that contains the token like a password. To rotate it, change `MCP_TOKEN` and redeploy.
- The endpoint is stateless: plain JSON responses, no SSE stream (`GET /mcp` answers 405) and no sessions.
- Browser-based clients must come from an allowed origin (`ALLOWED_ORIGINS`). Server-to-server clients send no Origin.
- Switch it off with the Worker variable `MCP_ENABLED=false`.
- Verified: the official MCP SDK client (Streamable HTTP) connects, lists the 13 tools and calls them, with the Bearer
  header and with the path token. It is refused without a token when `MCP_TOKEN` is set.

## Tools

| Tool | Answers | Built on |
|---|---|---|
| `get_reservoir_status` | Pool, ft/hr, inflow / outflow / net cfs, each with its time and a stale flag, plus the governing target and pool vs it. All dams if no project | glance.json, CWMS rating, rule curve + levels |
| `time_to_target` | "At current flows, when do we reach the rule curve / target / 1450 ft?" | `js/drawdown.js` whatIf (the calculator's method), following a moving rule curve |
| `required_outflow` | "What outflow gets us to the rule curve (or X ft) by tomorrow / a date?" Current or NWRFC inflow | `js/drawdown.js` convert (Calculator 1) |
| `get_governing_target` | Rule curve, published injunction / IRRM target, which governs and why; the schedule's target | `js/layers.js`, `js/cwms-levels.js`, `js/schedule-core.js` |
| `get_rain_outlook` | Basin rain, next 24 h / 72 h / 7 d: model median + spread, ensemble p10–p90, chance ≥ 1 in | data/weather (Open-Meteo, CC BY 4.0) |
| `get_river_conditions` | Gauge flow, stage, NWS level, NWS forecast peak and time | glance.json, NWPS control points |
| `travel_time` | When a release change reaches each downstream gauge, and how much arrives | `js/routing.js` delta (fitted routing) |
| `get_schedule` | Today's suggested release schedule (planning aid, not USACE's) | data/schedule/latest.json |
| `get_inflow_forecast` | NWRFC reservoir inflow forecast: 24 / 72 h means, peak | data/inflow-fcst.json |
| `get_alerts` | Active alert count, latest alerts, NWS river warnings | glance.json |
| `get_tdg` | Total dissolved gas below Dexter and Cougar (live CWMS) | `js/tdg.js` |
| `get_morning_brief` | The morning brief (about 6 AM Pacific daily): text, sections, when written; flagged if over 26 h old. Pass `day` for the last 30 days | data/brief/latest.json, archive/ |
| `list_projects` | The 13 projects and their codes | `js/data.js` |

Projects can be given by code (`DET`) or name (`Detroit`, `Detroit Lake`). Times come back as UTC ISO plus
Pacific text.

## Example prompts

- "What's the net cfs and rate of change at Detroit right now?"
- "At the current flows, when will Lookout Point reach its rule curve?"
- "What outflow does Green Peter need to reach 900 ft by Friday at noon?"
- "What flow gets Hills Creek to the rule curve by tomorrow, using the NWRFC inflow forecast?"
- "How much rain is expected in the North Santiam over the next 3 days, and do the models agree?"
- "If Detroit raises its release by 2,000 cfs now, when does it reach Salem, and by how much?"
- "Which dams are furthest below their governing target, and why is that the target?"
- "Is anything near flood stage? Show the NWS forecast peaks."

## Limits (MVP)
- `required_outflow` gives a constant outflow and does not apply ramp-rate limits. For a ramp-limited plan, use the
  site's Tools › Calculator planner.
- Inflow and outflow are the latest reported values. USACE's computed inflow is a 6-hour average and is flagged stale
  after 8 h; pool and outflow are flagged after 3 h.
- Water temperature is not exposed yet.

## Code layout (for a later Worker)
- `tools.js`: transport-agnostic tool list (plain input specs; no npm dependencies).
- `lib/hydro.js`: wires the repo modules.
- `lib/source.js`: data access; the reader is injectable.
- `server.js`: the only file that uses the MCP SDK (stdio).

The front-page chat Worker (`../worker/`) already does: it imports `tools.js` and `lib/source.js` and exposes the same tools to an OpenAI model. Keep `tools.js` and `lib/` free of Node-only globals at load time (no top-level `__dirname`, `process` or `fs`). A remote MCP Worker would import `tools.js`, give `createSource` a fetch-only reader, and register the same tools
over streamable HTTP.
