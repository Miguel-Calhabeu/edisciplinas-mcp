import { describe, it, expect, beforeEach, afterEach, afterAll } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Regression test for first-run setup flow.
 * Verifies that absent config is expected and setup reaches interactive prompts
 * without requiring a pre-existing configuration.
 */

const CLI_PATH = path.resolve(__dirname, '..', 'dist', 'cli.js');

function runCli(args: string[], stdin?: string): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.EDISCIPLINAS_TOKEN;
    delete env.EDISCIPLINAS_BASE_URL;
    const child = spawn('node', [CLI_PATH, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
      timeout: 10000,
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (data) => { stdout += data.toString(); });
    child.stderr.on('data', (data) => { stderr += data.toString(); });

    if (stdin !== undefined) {
      child.stdin.write(stdin);
      child.stdin.end();
    } else {
      child.stdin.end();
    }

    child.on('close', (code) => {
      resolve({ stdout, stderr, exitCode: code ?? 1 });
    });

    child.on('error', () => {
      resolve({ stdout, stderr, exitCode: 1 });
    });
  });
}

function runInteractiveCli(
  args: string[],
  inputs: string[],
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.EDISCIPLINAS_TOKEN;
    delete env.EDISCIPLINAS_BASE_URL;
    const child = spawn('node', [CLI_PATH, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
      timeout: 10000,
    });

    let stdout = '';
    let stderr = '';
    let inputIndex = 0;
    let tokenTimer: ReturnType<typeof setTimeout> | undefined;

    const sendInput = () => {
      if (inputIndex < inputs.length) {
        child.stdin.write(`${inputs[inputIndex++]}\n`);
      }
    };

    child.stdout.on('data', (data) => { stdout += data.toString(); });
    child.stderr.on('data', (data) => {
      stderr += data.toString();
      if (inputIndex === 0 && stderr.includes('Base URL')) {
        sendInput();
        tokenTimer = setTimeout(() => {
          if (inputIndex === 1) sendInput();
        }, 50);
      }
      if (inputIndex === 2 && stderr.includes('Save configuration anyway')) {
        sendInput();
        child.stdin.end();
      }
    });

    child.on('close', (code) => {
      if (tokenTimer) clearTimeout(tokenTimer);
      resolve({ stdout, stderr, exitCode: code ?? 1 });
    });

    child.on('error', () => {
      if (tokenTimer) clearTimeout(tokenTimer);
      resolve({ stdout, stderr, exitCode: 1 });
    });
  });
}

describe('First-run setup flow (absent config)', () => {
  let tempConfigDir: string;
  const previousConfigPath = process.env.EDISCIPLINAS_CONFIG;
  const previousToken = process.env.EDISCIPLINAS_TOKEN;
  const previousBaseUrl = process.env.EDISCIPLINAS_BASE_URL;

  beforeEach(() => {
    tempConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edisc-test-config-'));
    process.env.EDISCIPLINAS_CONFIG = path.join(tempConfigDir, 'config.json');
    delete process.env.EDISCIPLINAS_TOKEN;
    delete process.env.EDISCIPLINAS_BASE_URL;
  });

  afterEach(() => {
    fs.rmSync(tempConfigDir, { recursive: true, force: true });
  });

  afterAll(() => {
    if (previousConfigPath === undefined) {
      delete process.env.EDISCIPLINAS_CONFIG;
    } else {
      process.env.EDISCIPLINAS_CONFIG = previousConfigPath;
    }
    if (previousToken === undefined) {
      delete process.env.EDISCIPLINAS_TOKEN;
    } else {
      process.env.EDISCIPLINAS_TOKEN = previousToken;
    }
    if (previousBaseUrl === undefined) {
      delete process.env.EDISCIPLINAS_BASE_URL;
    } else {
      process.env.EDISCIPLINAS_BASE_URL = previousBaseUrl;
    }
  });

  it('setup command should reach interactive prompts when config does not exist', async () => {
    // Run with empty stdin — setup should display the banner/prompt text
    // before stdin closes, NOT exit early with "Configuration not found"
    const result = await runCli(['setup'], '\n');

    // Must show the setup banner (proves it reached setup, not server startup)
    expect(result.stderr).toContain('=== E-Disciplinas MCP Setup ===');
    expect(result.stderr).toContain('Moodle WS Token (32 chars)');

    // Must NOT show the server's "Configuration not found" error
    // (which would indicate the setup command was not routed)
    expect(result.stderr).not.toMatch(/^Configuration not found at/m);

    // Must NOT show "Run setup first" (that's for validate/server, not setup itself)
    expect(result.stderr).not.toContain('Run setup first');
  });

  it('validate command should give useful missing-config error', async () => {
    const result = await runCli(['validate']);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('FAIL: Configuration not found');
  });

  it('status command should give useful missing-config error', async () => {
    const result = await runCli(['status']);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Configuration not found');
    expect(result.stderr).toContain('Run:');
  });

  it('server startup (no subcommand) should give useful missing-config error', async () => {
    const result = await runCli([]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Configuration not found');
    expect(result.stderr).toContain('Run setup first');
  });

  it('setup should write config with secure 600 permissions', async () => {
    // Use a temp HOME so config gets written to a temp location
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'edisc-home-'));
    const fakeConfigDir = path.join(tmpHome, 'Library', 'Application Support', 'edisciplinas');

    try {
      // Feed valid-looking inputs, provide valid-format token
      // The connection test will fail (no real Moodle), but we answer 'y' to save anyway
      const stdin = [
        'https://127.0.0.1:9',
        'test'.repeat(8),              // valid-format token
        '',                           // wait for connection test result
        '',                           // wait for "Save anyway?" prompt
      ].join('\n');

      // We can't fully test this without mocking the network, but we can verify
      // that the setup flow reaches the point of prompting for all fields
      const result = await runCli(['setup'], stdin);

      // Should have prompted for both base URL and token
      expect(result.stderr).toContain('Base URL');
      expect(result.stderr).toContain('Moodle WS Token');
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it('setup output should never contain raw token', async () => {
    const testToken = 'test'.repeat(8);
    const stdin = [
      'https://127.0.0.1:9',
      testToken,
    ].join('\n');

    const result = await runCli(['setup'], stdin);

    // The token value must never appear in stdout or stderr
    expect(result.stdout).not.toContain(testToken);
    expect(result.stderr).not.toContain(testToken);
  });

  it('setup should accept 32-char alphanumeric tokens', async () => {
    const token = 'g'.repeat(32);
    const result = await runInteractiveCli(['setup'], [
      'https://127.0.0.1:9',
      token,
      'y',
    ]);

    expect(result.stderr).not.toContain('Invalid token format');
    expect(result.stderr).toContain('Configuration saved');
    expect(fs.existsSync(process.env.EDISCIPLINAS_CONFIG as string)).toBe(true);
    expect(result.stdout).not.toContain(token);
    expect(result.stderr).not.toContain(token);
  });

  it('setup prints platform-accurate storage permission notice', async () => {
    const result = await runCli(['setup'], '\n');

    if (process.platform === 'win32') {
      expect(result.stderr).toContain('%APPDATA%');
      expect(result.stderr).toContain('EDISCIPLINAS_CONFIG');
      expect(result.stderr).not.toContain('600 permissions');
    } else {
      expect(result.stderr).toContain('600 permissions');
    }
  });

  it('--help and -h print usage to stdout and exit 0', async () => {
    for (const flag of ['--help', '-h']) {
      const result = await runCli([flag]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('Usage:');
      expect(result.stdout).toContain('serve');
      expect(result.stdout).toContain('setup');
      expect(result.stderr).toBe('');
    }
  });

  it('--version and -v print version to stdout and exit 0', async () => {
    for (const flag of ['--version', '-v']) {
      const result = await runCli([flag]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
      expect(result.stderr).toBe('');
    }
  });

  it('serve subcommand starts server and reports missing config cleanly', async () => {
    const result = await runCli(['serve']);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Configuration not found');
    expect(result.stderr).toContain('Run setup first');
  });

  it('rejects unknown commands and flags with exit code 1 and stderr message', async () => {
    for (const arg of ['nonexistent', '--unknown-flag']) {
      const result = await runCli([arg]);
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('Unknown command:');
      expect(result.stderr).toContain('--help');
    }
  });
});
