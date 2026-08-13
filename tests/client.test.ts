import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { MoodleClient, MoodleError, MoodleAuthError, MoodleTimeoutError } from '../src/client/moodle-ws.js';

// Mock fetch
const mockFetch: any = jest.fn();
(global as any).fetch = mockFetch;

describe('MoodleClient', () => {
  let client: MoodleClient;
  const mockToken = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4';
  const mockBaseUrl = 'https://edisciplinas.usp.br';

  beforeEach(() => {
    client = new MoodleClient({
      baseUrl: mockBaseUrl,
      token: mockToken,
      timeout: 5000,
      rateLimit: 0, // Disable rate limiting for tests
    });
    mockFetch.mockClear();
  });

  describe('getSiteInfo', () => {
    it('should return site info on success', async () => {
      const mockResponse = {
        userid: 12345,
        username: 'testuser',
        fullname: 'Test User',
        firstname: 'Test',
        lastname: 'User',
        email: 'test@example.com',
        lang: 'pt_br',
        siteurl: mockBaseUrl,
        functions: [
          { name: 'core_course_get_contents', version: '2024042300' },
        ],
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      });

      const result = await client.getSiteInfo();
      expect(result.userid).toBe(12345);
      expect(result.username).toBe('testuser');
    });

    it('should throw MoodleAuthError on invalid token', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          errorcode: 'invalidtoken',
          message: 'Token inválido - token não encontrado',
        }),
      });

      await expect(client.getSiteInfo()).rejects.toThrow(MoodleAuthError);
    });

    it('should throw on HTTP error', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
      });

      await expect(client.getSiteInfo()).rejects.toThrow('HTTP 500');
    });
  });

  describe('getEnrolledCourses', () => {
    it('should return courses', async () => {
      const mockCourses = [
        {
          id: 100,
          shortname: 'MAC0110',
          fullname: 'Introdução à Computação',
          visible: 1,
          format: 'topics',
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          courses: mockCourses,
          nextoffset: null,
        }),
      });

      const result = await client.getEnrolledCourses('inprogress', 10, 0);
      expect(result.courses).toHaveLength(1);
      expect(result.courses[0].shortname).toBe('MAC0110');
    });
  });

  describe('getCourseContents', () => {
    it('should return course sections', async () => {
      const mockSections = [
        {
          id: 1,
          course: 100,
          section: 0,
          name: 'Geral',
          visible: 1,
          modules: [
            {
              id: 501,
              name: 'Plano de Ensino',
              instance: 1,
              contextid: 200,
              modicon: 'icon',
              modname: 'resource',
              modplural: 'Files',
              visible: 1,
              uservisible: true,
              contents: [
                {
                  type: 'file',
                  filename: 'plano.pdf',
                  filepath: '/',
                  filesize: 1024,
                  fileurl: 'https://edisciplinas.usp.br/webservice/pluginfile.php/123/resource/content/1/plano.pdf',
                  timemodified: 1700000000,
                  mimetype: 'application/pdf',
                },
              ],
            },
          ],
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockSections,
      });

      const result = await client.getCourseContents(100);
      expect(result).toHaveLength(1);
      expect(result[0].modules).toHaveLength(1);
    });
  });

  describe('security', () => {
    it('should redact token in error messages', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          errorcode: 'invalidtoken',
          message: `Invalid token ${mockToken}`,
        }),
      });

      try {
        await client.getSiteInfo();
        fail('Should have thrown');
      } catch (error) {
        if (error instanceof Error) {
          expect(error.message).not.toContain(mockToken);
          expect(error.message).toContain('[REDACTED');
        }
      }
    });

    it('should return safe token info without exposing token', () => {
      const info = client.getTokenInfo();
      expect(info.configured).toBe(true);
      expect(info.valid).toBe(true);
      // Ensure no token value leaks
      const serialized = JSON.stringify(info);
      expect(serialized).not.toContain(mockToken);
    });
  });

  describe('timeout', () => {
    it('should timeout on slow requests', async () => {
      mockFetch.mockImplementationOnce((_url: string, options: any) => 
        new Promise((_resolve, reject) => {
          const signal = options?.signal;
          if (signal) {
            if (signal.aborted) {
              const error = new Error('The operation was aborted');
              error.name = 'AbortError';
              reject(error);
              return;
            }
            signal.addEventListener('abort', () => {
              const error = new Error('The operation was aborted');
              error.name = 'AbortError';
              reject(error);
            }, { once: true });
          }
          // Don't resolve - let the timeout trigger
        })
      );

      const fastClient = new MoodleClient({
        baseUrl: mockBaseUrl,
        token: mockToken,
        timeout: 100,
        rateLimit: 0,
      });

      await expect(fastClient.getSiteInfo()).rejects.toThrow(MoodleTimeoutError);
    }, 15000);
  });
});
