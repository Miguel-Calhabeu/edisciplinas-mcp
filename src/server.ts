#!/usr/bin/env node

/**
 * E-Disciplinas MCP Server
 * 
 * Local MCP server for reading E-Disciplinas course content
 * via Moodle Web Services API.
 * 
 * Security: Token never exposed in logs or model output.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { MoodleClient } from './client/moodle-ws.js';
import { loadConfig, configExists, getConfigPath } from './config/loader.js';
import { registerTools } from './tools/index.js';

async function main() {
  // Check if config exists
  if (!configExists()) {
    console.error(`Configuration not found at ${getConfigPath()}`);
    console.error('Run setup first:');
    console.error('  npx edisciplinas-mcp setup');
    process.exit(1);
  }

  // Load configuration
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    console.error('Failed to load configuration:', error);
    process.exit(1);
  }

  // Create Moodle client
  const client = new MoodleClient({
    baseUrl: config.baseUrl,
    token: config.token,
    timeout: config.timeout,
    connectTimeout: config.connectTimeout,
    rateLimit: config.rateLimit,
  });

  // Test connection (optional - don't fail if offline)
  try {
    const siteInfo = await client.getSiteInfo();
    console.error(`Connected to ${siteInfo.siteurl} as ${siteInfo.username}`);
  } catch (error) {
    console.error('Warning: Could not verify connection:', error);
    // Continue anyway - tools will show proper errors
  }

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

  console.error('E-Disciplinas MCP server running');
}

// Handle errors
process.on('uncaughtException', (error) => {
  console.error('Uncaught exception:', error);
  process.exit(1);
});

process.on('unhandledRejection', (error) => {
  console.error('Unhandled rejection:', error);
  process.exit(1);
});

// Run
main().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});
