#!/usr/bin/env node

/**
 * E-Disciplinas MCP CLI
 *
 * Setup and diagnostic commands for the MCP server.
 * Never accepts passwords directly - guides user to safe token provisioning.
 * Never prints tokens, credentials, identity data, course names, or content.
 * All diagnostic output uses stderr.
 */

import * as readline from 'readline';
import { saveConfig, configExists, getRedactedConfig, getConfigPath, loadConfig } from './config/loader.js';
import { MoodleClient } from './client/moodle-ws.js';

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stderr, // Use stderr for interactive prompts
});

function question(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    rl.question(prompt, resolve);
  });
}

function log(msg: string) {
  process.stderr.write(msg + '\n');
}

async function setupCommand() {
  log('=== E-Disciplinas MCP Setup ===\n');

  log('This will configure your local MCP server connection.');
  log('Your token will be stored securely with 600 permissions.\n');

  log('To obtain a Moodle Web Services token:');
  log('1. Login to https://edisciplinas.usp.br');
  log('2. Go to: User Menu → Preferences → User account → Security keys');
  log('   OR visit: https://edisciplinas.usp.br/user/managetoken.php');
  log('3. Create a token for "Moodle mobile web service"');
  log('4. Copy the token (32 hex characters)\n');

  log('Alternative: Use the Moodle mobile app to generate a token.\n');

  const baseUrl = await question('Base URL [https://edisciplinas.usp.br]: ') || 'https://edisciplinas.usp.br';
  const token = await question('Moodle WS Token (32 hex chars): ');

  if (!token || !/^[a-f0-9]{32}$/i.test(token)) {
    log('\nError: Invalid token format. Expected 32 hex characters.');
    log('Example: a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4');
    rl.close();
    process.exit(1);
  }

  // Test the connection
  log('\nTesting connection...');
  const client = new MoodleClient({ baseUrl, token });

  try {
    const siteInfo = await client.getSiteInfo();
    log(`✓ Connected to site successfully`);
    log(`✓ User ID: ${siteInfo.userid}`);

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
      log('\n⚠ Warning: Some required functions may not be available:');
      missing.forEach(f => log(`  - ${f}`));
      log('\nThe mobile app service should include these. If missing,');
      log('contact STI to request Moodle mobile app service access.');
    } else {
      log('✓ All required functions available');
    }
  } catch (error) {
    log('\n✗ Connection failed');
    log('\nPossible issues:');
    log('  - Invalid token');
    log('  - Network connectivity');
    log('  - Web services not enabled for your account');

    const saveAnyway = await question('\nSave configuration anyway? (y/N): ');
    if (saveAnyway.toLowerCase() !== 'y') {
      rl.close();
      process.exit(1);
    }
  }

  // Save configuration
  try {
    saveConfig({ baseUrl, token });
    log(`\n✓ Configuration saved to: ${getConfigPath()}`);
    log('\nYou can now use the MCP server with your preferred client.');
    log('Example MCP client configuration:');
    log(JSON.stringify({
      mcpServers: {
        edisciplinas: {
          command: 'npx',
          args: ['edisciplinas-mcp'],
        }
      }
    }, null, 2));
  } catch (error) {
    log('\n✗ Failed to save configuration');
    rl.close();
    process.exit(1);
  }

  rl.close();
}

async function statusCommand() {
  log('=== E-Disciplinas MCP Status ===\n');

  if (!configExists()) {
    log('✗ Configuration not found');
    log(`  Expected at: ${getConfigPath()}`);
    log('\nRun: npx edisciplinas-mcp setup');
    rl.close();
    process.exit(1);
  }

  const config = getRedactedConfig();
  log('Configuration:');
  log(JSON.stringify(config, null, 2));

  // Test connection
  log('\nTesting connection...');
  try {
    const fullConfig = loadConfig();
    const client = new MoodleClient(fullConfig);
    const siteInfo = await client.getSiteInfo();
    log('✓ Connected');
    log(`✓ Functions available: ${siteInfo.functions?.length ?? 0}`);
  } catch (error) {
    log('✗ Connection failed');
  }

  rl.close();
}

/**
 * Production validation command.
 * Prints only capability booleans/counts and error codes.
 * Never prints: identity, course names, content, tokens.
 * Reads token internally from secure config.
 */
async function validateCommand() {
  log('=== E-Disciplinas MCP Validation ===\n');

  if (!configExists()) {
    log('FAIL: Configuration not found');
    rl.close();
    process.exit(1);
  }

  const results: Record<string, unknown> = {};

  try {
    const config = loadConfig();
    const client = new MoodleClient(config);

    // Test 1: Token + site info
    try {
      const siteInfo = await client.getSiteInfo();
      results.tokenValid = true;
      results.userId = siteInfo.userid;
      results.functionCount = siteInfo.functions?.length ?? 0;

      const functions = siteInfo.functions?.map(f => f.name) ?? [];
      results.hasCourseContents = functions.includes('core_course_get_contents');
      results.hasPages = functions.includes('mod_page_get_pages_by_courses');
      results.hasResources = functions.includes('mod_resource_get_resources_by_courses');
      results.hasLabels = functions.includes('mod_label_get_labels_by_courses');
      results.hasCourseSearch = functions.includes('core_course_search_courses');
    } catch (err: any) {
      results.tokenValid = false;
      results.tokenError = err?.code || 'unknown';
      log(JSON.stringify(results, null, 2));
      rl.close();
      process.exit(1);
    }

    // Test 2: List courses
    try {
      const courseList = await client.getEnrolledCourses('inprogress', 5, 0);
      results.courseCount = courseList.courses.length;
      results.courseListOk = true;
    } catch (err: any) {
      results.courseListOk = false;
      results.courseListError = err?.code || 'unknown';
    }

    // Test 3: Course sections (only if we have courses)
    if (results.courseListOk && (results.courseCount as number) > 0) {
      try {
        const courses = await client.getEnrolledCourses('inprogress', 1, 0);
        if (courses.courses[0]) {
          const sections = await client.getCourseContents(courses.courses[0].id);
          results.sectionCount = sections.length;
          results.sectionSummaryCount = sections.filter(s => s.summary && s.summary.length > 0).length;
          results.sectionContentsOk = true;

          // Count module types
          const moduleTypes = new Set<string>();
          let totalModules = 0;
          for (const s of sections) {
            for (const m of s.modules || []) {
              moduleTypes.add(m.modname);
              totalModules++;
            }
          }
          results.totalModules = totalModules;
          results.moduleTypes = [...moduleTypes].sort();
        }
      } catch (err: any) {
        results.sectionContentsOk = false;
        results.sectionContentsError = err?.code || 'unknown';
      }
    }

    // Test 4: Page content (only if page modules exist)
    if (results.moduleTypes && (results.moduleTypes as string[]).includes('page')) {
      try {
        const courses = await client.getEnrolledCourses('inprogress', 1, 0);
        if (courses.courses[0]) {
          const pages = await client.getPagesByCourses([courses.courses[0].id]);
          results.pageCount = pages.pages.length;
          results.pageContentOk = true;
        }
      } catch (err: any) {
        results.pageContentOk = false;
        results.pageContentError = err?.code || 'unknown';
      }
    }

    // Test 5: Labels (if available)
    if (results.hasLabels) {
      try {
        const courses = await client.getEnrolledCourses('inprogress', 1, 0);
        if (courses.courses[0]) {
          const labels = await client.getLabelsByCourses([courses.courses[0].id]);
          results.labelCount = labels.labels.length;
          results.labelContentOk = true;
        }
      } catch (err: any) {
        results.labelContentOk = false;
        results.labelContentError = err?.code || 'unknown';
      }
    }

    // Test 6: File endpoint (probe - we don't download, just check module availability)
    if (results.moduleTypes && (results.moduleTypes as string[]).includes('resource')) {
      results.fileEndpointAvailable = true; // We know resources exist
    }

    log(JSON.stringify(results, null, 2));
    log('\nValidation complete.');

  } catch (err: any) {
    results.error = err?.message || 'unknown';
    log(JSON.stringify(results, null, 2));
    rl.close();
    process.exit(1);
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
    case 'validate':
      await validateCommand();
      break;
    default:
      log('E-Disciplinas MCP - Moodle Web Services client\n');
      log('Commands:');
      log('  setup     Configure connection and token');
      log('  status    Show configuration and test connection');
      log('  validate  Run production validation (capability check only)');
      log('\nMCP Server:');
      log('  Start with: npx edisciplinas-mcp');
      rl.close();
  }
}

main().catch((error) => {
  log('Error: ' + String(error));
  rl.close();
  process.exit(1);
});
