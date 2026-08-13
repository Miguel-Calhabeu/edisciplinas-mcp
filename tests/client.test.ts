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
        rateLimit: 0,
      });

      await expect(fastClient.getSiteInfo()).rejects.toThrow(MoodleTimeoutError);
    }, 15000);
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
});
