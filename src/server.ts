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

import * as fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { MoodleClient } from './client/moodle-ws.js';
import { loadConfig, configExists, getConfigPath, redactToken } from './config/loader.js';
import { registerTools } from './tools/index.js';
import { getPackageVersion } from './version.js';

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
    process.stderr.write(`Failed to load configuration: ${redactToken(String(error))}\n`);
    process.exit(1);
  }

  // Create Moodle client
  const client = new MoodleClient({
    baseUrl: config.baseUrl,
    token: config.token,
    timeout: config.timeout,
    rateLimit: config.rateLimit,
    maxFileDownloadBytes: config.maxFileDownloadBytes,
    // Set by the user, never by the agent: root that destDir is confined to
    allowedDownloadDir: process.env.EDISCIPLINAS_DOWNLOAD_DIR || undefined,
  });

  // Create MCP server
  const server = new McpServer({
    name: 'edisciplinas-mcp',
    version: getPackageVersion(),
  });

  // Register tools
  registerTools(server, client);

  // Connect via stdio
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stdin.resume();

  // Graceful shutdown handlers
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stderr.write(`Received ${signal}, shutting down E-Disciplinas MCP server...\n`);
    try {
      await server.close();
    } catch (error) {
      process.stderr.write(`Error closing server: ${redactToken(String(error), config.token)}\n`);
    } finally {
      process.exit(0);
    }
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  process.stderr.write('E-Disciplinas MCP server running\n');

  // Test connection (optional - don't fail if offline)
  try {
    await client.getSiteInfo();
    process.stderr.write('Connected to Moodle\n');
  } catch (error) {
    process.stderr.write(`Warning: Could not verify connection: ${redactToken(String(error), config.token)}\n`);
    // Continue anyway - tools will show proper errors
  }
}

async function main() {
  await startServer();
}

// Handle errors - all to stderr
process.on('uncaughtException', (error) => {
  process.stderr.write(`Uncaught exception: ${redactToken(String(error))}\n`);
  process.exit(1);
});

process.on('unhandledRejection', (error) => {
  process.stderr.write(`Unhandled rejection: ${redactToken(String(error))}\n`);
  process.exit(1);
});

// Run only when executed directly (not when imported), resolving symlinks safely
function isDirectExecution(): boolean {
  const entryPath = process.argv[1];
  if (!entryPath) return false;
  try {
    const resolvedEntry = fs.realpathSync(entryPath);
    const resolvedSelf = fs.realpathSync(fileURLToPath(import.meta.url));
    return resolvedEntry === resolvedSelf;
  } catch {
    return import.meta.url === pathToFileURL(entryPath).href;
  }
}

if (isDirectExecution()) {
  main().catch((error) => {
    process.stderr.write(`Failed to start server: ${redactToken(String(error))}\n`);
    process.exit(1);
  });
}
