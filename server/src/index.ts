#!/usr/bin/env node
/**
 * jlceda-std-mcp: MCP server for EasyEDA Standard edition.
 * stdio (MCP) <-> local WebSocket <-> bridge extension inside the editor.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { startWsBridge, WS_PATH } from './ws-bridge.js';
import { registerTools } from './tools.js';

async function main() {
	await startWsBridge();

	const server = new McpServer(
		{ name: 'jlceda-std-mcp', version: '0.4.0' },
		{
			instructions:
				`Tools control a LIVE EasyEDA STANDARD edition editor via a WebSocket bridge (${WS_PATH}). ` +
				`Standard edition has no per-primitive write APIs: read with get_design_source, transform the JSON, ` +
				`write back with apply_design_source. Verify connectivity first with get_connection_status.`
		}
	);
	registerTools(server);

	const transport = new StdioServerTransport();
	await server.connect(transport);
	console.error('[mcp] jlceda-std-mcp ready on stdio');
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
