#!/usr/bin/env node
'use strict';
/*
 * Willamette Hydro MCP server over stdio.
 *   node mcp/server.js            (after: cd mcp && npm install)
 * Tools are defined in tools.js; this file only adapts them to the MCP SDK. Logs go to stderr (stdout is the
 * protocol channel).
 */
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const { TOOLS, call, asText, createContext } = require('./tools.js');
const { createSource } = require('./lib/source.js');
const pkg = require('./package.json');

function zodShape(input) {
  const shape = {};
  Object.keys(input).forEach((k) => {
    const s = input[k];
    let t = s.enum ? z.enum(s.enum) : s.type === 'number' ? z.number() : s.type === 'boolean' ? z.boolean() : z.string();
    if (s.description) t = t.describe(s.description);
    shape[k] = s.optional ? t.optional() : t;
  });
  return shape;
}

async function main() {
  const source = createSource();
  const ctx = createContext(source);
  const server = new McpServer({ name: 'willamette-hydro', version: pkg.version }, {
    instructions: 'Willamette Hydro: live status, targets, drawdown / fill arithmetic, rain outlook, river gauges, travel times and the suggested schedule for USACE reservoirs in Oregon: the 13 Willamette Valley projects (HCR LOP DEX FAL GPR FOS DET BCL CGR BLU FRN COT DOR; the default basin) and the Rogue (LOS Lost Creek, APP Applegate; pass basin: rogue or a Rogue project). Times are given in UTC ISO and Pacific. All values are provisional and not official; say so when relaying them.'
  });
  TOOLS.forEach((t) => {
    server.registerTool(t.name, { title: t.title, description: t.description, inputSchema: zodShape(t.input) }, async (args) => {
      try {
        const r = await call(t.name, args || {}, ctx);
        return { content: [{ type: 'text', text: asText(r) }] };
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: 'Error: ' + (e && e.message ? e.message : String(e)) }] };
      }
    });
  });
  await server.connect(new StdioServerTransport());
  process.stderr.write('willamette-hydro MCP ' + pkg.version + ' ready (' + TOOLS.length + ' tools, data: ' + source.mode + ' ' + (source.mode === 'remote' ? source.base : 'checkout') + ')\n');
}

main().catch((e) => { process.stderr.write('willamette-hydro MCP failed: ' + (e && e.stack || e) + '\n'); process.exit(1); });
