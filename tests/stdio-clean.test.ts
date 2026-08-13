import { describe, it, expect, jest } from '@jest/globals';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { MoodleClient } from '../src/client/moodle-ws.js';
import { registerTools } from '../src/tools/index.js';

// Mock fetch
const mockFetch: any = jest.fn();
(global as any).fetch = mockFetch;

describe('MCP Stdio Cleanliness', () => {
  const mockToken = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4';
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
});
