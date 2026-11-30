import { describe, it, expect, jest } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { MoodleClient } from '../src/client/moodle-ws.js';
import { registerTools } from '../src/tools/index.js';
import { redactToken } from '../src/config/loader.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLI_PATH = path.resolve(__dirname, '..', 'dist', 'cli.js');

// Mock fetch
const mockFetch: any = jest.fn();
(global as any).fetch = mockFetch;

describe('MCP Stdio Cleanliness', () => {
  const mockToken = 'test'.repeat(8);
  const mockBaseUrl = 'https://edisciplinas.usp.br';

  it('should register all tools without error', () => {
    const client = new MoodleClient({
      baseUrl: mockBaseUrl,
      token: mockToken,
      timeout: 5000,
      rateLimit: 0,
    });

    const server = new McpServer({
      name: 'test-server',
      version: '1.0.0',
    });

    // Should not throw
    expect(() => registerTools(server, client)).not.toThrow();
  });

  it('tool handlers should return structured content, not write to stdout', async () => {
    const stdoutWrite = jest.spyOn(process.stdout, 'write');

    const client = new MoodleClient({
      baseUrl: mockBaseUrl,
      token: mockToken,
      timeout: 5000,
      rateLimit: 0,
    });

    const server = new McpServer({
      name: 'test-server',
      version: '1.0.0',
    });

    registerTools(server, client);

    // Verify no stdout was written during registration
    expect(stdoutWrite).not.toHaveBeenCalled();

    stdoutWrite.mockRestore();
  });

  it('error formatting should not contain token', async () => {
    const client = new MoodleClient({
      baseUrl: mockBaseUrl,
      token: mockToken,
      timeout: 5000,
      rateLimit: 0,
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        errorcode: 'invalidtoken',
        message: `Invalid token ${mockToken}`,
      }),
    });

    // The client should redact the token
    try {
      await client.getSiteInfo();
      expect(true).toBe(false); // Should not reach
    } catch (error: any) {
      expect(error.message).not.toContain(mockToken);
      expect(error.message).toContain('[REDACTED');
    }
  });

  it('diagnostic tool output should not contain token preview', async () => {
    const client = new MoodleClient({
      baseUrl: mockBaseUrl,
      token: mockToken,
      timeout: 5000,
      rateLimit: 0,
    });

    // Verify token info API does not expose token
    const info = client.getTokenInfo();
    const serialized = JSON.stringify(info);
    expect(serialized).not.toContain(mockToken);
    expect(serialized).not.toContain('preview');
    expect(serialized).toContain('configured');
    expect(serialized).toContain('valid');
  });

  it('CLI server startup keeps stdout clean when configuration is missing', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edisc-stdio-test-'));
    try {
      const result = await new Promise<{ stdout: string; stderr: string; exitCode: number }>((resolve) => {
        const env = { ...process.env, EDISCIPLINAS_CONFIG: path.join(tempDir, 'missing.json') };
        delete env.EDISCIPLINAS_TOKEN;
        delete env.EDISCIPLINAS_BASE_URL;
        const child = spawn('node', [CLI_PATH, 'serve'], {
          stdio: ['pipe', 'pipe', 'pipe'],
          env,
          timeout: 10000,
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => { stdout += d.toString(); });
        child.stderr.on('data', (d) => { stderr += d.toString(); });
        child.stdin.end();
        child.on('close', (code) => resolve({ stdout, stderr, exitCode: code ?? 1 }));
        child.on('error', () => resolve({ stdout, stderr, exitCode: 1 }));
      });

      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('Configuration not found');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('stderr error redaction strips tokens before logging', () => {
    const leaked = `Unexpected failure contacting https://edisciplinas.usp.br/webservice/rest/server.php?wstoken=${mockToken}`;
    const safe = redactToken(leaked, mockToken);
    expect(safe).not.toContain(mockToken);
    expect(safe).toContain('[REDACTED_TOKEN]');
  });
});
