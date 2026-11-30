#!/usr/bin/env node

/**
 * E-Disciplinas MCP CLI
 *
 * Setup and diagnostic commands for the MCP server.
 * Never accepts passwords directly - guides user to safe token provisioning.
 * Never prints tokens, credentials, identity data, course names, or content.
 * All diagnostic output uses stderr.
 */

import * as fs from 'node:fs';
import * as readline from 'node:readline';
import { Writable } from 'node:stream';
import {
  saveConfig,
  configExists,
  getRedactedConfig,
  getConfigPath,
  loadConfig,
  redactToken,
} from './config/loader.js';
import { MoodleClient } from './client/moodle-ws.js';
import { startServer } from './server.js';

function log(msg: string) {
  process.stderr.write(msg + '\n');
}

function getPackageVersion(): string {
  try {
    const pkgPath = new URL('../package.json', import.meta.url);
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: string };
    return pkg.version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

function printHelp(): void {
  const version = getPackageVersion();
  process.stdout.write(
    `edisciplinas-mcp v${version}\n\n` +
    'Usage:\n' +
    '  edisciplinas-mcp [command]\n\n' +
    'Commands:\n' +
    '  serve       Start the MCP server over stdio (default when no command is given)\n' +
    '  setup       Configure Moodle Web Services token interactively\n' +
    '  status      Show redacted configuration and test connection\n' +
    '  validate    Validate Moodle Web Services capabilities (read-only)\n\n' +
    'Options:\n' +
    '  -h, --help     Show this help message\n' +
    '  -v, --version  Show version number\n'
  );
}

function createPromptHelper() {
  let muted = false;
  const output = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) {
        process.stderr.write(chunk, encoding);
      }
      callback();
    },
  });

  const rl = readline.createInterface({
    input: process.stdin,
    output,
    terminal: Boolean(process.stdin.isTTY),
  });

  const question = (prompt: string): Promise<string> =>
    new Promise((resolve) => {
      rl.question(prompt, resolve);
    });

  const questionSecret = (prompt: string): Promise<string> => {
    if (!process.stdin.isTTY) {
      return question(prompt);
    }
    return new Promise((resolve) => {
      process.stderr.write(prompt);
      muted = true;
      rl.question('', (answer) => {
        muted = false;
        process.stderr.write('\n');
        resolve(answer);
      });
    });
  };

  const close = () => {
    muted = false;
    rl.close();
  };

  return { question, questionSecret, close };
}

function containsTlsCertificateError(value: string): boolean {
  const normalized = value.replace(/[_-]+/g, ' ');
  return /certificate|self signed|unable to verify|(?:^|\s)(?:cert|tls|ssl)(?:$|\s)/i.test(normalized);
}

function hasTlsCertificateError(error: unknown): boolean {
  const visited = new Set<object>();
  let current: unknown = error;

  while (current) {
    if (typeof current === 'string') {
      return containsTlsCertificateError(current);
    }
    if (typeof current !== 'object' || visited.has(current)) {
      return false;
    }
    visited.add(current);
    const candidate = current as { message?: unknown; code?: unknown; cause?: unknown };
    const details = [candidate.message, candidate.code]
      .filter((value): value is string => typeof value === 'string')
      .join(' ');

    if (containsTlsCertificateError(details)) {
      return true;
    }
    current = candidate.cause;
  }

  return false;
}

async function setupCommand() {
  const { question, questionSecret, close } = createPromptHelper();

  try {
    log('=== E-Disciplinas MCP Setup ===\n');

    log('This will configure your local MCP server connection.');
    if (process.platform === 'win32') {
      log('Your token will be stored under your per-user %APPDATA% directory (protected by Windows user ACLs).');
      log('Note: If you override EDISCIPLINAS_CONFIG, ensure the custom path has restrictive Windows ACLs.\n');
    } else {
      log('Your token will be stored securely with 600 permissions.\n');
    }

    log('To obtain a Moodle Web Services token:');
    log('1. Login to https://edisciplinas.usp.br');
    log('2. Go to: User Menu → Preferences → User account → Security keys');
    log('   OR visit: https://edisciplinas.usp.br/user/managetoken.php');
    log('3. Create a token for "Moodle mobile web service"');
    log('4. Copy the token (32 alphanumeric characters)\n');

    log('Alternative: Use the Moodle mobile app to generate a token.\n');

    const baseUrl = (await question('Base URL [https://edisciplinas.usp.br]: ')).trim() || 'https://edisciplinas.usp.br';
    const token = (await questionSecret('Moodle WS Token (32 chars): ')).trim();

    if (!token || !/^[a-zA-Z0-9]{32}$/.test(token)) {
      log('\nError: Invalid token format. Expected 32 alphanumeric characters.');
      close();
      process.exit(1);
    }

    // Test the connection
    log('\nTesting connection...');
    const client = new MoodleClient({ baseUrl, token });

    try {
      const siteInfo = await client.getSiteInfo();
      log(`✓ Connected to site successfully`);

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
    } catch (error: unknown) {
      log('\n✗ Connection failed');
      const tlsCertificateError = hasTlsCertificateError(error);
      if (tlsCertificateError) {
        log('  Error: TLS certificate validation failed. Check your network and CA configuration.');
      } else if (error instanceof Error && 'code' in error) {
        const code = (error as { code: string }).code;
        log(`  Error code: ${redactToken(String(code), token)}`);
        switch (code) {
          case 'invalidtoken':
            log('  Action: Verify your token at edisciplinas.usp.br/user/managetoken.php');
            log('  Ensure it is for "Moodle mobile web service"');
            break;
          case 'accessexception':
            log('  Action: Token is valid but user lacks web service capability.');
            log('  Contact STI to request Moodle mobile web service access.');
            break;
          case 'requireloginerror':
            log('  Action: Token session issue. Regenerate token and try again.');
            break;
          default:
            log('  See Moodle error code above for diagnosis.');
        }
      } else if (error instanceof Error) {
        const msg = redactToken(error.message, token);
        if (msg.includes('timed out') || msg.includes('TIMEOUT')) {
          log('  Error: Connection timed out. Check network connectivity.');
        } else if (msg.includes('ECONNREFUSED') || msg.includes('ENOTFOUND')) {
          log('  Error: Cannot reach server. Check base URL and network.');
        } else if (msg.includes('HTTP')) {
          log(`  Error: ${msg}`);
        } else {
          log('  Error: Unexpected failure. Check base URL and try again.');
        }
      } else {
        log('  Error: Unexpected failure.');
      }

      // Show actual error detail for TLS and network issues
      if (tlsCertificateError) {
        log('  Hint: If using a corporate proxy with TLS inspection, set NODE_EXTRA_CA_CERTS to the CA bundle path.');
        log('  Example: export NODE_EXTRA_CA_CERTS=/path/to/ca-bundle.pem');
      }

      const saveAnyway = await question('\nSave configuration anyway? (y/N): ');
      if (saveAnyway.toLowerCase() !== 'y') {
        close();
        process.exit(1);
      }
    }

    // Save configuration
    try {
      saveConfig({ baseUrl, token });
      log(`\n✓ Configuration saved to: ${getConfigPath()}`);
      log('\nYou can now use the MCP server with your preferred client.');
      log('\nMCP client configuration example:');
      log(JSON.stringify({
        mcpServers: {
          edisciplinas: {
            command: 'npx',
            args: ['edisciplinas-mcp'],
          }
        }
      }, null, 2));
    } catch {
      log('\n✗ Failed to save configuration');
      close();
      process.exit(1);
    }
  } finally {
    close();
  }
}

async function statusCommand() {
  log('=== E-Disciplinas MCP Status ===\n');

  if (!configExists()) {
    log('✗ Configuration not found');
    log(`  Expected at: ${getConfigPath()}`);
    log('\nRun: npx edisciplinas-mcp setup');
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
  } catch {
    log('✗ Connection failed');
  }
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
    process.exit(1);
  }

  const results: Record<string, unknown> = {};
  let loadedToken: string | undefined;

  try {
    const config = loadConfig();
    loadedToken = config.token;
    const client = new MoodleClient(config);

    // Test 1: Token + site info
    try {
      const siteInfo = await client.getSiteInfo();
      results.tokenValid = true;
      results.functionCount = siteInfo.functions?.length ?? 0;

      const functions = siteInfo.functions?.map(f => f.name) ?? [];
      results.hasCourseContents = functions.includes('core_course_get_contents');
      results.hasPages = functions.includes('mod_page_get_pages_by_courses');
      results.hasResources = functions.includes('mod_resource_get_resources_by_courses');
      results.hasLabels = functions.includes('mod_label_get_labels_by_courses');
      results.hasCourseSearch = functions.includes('core_course_search_courses');
      results.hasCalendar =
        functions.includes('core_calendar_get_action_events_by_timesort') ||
        functions.includes('core_calendar_get_calendar_upcoming_view');
      results.hasAssignments = functions.includes('mod_assign_get_assignments');
      results.hasForums = functions.includes('mod_forum_get_forums_by_courses');
      results.hasGrades =
        functions.includes('gradereport_user_get_grade_items') ||
        functions.includes('gradereport_overview_get_course_grades');
    } catch (err: any) {
      results.tokenValid = false;
      results.tokenError = err?.code || 'unknown';
      log(JSON.stringify(results, null, 2));
      process.exit(1);
    }

    // Test 2: List courses (reused by Tests 3-5)
    let firstCourseId: number | undefined;
    try {
      const courseList = await client.getEnrolledCourses('inprogress', 5, 0);
      results.courseCount = courseList.courses.length;
      results.courseListOk = true;
      firstCourseId = courseList.courses[0]?.id;
    } catch (err: any) {
      results.courseListOk = false;
      results.courseListError = err?.code || 'unknown';
    }

    // Test 3: Course sections (only if we have courses)
    if (results.courseListOk && firstCourseId !== undefined) {
      try {
        const sections = await client.getCourseContents(firstCourseId);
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
      } catch (err: any) {
        results.sectionContentsOk = false;
        results.sectionContentsError = err?.code || 'unknown';
      }
    }

    // Test 4: Page content (only if page modules exist)
    if (firstCourseId !== undefined && results.moduleTypes && (results.moduleTypes as string[]).includes('page')) {
      try {
        const pages = await client.getPagesByCourses([firstCourseId]);
        results.pageCount = pages.pages.length;
        results.pageContentOk = true;
      } catch (err: any) {
        results.pageContentOk = false;
        results.pageContentError = err?.code || 'unknown';
      }
    }

    // Test 5: Labels (if available)
    if (firstCourseId !== undefined && results.hasLabels) {
      try {
        const labels = await client.getLabelsByCourses([firstCourseId]);
        results.labelCount = labels.labels.length;
        results.labelContentOk = true;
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
    results.error = redactToken(err?.message || 'unknown', loadedToken);
    log(JSON.stringify(results, null, 2));
    process.exit(1);
  }
}

async function main() {
  const command = process.argv[2];

  switch (command) {
    case undefined:
    case 'serve':
      await startServer();
      break;
    case 'setup':
      await setupCommand();
      break;
    case 'status':
      await statusCommand();
      break;
    case 'validate':
      await validateCommand();
      break;
    case '--help':
    case '-h':
    case 'help':
      printHelp();
      break;
    case '--version':
    case '-v':
      process.stdout.write(`${getPackageVersion()}\n`);
      break;
    default:
      log(`Unknown command: ${redactToken(command)}`);
      log('Run "edisciplinas-mcp --help" for usage information.');
      process.exit(1);
  }
}

main().catch((error) => {
  log('Error: ' + redactToken(String(error)));
  process.exit(1);
});
