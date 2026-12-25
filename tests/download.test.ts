import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { MoodleClient, MoodleDownloadError, MoodleTimeoutError } from '../src/client/moodle-ws.js';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

// Mock fetch
const mockFetch: any = jest.fn();
(global as any).fetch = mockFetch;

const PLUGINFILE_BASE = 'https://edisciplinas.usp.br/webservice/pluginfile.php/123/mod_resource/content/1';

describe('File Download', () => {
  let client: MoodleClient;
  let tmpDir: string;
  const mockToken = 'test'.repeat(8);
  const mockBaseUrl = 'https://edisciplinas.usp.br';

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edisc-test-'));
    client = new MoodleClient({
      baseUrl: mockBaseUrl,
      token: mockToken,
      timeout: 5000,
      rateLimit: 0,
      maxFileDownloadBytes: 1024, // 1KB for tests
      allowedDownloadDir: tmpDir,
    });
    mockFetch.mockReset();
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
      url: `${PLUGINFILE_BASE}/file.pdf`,
      headers: {
        get: (name: string) => {
          if (name === 'content-length') return '999999'; // > 1024 limit
          return null;
        },
      },
      body: {
        getReader: () => ({
          read: async () => ({ done: true, value: undefined }),
          cancel: jest.fn(async () => {}),
        }),
        cancel: jest.fn(async () => {}),
      },
    });

    await expect(
      client.downloadFile(`${PLUGINFILE_BASE}/file.pdf`, tmpDir)
    ).rejects.toThrow('too large');
  });

  it('should reject oversized files during streaming, cancel reader once, and unlink partial file', async () => {
    const encoder = new TextEncoder();
    const bigChunk = encoder.encode('x'.repeat(2000)); // > 1024 limit
    const cancelMock = jest.fn(async () => {});

    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: `${PLUGINFILE_BASE}/oversized.bin`,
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
            cancel: cancelMock,
          };
        },
      },
    });

    await expect(
      client.downloadFile(`${PLUGINFILE_BASE}/oversized.bin`, tmpDir)
    ).rejects.toThrow('exceeded size limit');
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(tmpDir)).toEqual([]);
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
          cancel: jest.fn(async () => {}),
        }),
        cancel: jest.fn(async () => {}),
      },
    });

    await expect(
      client.downloadFile(`${PLUGINFILE_BASE}/file.pdf`, tmpDir)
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
      client.downloadFile(`${PLUGINFILE_BASE}/file.pdf`, tmpDir)
    ).rejects.toThrow(/disallowed host or origin/);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toContain(`token=${mockToken}`);
  });

  it('should prevent path traversal in filenames', async () => {
    const encoder = new TextEncoder();

    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: `${PLUGINFILE_BASE}/safe.txt`,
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
            cancel: jest.fn(async () => {}),
          };
        },
      },
    });

    // The filename should be sanitized to remove traversal components
    const result = await client.downloadFile(
      `${PLUGINFILE_BASE}/safe.txt`,
      tmpDir
    );
    expect(result.filepath).toContain(fs.realpathSync(tmpDir));
    expect(result.filename).not.toContain('..');

    // URL-level traversal escaping /webservice/pluginfile.php/ is rejected upfront
    await expect(
      client.downloadFile('https://edisciplinas.usp.br/webservice/pluginfile.php/123/../../../etc/passwd', tmpDir)
    ).rejects.toThrow(MoodleDownloadError);
  });

  it('should protect Windows device names and trailing characters', async () => {
    const encoder = new TextEncoder();

    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: `${PLUGINFILE_BASE}/file`,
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
            cancel: jest.fn(async () => {}),
          };
        },
      },
    });

    const result = await client.downloadFile(`${PLUGINFILE_BASE}/file`, tmpDir);
    expect(result.filename.toLowerCase()).not.toMatch(/^(?:con|prn|aux|nul|clock\$|com[1-9]|lpt[1-9])(?:\.|$)/);
    expect(result.filename).not.toMatch(/[ .]$/);
  });

  it('should not expose token in errors', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
      url: `${PLUGINFILE_BASE}/file.pdf`,
      headers: { get: () => null },
      body: null,
    });

    try {
      await client.downloadFile(`${PLUGINFILE_BASE}/file.pdf`, tmpDir);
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
      await client.downloadFile(`${PLUGINFILE_BASE}/file.pdf`, tmpDir);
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
      url: `${PLUGINFILE_BASE}/test.pdf`,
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
            cancel: jest.fn(async () => {}),
          };
        },
      },
    });

    const result = await client.downloadFile(
      `${PLUGINFILE_BASE}/test.pdf`,
      tmpDir
    );

    // Should have appended suffix to avoid overwrite
    expect(result.filename).not.toBe('test.pdf');
    expect(result.filename).toContain('test');
    expect(result.filename).toContain('.pdf');
    // Original file still exists
    expect(fs.readFileSync(path.join(tmpDir, 'test.pdf'), 'utf-8')).toBe('existing');
  });

  it('should reject non-pluginfile paths on the same origin', async () => {
    await expect(
      client.downloadFile('https://edisciplinas.usp.br/file.pdf', tmpDir)
    ).rejects.toThrow(MoodleDownloadError);
    await expect(
      client.downloadFile('https://edisciplinas.usp.br/login/index.php', tmpDir)
    ).rejects.toThrow(MoodleDownloadError);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('should accept /pluginfile.php/ and /tokenpluginfile.php/ paths', async () => {
    const encoder = new TextEncoder();
    for (const filePath of [
      'https://edisciplinas.usp.br/pluginfile.php/123/mod_resource/content/1/a.txt',
      'https://edisciplinas.usp.br/tokenpluginfile.php/abc/123/mod_resource/content/1/b.txt',
    ]) {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        url: filePath,
        headers: { get: () => null },
        body: {
          getReader: () => {
            let sent = false;
            return {
              read: async () => {
                if (sent) return { done: true, value: undefined };
                sent = true;
                return { done: false, value: encoder.encode('ok') };
              },
              cancel: jest.fn(async () => {}),
            };
          },
        },
      });
      const res = await client.downloadFile(filePath);
      expect(res.size).toBe(2);
    }
  });

  it('should reject destDir outside allowedDownloadDir and allow subdirectories inside it', async () => {
    await expect(
      client.downloadFile(`${PLUGINFILE_BASE}/file.pdf`, os.tmpdir())
    ).rejects.toThrow(MoodleDownloadError);

    await expect(
      client.downloadFile(`${PLUGINFILE_BASE}/file.pdf`, path.join(tmpDir, '..'))
    ).rejects.toThrow(MoodleDownloadError);

    await expect(
      client.downloadFile(`${PLUGINFILE_BASE}/file.pdf`, '../escape')
    ).rejects.toThrow(MoodleDownloadError);

    const encoder = new TextEncoder();
    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: `${PLUGINFILE_BASE}/nested.txt`,
      headers: { get: () => null },
      body: {
        getReader: () => {
          let sent = false;
          return {
            read: async () => {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: encoder.encode('nested') };
            },
            cancel: jest.fn(async () => {}),
          };
        },
      },
    });

    const subDir = path.join(tmpDir, 'week1', 'slides');
    const result = await client.downloadFile(`${PLUGINFILE_BASE}/nested.txt`, subDir);
    expect(result.filepath).toBe(path.join(fs.realpathSync(subDir), 'nested.txt'));
    expect(fs.readFileSync(result.filepath, 'utf-8')).toBe('nested');
  });

  it('should prefer RFC 5987 filename*= over filename= and handle literal % without URIError', async () => {
    const encoder = new TextEncoder();

    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: `${PLUGINFILE_BASE}/doc.pdf`,
      headers: {
        get: (name: string) => name === 'content-disposition'
          ? 'attachment; filename="fallback.pdf"; filename*=UTF-8\'\'Relat%C3%B3rio%20Final.pdf'
          : null,
      },
      body: {
        getReader: () => {
          let sent = false;
          return {
            read: async () => {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: encoder.encode('pdf') };
            },
            cancel: jest.fn(async () => {}),
          };
        },
      },
    });

    const r1 = await client.downloadFile(`${PLUGINFILE_BASE}/doc.pdf`, tmpDir);
    expect(r1.filename).toBe('Relatório Final.pdf');

    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: `${PLUGINFILE_BASE}/nota.pdf`,
      headers: {
        get: (name: string) => name === 'content-disposition'
          ? 'attachment; filename="Nota_100%.pdf"'
          : null,
      },
      body: {
        getReader: () => {
          let sent = false;
          return {
            read: async () => {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: encoder.encode('nota') };
            },
            cancel: jest.fn(async () => {}),
          };
        },
      },
    });

    const r2 = await client.downloadFile(`${PLUGINFILE_BASE}/nota.pdf`, tmpDir);
    expect(r2.filename).toBe('Nota_100%.pdf');
  });

  it('should cap filename length to <= 200 even when extension is >= 200 chars', async () => {
    const encoder = new TextEncoder();
    const longExtName = `a.${'x'.repeat(250)}`;

    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: `${PLUGINFILE_BASE}/file.bin`,
      headers: { get: () => null },
      body: {
        getReader: () => {
          let sent = false;
          return {
            read: async () => {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: encoder.encode('data') };
            },
            cancel: jest.fn(async () => {}),
          };
        },
      },
    });

    const res = await client.downloadFile(`${PLUGINFILE_BASE}/file.bin`, tmpDir, longExtName);
    expect(res.filename.length).toBeLessThanOrEqual(200);
  });

  it('should time out mid-stream and unlink partial file', async () => {
    const encoder = new TextEncoder();
    const cancelMock = jest.fn(async () => {});

    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: `${PLUGINFILE_BASE}/slow.bin`,
      headers: { get: () => null },
      body: {
        getReader: () => {
          let callCount = 0;
          return {
            read: () => {
              callCount++;
              if (callCount === 1) {
                return Promise.resolve({ done: false, value: encoder.encode('partial') });
              }
              // Second chunk stalls forever
              return new Promise(() => {});
            },
            cancel: cancelMock,
          };
        },
      },
    });

    const fastDownloadClient = new MoodleClient({
      baseUrl: mockBaseUrl,
      token: mockToken,
      timeout: 80,
      rateLimit: 0,
      maxFileDownloadBytes: 1024,
      allowedDownloadDir: tmpDir,
    });

    await expect(
      fastDownloadClient.downloadFile(`${PLUGINFILE_BASE}/slow.bin`, tmpDir)
    ).rejects.toThrow(MoodleTimeoutError);
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(tmpDir)).toEqual([]);
  }, 10000);

  it('should throw MoodleDownloadError when filename collision limit (1000) is reached', async () => {
    fs.writeFileSync(path.join(tmpDir, 'dup.txt'), '0');
    for (let i = 1; i < 1000; i++) {
      fs.writeFileSync(path.join(tmpDir, `dup_${i}.txt`), String(i));
    }

    mockFetch.mockResolvedValueOnce({
      ok: true,
      url: `${PLUGINFILE_BASE}/dup.txt`,
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: async () => ({ done: true, value: undefined }),
          cancel: jest.fn(async () => {}),
        }),
        cancel: jest.fn(async () => {}),
      },
    });

    await expect(
      client.downloadFile(`${PLUGINFILE_BASE}/dup.txt`, tmpDir)
    ).rejects.toThrow(/Too many filename collisions/);
    // Ensure dup_999.txt was NOT overwritten
    expect(fs.readFileSync(path.join(tmpDir, 'dup_999.txt'), 'utf-8')).toBe('999');
  });
});
