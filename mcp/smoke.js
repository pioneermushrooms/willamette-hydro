'use strict';
/*
 * Protocol smoke test: starts server.js over stdio with the MCP SDK client, lists the tools and calls a few.
 *   cd mcp && npm install && node smoke.js        (HYDRO_DATA=local by default here: no network needed)
 */
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

(async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, 'server.js')], env: Object.assign({}, process.env, { HYDRO_DATA: process.env.HYDRO_DATA || 'local' }), stderr: 'inherit' });
  const client = new Client({ name: 'smoke', version: '0' });
  await client.connect(transport);
  const { tools } = await client.listTools();
  console.log(tools.length + ' tools: ' + tools.map((t) => t.name).join(', '));
  let bad = tools.length === 12 ? 0 : 1;
  for (const [name, args] of [['get_reservoir_status', { project: 'Detroit' }], ['required_outflow', { project: 'GPR', target: 'rule', hours: 72 }], ['get_rain_outlook', { area: 'McKenzie' }], ['required_outflow', { project: 'GPR' }]]) {
    const r = await client.callTool({ name, arguments: args });
    const text = r.content && r.content[0] && r.content[0].text || '';
    console.log('\n> ' + name + ' ' + JSON.stringify(args) + (r.isError ? ' [error]' : '') + '\n' + text.split('\n\n')[0]);
    if (name === 'required_outflow' && !args.hours ? !r.isError : r.isError || text.indexOf('not official') < 0) bad++;
  }
  await client.close();
  console.log(bad ? '\nSMOKE FAILED' : '\nsmoke ok');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
