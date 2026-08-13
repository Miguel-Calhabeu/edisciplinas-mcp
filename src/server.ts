#!/usr/bin/env node

/**
 * E-Disciplinas MCP Server
 *
 * Local MCP server for reading E-Disciplinas course content
 * via Moodle Web Services API.
 *
 * Security: Token never exposed in logs, diagnostics, or model output.
 * All diagnostic output uses stderr; stdout is reserved for MCP protocol.
 */

import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { MoodleClient } from './client/moodle-ws.js';
import { loadConfig, configExists, getConfigPath } from './config/loader.js';
import { registerTools } from './tools/index.js';

export async function startServer(): Promise<void> {
  // Check if config exists
  if (!configExists()) {
    process.stderr.write(`Configuration not found at ${getConfigPath()}\n`);
    process.stderr.write('Run setup first:\n');
    process.stderr.write('  npx edisciplinas-mcp setup\n');
    process.exit(1);
  }

  // Load configuration
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    process.stderr.write(`Failed to load configuration: ${error}\n`);
    process.exit(1);
  }

  // Create Moodle client
  const client = new MoodleClient({
    baseUrl: config.baseUrl,
    token: config.token,
    timeout: config.timeout,
    rateLimit: config.rateLimit,
    maxFileDownloadBytes: config.maxFileDownloadBytes,
  });

  // Create MCP server
  const server = new McpServer({
    name: 'edisciplinas-mcp',
    version: '1.0.0',
  });

  // Register tools
  registerTools(server, client);

  // Connect via stdio
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // The CLI readline interface is closed before server startup, which pauses
  // stdin. Resume it only after the MCP transport is listening so early host
  // messages remain buffered until the server is ready to consume them.
  process.stdin.resume();

  process.stderr.write('E-Disciplinas MCP server running\n');

  // Test connection (optional - don't fail if offline)
  try {
    await client.getSiteInfo();
    process.stderr.write('Connected to Moodle\n');
  } catch (error) {
    process.stderr.write(`Warning: Could not verify connection: ${error}\n`);
    // Continue anyway - tools will show proper errors
  }
}

async function main() {
  await startServer();
}

// Handle errors - all to stderr
process.on('uncaughtException', (error) => {
  process.stderr.write(`Uncaught exception: ${error}\n`);
  process.exit(1);
});

process.on('unhandledRejection', (error) => {
  process.stderr.write(`Unhandled rejection: ${error}\n`);
  process.exit(1);
});

// Run only when executed directly (not when imported)
const isDirectExecution = process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  main().catch((error) => {
    process.stderr.write(`Failed to start server: ${error}\n`);
    process.exit(1);
  });
}
