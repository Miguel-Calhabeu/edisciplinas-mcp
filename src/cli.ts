#!/usr/bin/env node

/**
 * E-Disciplinas MCP CLI
 * 
 * Setup and diagnostic commands for the MCP server.
 * Never accepts passwords directly - guides user to safe token provisioning.
 */

import * as readline from 'readline';
import { saveConfig, configExists, getRedactedConfig, getConfigPath } from './config/loader.js';
import { MoodleClient } from './client/moodle-ws.js';

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

function question(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    rl.question(prompt, resolve);
  });
}

async function setupCommand() {
  console.log('=== E-Disciplinas MCP Setup ===\n');
  
  console.log('This will configure your local MCP server connection.');
  console.log('Your token will be stored securely with 600 permissions.\n');

  console.log('To obtain a Moodle Web Services token:');
  console.log('1. Login to https://edisciplinas.usp.br');
  console.log('2. Go to: User Menu → Preferences → User account → Security keys');
  console.log('   OR visit: https://edisciplinas.usp.br/user/managetoken.php');
  console.log('3. Create a token for "Moodle mobile web service"');
  console.log('4. Copy the token (32 hex characters)\n');

  console.log('Alternative: Use the Moodle mobile app to generate a token.\n');

  const baseUrl = await question('Base URL [https://edisciplinas.usp.br]: ') || 'https://edisciplinas.usp.br';
  const token = await question('Moodle WS Token (32 hex chars): ');

  if (!token || !/^[a-f0-9]{32}$/i.test(token)) {
    console.error('\nError: Invalid token format. Expected 32 hex characters.');
    console.error('Example: a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4');
    rl.close();
    process.exit(1);
  }

  // Test the connection
  console.log('\nTesting connection...');
  const client = new MoodleClient({ baseUrl, token });
  
  try {
    const siteInfo = await client.getSiteInfo();
    console.log(`✓ Connected as: ${siteInfo.username} (${siteInfo.fullname})`);
    console.log(`✓ Site: ${siteInfo.siteurl}`);
    
    // Check capabilities
    const functions = siteInfo.functions?.map(f => f.name) ?? [];
    const requiredFunctions = [
      'core_course_get_enrolled_courses_by_timeline_classification',
      'core_course_get_contents',
      'mod_page_get_pages_by_courses',
      'mod_resource_get_resources_by_courses',
    ];
    
    const missing = requiredFunctions.filter(f => !functions.includes(f));
    if (missing.length > 0) {
      console.log('\n⚠ Warning: Some required functions may not be available:');
      missing.forEach(f => console.log(`  - ${f}`));
      console.log('\nThe mobile app service should include these. If missing,');
      console.log('contact STI to request Moodle mobile app service access.');
    } else {
      console.log('✓ All required functions available');
    }
  } catch (error) {
    console.error('\n✗ Connection failed:', error);
    console.error('\nPossible issues:');
    console.error('  - Invalid token');
    console.error('  - Network connectivity');
    console.error('  - Web services not enabled for your account');
    
    const saveAnyway = await question('\nSave configuration anyway? (y/N): ');
    if (saveAnyway.toLowerCase() !== 'y') {
      rl.close();
      process.exit(1);
    }
  }

  // Save configuration
  try {
    saveConfig({ baseUrl, token });
    console.log(`\n✓ Configuration saved to: ${getConfigPath()}`);
    console.log('\nYou can now use the MCP server with your preferred client.');
    console.log('Example MCP client configuration:');
    console.log(JSON.stringify({
      mcpServers: {
        edisciplinas: {
          command: 'npx',
          args: ['edisciplinas-mcp'],
        }
      }
    }, null, 2));
  } catch (error) {
    console.error('\n✗ Failed to save configuration:', error);
    rl.close();
    process.exit(1);
  }

  rl.close();
}

async function statusCommand() {
  console.log('=== E-Disciplinas MCP Status ===\n');
  
  if (!configExists()) {
    console.log('✗ Configuration not found');
    console.log(`  Expected at: ${getConfigPath()}`);
    console.log('\nRun: npx edisciplinas-mcp setup');
    rl.close();
    process.exit(1);
  }

  const config = getRedactedConfig();
  console.log('Configuration:');
  console.log(JSON.stringify(config, null, 2));

  // Test connection
  console.log('\nTesting connection...');
  try {
    const fullConfig = (await import('./config/loader.js')).loadConfig();
    const client = new MoodleClient(fullConfig);
    const siteInfo = await client.getSiteInfo();
    console.log(`✓ Connected as: ${siteInfo.username}`);
    console.log(`✓ Functions available: ${siteInfo.functions?.length ?? 0}`);
  } catch (error) {
    console.log('✗ Connection failed:', error);
  }

  rl.close();
}

async function main() {
  const command = process.argv[2];

  switch (command) {
    case 'setup':
      await setupCommand();
      break;
    case 'status':
      await statusCommand();
      break;
    default:
      console.log('E-Disciplinas MCP - Moodle Web Services client\n');
      console.log('Commands:');
      console.log('  setup   Configure connection and token');
      console.log('  status  Show configuration and test connection');
      console.log('\nMCP Server:');
      console.log('  Start with: npx edisciplinas-mcp');
      rl.close();
  }
}

main().catch((error) => {
  console.error('Error:', error);
  rl.close();
  process.exit(1);
});
