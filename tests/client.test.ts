import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { MoodleClient, MoodleError, MoodleAuthError, MoodleTimeoutError } from '../src/client/moodle-ws.js';

// Mock fetch
const mockFetch: any = jest.fn();
(global as any).fetch = mockFetch;

describe('MoodleClient', () => {
  let client: MoodleClient;
  const mockToken = 'test'.repeat(8);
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

    it('should accept production-shaped response without email field', async () => {
      // Real Moodle 4.2 core_webservice_get_site_info does NOT return email.
      // This fixture matches the authoritative Moodle return contract.
      const productionResponse = {
        sitename: 'E-Disciplinas',
        siteurl: 'https://edisciplinas.usp.br',
        username: 'student123',
        firstname: 'Maria',
        lastname: 'Silva',
        fullname: 'Maria Silva',
        lang: 'pt_br',
        userid: 98765,
        userpictureurl: 'https://edisciplinas.usp.br/theme/image.php/boost/core/1700000000/u/f2',
        siteid: 1,
        downloadfiles: 1,
        uploadfiles: 0,
        release: '4.2.3 (Build: 20240115)',
        version: '2023100900',
        functions: [
          { name: 'core_webservice_get_site_info', version: '2024042300' },
          { name: 'core_course_get_enrolled_courses_by_timeline_classification', version: '2024042300' },
          { name: 'core_course_get_contents', version: '2024042300' },
          { name: 'mod_page_get_pages_by_courses', version: '2024042300' },
          { name: 'mod_resource_get_resources_by_courses', version: '2024042300' },
          { name: 'mod_label_get_labels_by_courses', version: '2024042300' },
          { name: 'core_course_search_courses', version: '2024042300' },
        ],
        usercanmanageownfiles: true,
        userhomepage: 1,
        userissiteadmin: false,
        theme: 'boost',
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => productionResponse,
      });

      const result = await client.getSiteInfo();
      expect(result.userid).toBe(98765);
      expect(result.username).toBe('student123');
      expect(result.email).toBeUndefined();
      expect(result.functions).toBeDefined();
      expect(result.functions!.length).toBe(7);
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

    it('should accept boolean visible from production Moodle', async () => {
      // Real E-Disciplinas returns visible as boolean, not int.
      // Schema must accept both and normalize to number.
      const mockCourses = [
        {
          id: 200,
          shortname: 'MAC0110',
          fullname: 'Introdução à Computação',
          visible: true,
          format: 'topics',
        },
        {
          id: 201,
          shortname: 'MAP3121',
          fullname: 'Métodos Matemáticos',
          visible: false,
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
      expect(result.courses).toHaveLength(2);
      // Schema accepts both boolean and number; values pass through as-is.
      // Tools normalize to boolean via toBool().
      expect(result.courses[0].visible).toBe(true);
      expect(result.courses[1].visible).toBe(false);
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

    it('should accept boolean visible in sections and modules', async () => {
      // Production Moodle returns visible as boolean for sections/modules too.
      const mockSections = [
        {
          id: 1,
          course: 100,
          section: 0,
          name: 'Geral',
          visible: true,
          modules: [
            {
              id: 501,
              name: 'Plano de Ensino',
              instance: 1,
              contextid: 200,
              modicon: 'icon',
              modname: 'resource',
              modplural: 'Files',
              visible: true,
              visibleoncoursepage: true,
              uservisible: true,
              contents: [],
            },
            {
              id: 502,
              name: 'Avisos',
              instance: 2,
              contextid: 201,
              modicon: 'icon',
              modname: 'forum',
              modplural: 'Forums',
              visible: false,
              visibleoncoursepage: false,
              uservisible: false,
              contents: [],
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
      // Schema accepts both boolean and number; values pass through as-is.
      expect(result[0].visible).toBe(true);
      expect(result[0].modules![0].visible).toBe(true);
      expect(result[0].modules![0].visibleoncoursepage).toBe(true);
      expect(result[0].modules![1].visible).toBe(false);
      expect(result[0].modules![1].visibleoncoursepage).toBe(false);
    });

    it('should accept production-shaped sections with omitted course field', async () => {
      // Real Moodle core_course_get_contents omits `course` from section objects.
      const mockSections = [
        {
          id: 1,
          // course omitted - production does not return it
          section: 0,
          name: 'Geral',
          visible: 1,
          modules: [],
        },
        {
          id: 2,
          // course omitted
          section: 1,
          name: 'Semana 1',
          visible: true,
          modules: [],
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockSections,
      });

      const result = await client.getCourseContents(100);
      expect(result).toHaveLength(2);
      expect(result[0].course).toBeUndefined();
      expect(result[1].course).toBeUndefined();
    });

    it('should accept null afterlink in modules', async () => {
      // Production returns afterlink: null for some modules.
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
              name: 'Avisos',
              instance: 1,
              contextid: 200,
              modicon: 'icon',
              modname: 'forum',
              modplural: 'Forums',
              visible: 1,
              uservisible: true,
              afterlink: null,
              contents: [],
            },
          ],
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockSections,
      });

      const result = await client.getCourseContents(100);
      expect(result[0].modules![0].afterlink).toBeNull();
    });

    it('should accept null content metadata fields', async () => {
      // Production returns null for filepath, timecreated, sortorder, userid, author, license.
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
              name: 'Plano',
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
                  filepath: null,
                  filesize: 1024,
                  fileurl: 'https://edisciplinas.usp.br/webservice/pluginfile.php/123/resource/content/1/plano.pdf',
                  timecreated: null,
                  timemodified: 1700000000,
                  sortorder: null,
                  mimetype: 'application/pdf',
                  userid: null,
                  author: null,
                  license: null,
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
      const contents = result[0].modules![0].contents!;
      expect(contents).toHaveLength(1);
      expect(contents[0].filepath).toBeNull();
      expect(contents[0].timecreated).toBeNull();
      expect(contents[0].sortorder).toBeNull();
      expect(contents[0].userid).toBeNull();
      expect(contents[0].author).toBeNull();
      expect(contents[0].license).toBeNull();
      // Non-null fields should still work
      expect(contents[0].filename).toBe('plano.pdf');
      expect(contents[0].timemodified).toBe(1700000000);
    });
  });

  describe('security', () => {
    it('should reject insecure or credential-bearing base URLs', () => {
      expect(() => new MoodleClient({
        baseUrl: 'http://edisciplinas.usp.br',
        token: mockToken,
      })).toThrow(/HTTPS/);
      expect(() => new MoodleClient({
        baseUrl: ['https://user', ':password@edisciplinas.usp.br'].join(''),
        token: mockToken,
      })).toThrow(/credentials/);
    });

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

    it('should not forward credentials across redirects', async () => {
      mockFetch.mockResolvedValueOnce({
        status: 307,
        headers: {
          get: (name: string) => name.toLowerCase() === 'location' ? 'https://evil.example/steal' : null,
        },
      });

      await expect(client.getSiteInfo()).rejects.toThrow(/disallowed host or origin/);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0]).toBe(`${mockBaseUrl}/webservice/rest/server.php`);
    });

    it('should preserve fetch POST redirect semantics', async () => {
      mockFetch
        .mockResolvedValueOnce({
          status: 302,
          headers: {
            get: (name: string) => name.toLowerCase() === 'location'
              ? `${mockBaseUrl}/webservice/rest/server.php`
              : null,
          },
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            userid: 1,
            username: 'student',
            fullname: 'Student',
            firstname: 'Student',
            lastname: 'User',
            lang: 'pt_br',
            siteurl: mockBaseUrl,
          }),
        });

      await client.getSiteInfo();

      expect(mockFetch.mock.calls[1][1]).toEqual(expect.objectContaining({
        method: 'GET',
        body: undefined,
      }));
    });

    it('should redact tokens containing regular expression characters', async () => {
      const specialTokenClient = new MoodleClient({
        baseUrl: mockBaseUrl,
        token: '(',
        timeout: 5000,
        rateLimit: 0,
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          errorcode: 'invalidtoken',
          message: 'Invalid token (',
        }),
      });

      await expect(specialTokenClient.getSiteInfo()).rejects.toThrow('[REDACTED]');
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

  describe('error code mapping', () => {
    it('should expose invalidtoken code for setup error handler', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          errorcode: 'invalidtoken',
          message: 'Invalid token - token not found',
        }),
      });

      try {
        await client.getSiteInfo();
        fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(MoodleAuthError);
        expect((error as MoodleAuthError).code).toBe('invalidtoken');
      }
    });

    it('should expose accessexception code for setup error handler', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          errorcode: 'accessexception',
          message: 'Access control exception',
        }),
      });

      try {
        await client.getSiteInfo();
        fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(MoodleAuthError);
        expect((error as MoodleAuthError).code).toBe('accessexception');
      }
    });

    it('should expose requireloginerror code for setup error handler', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          errorcode: 'requireloginerror',
          message: 'Login required',
        }),
      });

      try {
        await client.getSiteInfo();
        fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(MoodleAuthError);
        expect((error as MoodleAuthError).code).toBe('requireloginerror');
      }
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
        maxRetries: 0,
        rateLimit: 0,
      });

      await expect(fastClient.getSiteInfo()).rejects.toThrow(MoodleTimeoutError);
    }, 15000);

    it('should time out if response.json() hangs past timeout', async () => {
      mockFetch.mockImplementationOnce((_url: string, options: any) => Promise.resolve({
        ok: true,
        json: () => new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            const error = new Error('The operation was aborted');
            error.name = 'AbortError';
            reject(error);
          }, { once: true });
        }),
      }));

      const fastClient = new MoodleClient({
        baseUrl: mockBaseUrl,
        token: mockToken,
        timeout: 80,
        maxRetries: 0,
        rateLimit: 0,
      });

      await expect(fastClient.getSiteInfo()).rejects.toThrow(MoodleTimeoutError);
    }, 10000);
  });

  describe('getPagesByCourses', () => {
    it('should accept boolean visible in pages', async () => {
      const mockPages = {
        pages: [
          {
            id: 1,
            coursemodule: 100,
            course: 50,
            name: 'Intro Page',
            visible: true,
            content: '<p>Hello</p>',
          },
          {
            id: 2,
            coursemodule: 101,
            course: 50,
            name: 'Hidden Page',
            visible: false,
            content: '<p>Secret</p>',
          },
        ],
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockPages,
      });

      const result = await client.getPagesByCourses([50]);
      expect(result.pages).toHaveLength(2);
      expect(result.pages[0].visible).toBe(true);
      expect(result.pages[1].visible).toBe(false);
    });
  });

  describe('getResourcesByCourses', () => {
    it('should accept boolean visible in resources', async () => {
      const mockResources = {
        resources: [
          {
            id: 1,
            coursemodule: 200,
            course: 50,
            name: 'Syllabus',
            visible: true,
          },
        ],
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResources,
      });

      const result = await client.getResourcesByCourses([50]);
      expect(result.resources).toHaveLength(1);
      expect(result.resources[0].visible).toBe(true);
    });
  });

  describe('getLabelsByCourses', () => {
    it('should accept boolean visible in labels', async () => {
      const mockLabels = {
        labels: [
          {
            id: 1,
            coursemodule: 300,
            course: 50,
            name: 'Welcome',
            intro: '<p>Welcome!</p>',
            visible: false,
          },
        ],
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockLabels,
      });

      const result = await client.getLabelsByCourses([50]);
      expect(result.labels).toHaveLength(1);
      expect(result.labels[0].visible).toBe(false);
    });
  });

  describe('pagination', () => {
    it('should accept nextoffset from API', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          courses: [{ id: 1, shortname: 'C1', fullname: 'Course 1', visible: 1 }],
          nextoffset: 1,
        }),
      });

      const result = await client.getEnrolledCourses('inprogress', 50, 0);
      expect(result.nextoffset).toBe(1);
    });

    it('should accept null nextoffset when no more results', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          courses: [{ id: 1, shortname: 'C1', fullname: 'Course 1', visible: 1 }],
          nextoffset: null,
        }),
      });

      const result = await client.getEnrolledCourses('inprogress', 50, 0);
      expect(result.nextoffset).toBeNull();
    });
  });

  describe('getCourseModule', () => {
    it('should accept uservisible field from production Moodle', async () => {
      // Production returns uservisible for access control.
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          cm: {
            id: 501,
            course: 100,
            module: 200,
            instance: 1,
            section: 0,
            modname: 'page',
            name: 'Test Page',
            visible: 1,
            uservisible: true,
            contents: [],
          },
          warnings: [],
        }),
      });

      const result = await client.getCourseModule(501) as any;
      expect(result.cm.uservisible).toBe(true);
      expect(result.cm.visible).toBe(1);
    });

    it('should accept uservisible false with visible true', async () => {
      // Module visible but user cannot access (e.g., in hidden section).
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          cm: {
            id: 502,
            course: 100,
            module: 200,
            instance: 2,
            section: 1,
            modname: 'page',
            name: 'Hidden Section Page',
            visible: 1,
            uservisible: false,
            contents: [],
          },
          warnings: [],
        }),
      });

      const result = await client.getCourseModule(502) as any;
      expect(result.cm.uservisible).toBe(false);
      expect(result.cm.visible).toBe(1);
    });

    it('should accept boolean visible in getCourseModule', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          cm: {
            id: 503,
            course: 100,
            module: 200,
            instance: 3,
            section: 0,
            modname: 'label',
            name: 'Test Label',
            visible: true,
            uservisible: true,
            contents: [],
          },
          warnings: [],
        }),
      });

      const result = await client.getCourseModule(503) as any;
      expect(result.cm.visible).toBe(true);
      expect(result.cm.uservisible).toBe(true);
    });

    it('should accept uservisible true with visible false (user can see hidden module)', async () => {
      // Edge case: uservisible overrides visible for user-facing display.
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          cm: {
            id: 504,
            course: 100,
            module: 200,
            instance: 4,
            section: 0,
            modname: 'page',
            name: 'Special Access Page',
            visible: 0,
            uservisible: true,
            contents: [],
          },
          warnings: [],
        }),
      });

      const result = await client.getCourseModule(504) as any;
      expect(result.cm.uservisible).toBe(true);
      expect(result.cm.visible).toBe(0);
    });
  });

  describe('searchCourses', () => {
    it('should return search results', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          courses: [
            { id: 100, shortname: 'MAC0110', fullname: 'Introdução à Computação', visible: 1 },
          ],
          warnings: [],
        }),
      });

      const result = await client.searchCourses('Computação');
      expect(result.courses).toHaveLength(1);
      expect(result.courses[0].fullname).toBe('Introdução à Computação');
    });
  });

  describe('retry logic & error handling', () => {
    it('should retry on MoodleTimeoutError and succeed on next attempt', async () => {
      mockFetch
        .mockImplementationOnce((_url: string, options: any) => new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          }, { once: true });
        }))
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            userid: 1,
            username: 'u',
            fullname: 'U',
            firstname: 'U',
            lastname: 'L',
            lang: 'pt_br',
            siteurl: mockBaseUrl,
          }),
        });

      const retryClient = new MoodleClient({
        baseUrl: mockBaseUrl,
        token: mockToken,
        timeout: 60,
        maxRetries: 1,
        rateLimit: 0,
      });

      const info = await retryClient.getSiteInfo();
      expect(info.userid).toBe(1);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    }, 10000);

    it('should retry on Node fetch transient network errors via error.cause.code', async () => {
      const fetchErr = new TypeError('fetch failed');
      (fetchErr as any).cause = { code: 'ECONNRESET' };

      mockFetch
        .mockRejectedValueOnce(fetchErr)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            userid: 2,
            username: 'u2',
            fullname: 'U2',
            firstname: 'U',
            lastname: '2',
            lang: 'pt_br',
            siteurl: mockBaseUrl,
          }),
        });

      const retryClient = new MoodleClient({
        baseUrl: mockBaseUrl,
        token: mockToken,
        timeout: 5000,
        maxRetries: 1,
        rateLimit: 0,
      });

      const info = await retryClient.getSiteInfo();
      expect(info.userid).toBe(2);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    }, 10000);

    it('should not retry MoodleAuthError or ZodError', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          errorcode: 'invalidtoken',
          message: 'Invalid token',
        }),
      });

      const retryClient = new MoodleClient({
        baseUrl: mockBaseUrl,
        token: mockToken,
        maxRetries: 2,
        rateLimit: 0,
      });

      await expect(retryClient.getSiteInfo()).rejects.toThrow(MoodleAuthError);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      mockFetch.mockClear();
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ unexpected: 'shape' }),
      });

      await expect(retryClient.getSiteInfo()).rejects.toThrow();
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should not retry non-JSON 200 responses', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON');
        },
      });

      await expect(client.getSiteInfo()).rejects.toThrow(SyntaxError);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('rate limiter concurrency', () => {
    it('should serialize concurrent requests atomically', async () => {
      const callTimes: number[] = [];
      mockFetch.mockImplementation(async () => {
        callTimes.push(Date.now());
        return {
          ok: true,
          json: async () => ({
            userid: 1,
            username: 'u',
            fullname: 'U',
            firstname: 'U',
            lastname: 'L',
            lang: 'pt_br',
            siteurl: mockBaseUrl,
          }),
        };
      });

      const limitedClient = new MoodleClient({
        baseUrl: mockBaseUrl,
        token: mockToken,
        rateLimit: 60,
        maxRetries: 0,
      });

      await Promise.all([
        limitedClient.getSiteInfo(),
        limitedClient.getSiteInfo(),
        limitedClient.getSiteInfo(),
      ]);

      expect(callTimes).toHaveLength(3);
      // 3 calls spaced by 60ms -> span should be >= 100ms (allowing minor timer jitter)
      expect(callTimes[2] - callTimes[0]).toBeGreaterThanOrEqual(95);
    });
  });

  describe('redirect hygiene', () => {
    it('should drain 3xx response bodies and reject when max redirects exceeded', async () => {
      const cancelMock = jest.fn(async () => {});
      mockFetch.mockResolvedValue({
        status: 302,
        headers: {
          get: (name: string) => name.toLowerCase() === 'location'
            ? `${mockBaseUrl}/webservice/rest/server.php`
            : null,
        },
        body: { cancel: cancelMock },
      });

      await expect(client.getSiteInfo()).rejects.toThrow(/Too many redirects/);
      // 5 redirects followed + 6th triggers limit => 6 calls, all bodies drained
      expect(mockFetch).toHaveBeenCalledTimes(6);
      expect(cancelMock).toHaveBeenCalledTimes(6);
    });
  });

  describe('schema hardening & token redaction', () => {
    it('should accept null progress, completed, and lastaccess in MoodleCourseSchema', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          courses: [
            {
              id: 300,
              shortname: 'MAT0111',
              fullname: 'Cálculo I',
              visible: 1,
              progress: null,
              completed: null,
              lastaccess: null,
            },
          ],
          nextoffset: null,
        }),
      });

      const result = await client.getEnrolledCourses();
      expect(result.courses[0].progress).toBeNull();
      expect(result.courses[0].completed).toBeNull();
      expect(result.courses[0].lastaccess).toBeNull();
    });

    it('should preserve fileurl in typed getCourseModule contents', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          cm: {
            id: 600,
            course: 100,
            module: 17,
            instance: 10,
            section: 1,
            modname: 'resource',
            name: 'Slide Deck',
            visible: 1,
            uservisible: true,
            contents: [
              {
                type: 'file',
                filename: 'slides.pdf',
                fileurl: 'https://edisciplinas.usp.br/webservice/pluginfile.php/123/mod_resource/content/1/slides.pdf',
              },
            ],
          },
        }),
      });

      const result = await client.getCourseModule(600);
      expect(result.cm.contents?.[0].fileurl).toBe(
        'https://edisciplinas.usp.br/webservice/pluginfile.php/123/mod_resource/content/1/slides.pdf'
      );
    });

    it('should redact exact token and regex token patterns via redactToken()', () => {
      const customClient = new MoodleClient({
        baseUrl: mockBaseUrl,
        token: 'short-custom-secret!',
        rateLimit: 0,
      });

      const other32 = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6';
      const input = `err short-custom-secret! url https://edisciplinas.usp.br/?wstoken=xyz123&token=abc other=${other32}`;
      const redacted = customClient.redactToken(input);
      expect(redacted).not.toContain('short-custom-secret!');
      expect(redacted).not.toContain('xyz123');
      expect(redacted).not.toContain('abc');
      expect(redacted).not.toContain(other32);
      expect(redacted).toContain('[REDACTED]');
    });
  });

  describe('Tier 2 read-only Moodle 4.2+ methods', () => {
    it('getUpcomingDeadlines should use core_calendar_get_action_events_by_timesort and filter by courseId', async () => {
      const futureTs = Math.floor(Date.now() / 1000) + 3600;
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          events: [
            {
              id: 10,
              name: 'Lista 1',
              modulename: 'assign',
              instance: 5,
              eventtype: 'due',
              timestart: futureTs,
              timesort: futureTs,
              course: { id: 100, shortname: 'MAC0110', fullname: 'Intro' },
              extraMoodleField: 'preserved',
            },
            {
              id: 11,
              name: 'Prova 1',
              modulename: 'quiz',
              instance: 6,
              eventtype: 'close',
              timestart: futureTs,
              timesort: futureTs,
              course: { id: 200, shortname: 'MAT0111', fullname: 'Calc' },
            },
          ],
          firstid: 10,
          lastid: 11,
        }),
      });

      const res = await client.getUpcomingDeadlines({ courseId: 100, daysAhead: 7, limit: 10 });
      expect(res.source).toBe('action_events_by_timesort');
      expect(res.events).toHaveLength(1);
      expect(res.events[0].id).toBe(10);
      expect((res.events[0] as any).extraMoodleField).toBe('preserved');

      const sentBody = String(mockFetch.mock.calls[0][1].body);
      expect(sentBody).toContain('wsfunction=core_calendar_get_action_events_by_timesort');
    });

    it('getUpcomingDeadlines should fall back to core_calendar_get_calendar_upcoming_view on accessexception', async () => {
      const futureTs = Math.floor(Date.now() / 1000) + 7200;
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            errorcode: 'accessexception',
            message: 'Access control exception',
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            events: [
              {
                id: 21,
                name: 'Entrega Projeto',
                timestart: futureTs,
                timesort: futureTs,
                course: { id: 100, shortname: 'MAC0110' },
              },
              {
                id: 22,
                name: 'Outro Curso',
                timestart: futureTs,
                timesort: futureTs,
                course: { id: 999, shortname: 'OTHER' },
              },
            ],
          }),
        });

      const res = await client.getUpcomingDeadlines({ courseId: 100, daysAhead: 14 });
      expect(res.source).toBe('calendar_upcoming_view');
      expect(res.events).toHaveLength(1);
      expect(res.events[0].name).toBe('Entrega Projeto');

      const secondBody = String(mockFetch.mock.calls[1][1].body);
      expect(secondBody).toContain('wsfunction=core_calendar_get_calendar_upcoming_view');
      expect(secondBody).toContain('courseid=100');
    });

    it('getAssignments should call mod_assign_get_assignments with optional courseIds', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          courses: [
            {
              id: 100,
              shortname: 'MAC0110',
              fullname: 'Intro',
              assignments: [
                {
                  id: 50,
                  cmid: 501,
                  course: 100,
                  name: 'EP1',
                  duedate: 1800000000,
                  intro: '<p>Faça o EP1</p>',
                },
              ],
            },
          ],
          warnings: [],
        }),
      });

      const res = await client.getAssignments([100, 200]);
      expect(res.courses).toHaveLength(1);
      expect(res.courses[0].assignments[0].name).toBe('EP1');

      const sentBody = String(mockFetch.mock.calls[0][1].body);
      expect(sentBody).toContain('wsfunction=mod_assign_get_assignments');
      expect(sentBody).toContain('courseids%5B0%5D=100');
      expect(sentBody).toContain('courseids%5B1%5D=200');
    });

    it('getForumsByCourses should call mod_forum_get_forums_by_courses', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ([
          {
            id: 7,
            course: 100,
            type: 'news',
            name: 'Avisos',
            cmid: 301,
            numdiscussions: 3,
          },
        ]),
      });

      const forums = await client.getForumsByCourses([100]);
      expect(forums).toHaveLength(1);
      expect(forums[0].name).toBe('Avisos');
      expect(String(mockFetch.mock.calls[0][1].body)).toContain('wsfunction=mod_forum_get_forums_by_courses');
    });

    it('getForumDiscussions should call mod_forum_get_forum_discussions with pagination options', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          discussions: [
            {
              id: 1001,
              discussion: 88,
              name: 'Calendário de Provas',
              subject: 'Calendário de Provas',
              numreplies: 2,
              pinned: true,
            },
          ],
          warnings: [],
        }),
      });

      const res = await client.getForumDiscussions(7, { page: 0, perPage: 10 });
      expect(res.discussions).toHaveLength(1);
      expect(res.discussions[0].discussion).toBe(88);

      const sentBody = String(mockFetch.mock.calls[0][1].body);
      expect(sentBody).toContain('wsfunction=mod_forum_get_forum_discussions');
      expect(sentBody).toContain('forumid=7');
      expect(sentBody).toContain('page=0');
      expect(sentBody).toContain('perpage=10');
    });

    it('getDiscussionPosts should call mod_forum_get_discussion_posts', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          posts: [
            {
              id: 5001,
              subject: 'Calendário de Provas',
              message: '<p>P1 dia 10</p>',
              author: { id: 42, fullname: 'Prof. Silva' },
              parentid: null,
              timecreated: 1700000000,
              urls: { view: 'https://edisciplinas.usp.br/mod/forum/discuss.php?d=88#p5001' },
            },
          ],
          forumid: 7,
          courseid: 100,
        }),
      });

      const res = await client.getDiscussionPosts(88);
      expect(res.posts).toHaveLength(1);
      expect(res.posts[0].author?.fullname).toBe('Prof. Silva');
      expect(String(mockFetch.mock.calls[0][1].body)).toContain('wsfunction=mod_forum_get_discussion_posts');
      expect(String(mockFetch.mock.calls[0][1].body)).toContain('discussionid=88');
    });
  });
});
