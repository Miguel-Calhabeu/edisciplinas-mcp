import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { MoodleClient, MoodleDownloadError } from '../src/client/moodle-ws.js';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

// Mock fetch
const mockFetch: any = jest.fn();
(global as any).fetch = mockFetch;

describe('File Download', () => {
  let client: MoodleClient;
  let tmpDir: string;
  const mockToken = 'test'.repeat(8);
  const mockBaseUrl = 'https://edisciplinas.usp.br';

  beforeEach(() => {
    client = new MoodleClient({
      baseUrl: mockBaseUrl,
      token: mockToken,
      timeout: 5000,
      rateLimit: 0,
      maxFileDownloadBytes: 1024, // 1KB for tests
    });
    mockFetch.mockClear();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edisc-test-'));
  });

  afterEach(() => {
    // Clean up temp dir
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('should download file successfully', async () => {
    const fileContent = 'Hello, this is a test file.';
    const encoder = new TextEncoder();

    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: 'https://edisciplinas.usp.br/webservice/pluginfile.php/123/content/file.pdf',
      headers: {
        get: (name: string) => {
          if (name === 'content-length') return String(fileContent.length);
          if (name === 'content-type') return 'application/pdf';
          if (name === 'content-disposition') return 'attachment; filename="test.pdf"';
          return null;
        },
      },
      body: {
        getReader: () => {
          const chunks = [encoder.encode(fileContent)];
          let i = 0;
          return {
            read: async () => {
              if (i < chunks.length) {
                return { done: false, value: chunks[i++] };
              }
              return { done: true, value: undefined };
            },
            cancel: jest.fn(),
          };
        },
      },
    });

    const result = await client.downloadFile(
      'https://edisciplinas.usp.br/webservice/pluginfile.php/123/content/file.pdf',
      tmpDir
    );

    expect(result.filename).toBe('test.pdf');
    expect(result.filepath).toContain(tmpDir);
    expect(result.size).toBe(fileContent.length);
    expect(fs.readFileSync(result.filepath, 'utf-8')).toBe(fileContent);
  });

  it('should reject off-origin URLs', async () => {
    await expect(
      client.downloadFile('https://evil.com/file.pdf', tmpDir)
    ).rejects.toThrow(MoodleDownloadError);
  });

  it('should reject URLs with credentials', async () => {
    const credentialedUrl = ['https://user', ':pass@edisciplinas.usp.br/file.pdf'].join('');
    await expect(
      client.downloadFile(credentialedUrl, tmpDir)
    ).rejects.toThrow(MoodleDownloadError);
  });

  it('should reject HTTP (non-HTTPS) URLs', async () => {
    await expect(
      client.downloadFile('http://edisciplinas.usp.br/file.pdf', tmpDir)
    ).rejects.toThrow(MoodleDownloadError);
  });

  it('should reject oversized files via content-length', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: 'https://edisciplinas.usp.br/file.pdf',
      headers: {
        get: (name: string) => {
          if (name === 'content-length') return '999999'; // > 1024 limit
          return null;
        },
      },
      body: {
        getReader: () => ({
          read: async () => ({ done: true, value: undefined }),
          cancel: jest.fn(),
        }),
      },
    });

    await expect(
      client.downloadFile('https://edisciplinas.usp.br/file.pdf', tmpDir)
    ).rejects.toThrow('too large');
  });

  it('should reject oversized files during streaming', async () => {
    const encoder = new TextEncoder();
    const bigChunk = encoder.encode('x'.repeat(2000)); // > 1024 limit

    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: 'https://edisciplinas.usp.br/file.pdf',
      headers: {
        get: (name: string) => {
          if (name === 'content-type') return 'application/octet-stream';
          return null; // No content-length header
        },
      },
      body: {
        getReader: () => {
          let sent = false;
          return {
            read: async () => {
              if (!sent) {
                sent = true;
                return { done: false, value: bigChunk };
              }
              return { done: true, value: undefined };
            },
            cancel: jest.fn(),
          };
        },
      },
    });

    await expect(
      client.downloadFile('https://edisciplinas.usp.br/file.pdf', tmpDir)
    ).rejects.toThrow('exceeded size limit');
  });

  it('should reject redirects to off-origin hosts', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: 'https://evil.com/steal',
      headers: {
        get: () => null,
      },
      body: {
        getReader: () => ({
          read: async () => ({ done: true, value: undefined }),
          cancel: jest.fn(),
        }),
      },
    });

    await expect(
      client.downloadFile('https://edisciplinas.usp.br/file.pdf', tmpDir)
    ).rejects.toThrow('disallowed host');
  });

  it('should not forward download tokens across redirects', async () => {
    mockFetch.mockResolvedValueOnce({
      status: 307,
      headers: {
        get: (name: string) => name.toLowerCase() === 'location' ? 'https://evil.example/steal' : null,
      },
    });

    await expect(
      client.downloadFile('https://edisciplinas.usp.br/file.pdf', tmpDir)
    ).rejects.toThrow(/disallowed host or origin/);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toContain(`token=${mockToken}`);
  });

  it('should prevent path traversal in filenames', async () => {
    const encoder = new TextEncoder();

    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: 'https://edisciplinas.usp.br/webservice/pluginfile.php/123/../../../etc/passwd',
      headers: {
        get: (name: string) => {
          if (name === 'content-type') return 'text/plain';
          if (name === 'content-disposition') return 'attachment; filename="../../../../etc/passwd"';
          return null;
        },
      },
      body: {
        getReader: () => {
          const chunks = [encoder.encode('safe content')];
          let i = 0;
          return {
            read: async () => {
              if (i < chunks.length) {
                return { done: false, value: chunks[i++] };
              }
              return { done: true, value: undefined };
            },
            cancel: jest.fn(),
          };
        },
      },
    });

    // The filename should be sanitized to remove traversal components
    const result = await client.downloadFile(
      'https://edisciplinas.usp.br/webservice/pluginfile.php/123/../../../etc/passwd',
      tmpDir
    );
    expect(result.filepath).toContain(tmpDir);
    expect(result.filename).not.toContain('..');
  });

  it('should protect Windows device names and trailing characters', async () => {
    const encoder = new TextEncoder();

    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: 'https://edisciplinas.usp.br/file',
      headers: {
        get: (name: string) => name === 'content-disposition' ? 'attachment; filename="CON.txt. "' : null,
      },
      body: {
        getReader: () => {
          let sent = false;
          return {
            read: async () => {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: encoder.encode('safe content') };
            },
            cancel: jest.fn(),
          };
        },
      },
    });

    const result = await client.downloadFile('https://edisciplinas.usp.br/file', tmpDir);
    expect(result.filename.toLowerCase()).not.toMatch(/^(?:con|prn|aux|nul|clock\$|com[1-9]|lpt[1-9])(?:\.|$)/);
    expect(result.filename).not.toMatch(/[ .]$/);
  });

  it('should not expose token in errors', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
      url: 'https://edisciplinas.usp.br/file.pdf',
      headers: { get: () => null },
      body: null,
    });

    try {
      await client.downloadFile('https://edisciplinas.usp.br/file.pdf', tmpDir);
      fail('Should have thrown');
    } catch (error) {
      if (error instanceof Error) {
        expect(error.message).not.toContain(mockToken);
      }
    }
  });

  it('should handle network failure gracefully', async () => {
    mockFetch.mockRejectedValueOnce(new Error(`ECONNREFUSED ${mockToken}`));

    try {
      await client.downloadFile('https://edisciplinas.usp.br/file.pdf', tmpDir);
      fail('Should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(MoodleDownloadError);
      expect((error as Error).message).toContain('Network error');
      expect((error as Error).message).not.toContain(mockToken);
    }
  });

  it('should not overwrite existing files', async () => {
    const encoder = new TextEncoder();

    // Create a file that would conflict
    fs.writeFileSync(path.join(tmpDir, 'test.pdf'), 'existing');

    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: 'https://edisciplinas.usp.br/test.pdf',
      headers: {
        get: (name: string) => {
          if (name === 'content-type') return 'application/pdf';
          if (name === 'content-disposition') return 'attachment; filename="test.pdf"';
          return null;
        },
      },
      body: {
        getReader: () => {
          const chunks = [encoder.encode('new content')];
          let i = 0;
          return {
            read: async () => {
              if (i < chunks.length) {
                return { done: false, value: chunks[i++] };
              }
              return { done: true, value: undefined };
            },
            cancel: jest.fn(),
          };
        },
      },
    });

    const result = await client.downloadFile(
      'https://edisciplinas.usp.br/test.pdf',
      tmpDir
    );

    // Should have appended suffix to avoid overwrite
    expect(result.filename).not.toBe('test.pdf');
    expect(result.filename).toContain('test');
    expect(result.filename).toContain('.pdf');
    // Original file still exists
    expect(fs.readFileSync(path.join(tmpDir, 'test.pdf'), 'utf-8')).toBe('existing');
  });
});
