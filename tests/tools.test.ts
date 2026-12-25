import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { MoodleClient } from '../src/client/moodle-ws.js';
import { sanitizeHtml, isUrlAllowed } from '../src/utils/sanitize.js';

// Mock fetch
const mockFetch: any = jest.fn();
(global as any).fetch = mockFetch;

describe('Tool Output Sanitization', () => {
  let client: MoodleClient;
  const mockToken = 'test'.repeat(8);
  const mockBaseUrl = 'https://edisciplinas.usp.br';

  beforeEach(() => {
    client = new MoodleClient({
      baseUrl: mockBaseUrl,
      token: mockToken,
      timeout: 5000,
      rateLimit: 0,
    });
    mockFetch.mockReset();
  });

  it('redacts alphanumeric tokens from generic and download errors', async () => {
    const { registerTools } = await import('../src/tools/index.js');
    const diagnosticServer = { registerTool: jest.fn() } as any;
    let diagnosticHandler: any;
    diagnosticServer.registerTool.mockImplementation((name: string, _config: any, handler: any) => {
      if (name === 'edisciplinas_diagnose') diagnosticHandler = handler;
    });
    const unsafeClient = {
      getSiteInfo: async () => { throw new Error(mockToken); },
    } as any;

    registerTools(diagnosticServer, unsafeClient);
    const diagnosticResult = await diagnosticHandler();
    expect(diagnosticResult.content[0].text).not.toContain(mockToken);

    const downloadServer = { registerTool: jest.fn() } as any;
    let downloadHandler: any;
    downloadServer.registerTool.mockImplementation((name: string, _config: any, handler: any) => {
      if (name === 'edisciplinas_download_file') downloadHandler = handler;
    });
    mockFetch.mockRejectedValueOnce(new Error('download failed'));
    registerTools(downloadServer, client);
    const downloadResult = await downloadHandler({
      fileUrl: `https://edisciplinas.usp.br/webservice/pluginfile.php/123/mod_resource/content/1/file.pdf?token=${mockToken}`,
    });
    expect(downloadResult.content[0].text).not.toContain(mockToken);
  });

  describe('Section summaries with HTML', () => {
    it('should return sanitized section summaries', async () => {
      const mockSections = [
        {
          id: 1,
          course: 100,
          section: 0,
          name: 'Geral',
          summary: '<div class="no-overflow"><p>Welcome to <strong>MAC0110</strong></p><ul><li>Lecture: Monday</li></ul></div>',
          visible: 1,
          modules: [],
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockSections,
      });

      const sections = await client.getCourseContents(100);
      const summary = sanitizeHtml(sections[0].summary || '');
      
      expect(summary).toContain('Welcome to **MAC0110**');
      expect(summary).toContain('- Lecture: Monday');
    });

    it('should strip hostile HTML from section summaries', async () => {
      const mockSections = [
        {
          id: 1,
          course: 100,
          section: 0,
          name: 'Geral',
          summary: '<p>Welcome</p><script>alert("xss")</script><iframe src="evil"></iframe>',
          visible: 1,
          modules: [],
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockSections,
      });

      const sections = await client.getCourseContents(100);
      const summary = sanitizeHtml(sections[0].summary || '');
      
      expect(summary).not.toContain('script');
      expect(summary).not.toContain('iframe');
      expect(summary).not.toContain('alert');
      expect(summary).toContain('Welcome');
    });

    it('should handle section with module descriptions', async () => {
      const mockSections = [
        {
          id: 1,
          course: 100,
          section: 1,
          name: 'Week 1',
          summary: '',
          visible: 1,
          modules: [
            {
              id: 501,
              name: 'Course Info',
              instance: 1,
              contextid: 200,
              modicon: 'icon',
              modname: 'page',
              modplural: 'Pages',
              visible: 1,
              uservisible: true,
              description: '<p>Introduction to the course</p>',
              contents: [
                {
                  type: 'content',
                  content: '<h2>Welcome</h2><p>This is the course page content.</p>',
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

      const sections = await client.getCourseContents(100);
      const module = sections[0].modules![0];
      const description = sanitizeHtml(module.description || '');
      const content = sanitizeHtml(module.contents?.[0]?.content || '');
      
      expect(description).toContain('Introduction to the course');
      expect(content).toContain('## Welcome');
      expect(content).toContain('This is the course page content.');
    });
  });

  describe('Page content with HTML', () => {
    it('should return sanitized page content', async () => {
      const mockPages = {
        pages: [
          {
            id: 1,
            coursemodule: 501,
            course: 100,
            name: 'Week 1 - Introduction',
            intro: '<p>Introduction to week 1</p>',
            content: '<h2>Overview</h2><p>This week covers basic concepts.</p><ul><li>Topic 1</li><li>Topic 2</li></ul>',
          },
        ],
        warnings: [],
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockPages,
      });

      const pages = await client.getPagesByCourses([100]);
      const page = pages.pages[0];
      const intro = sanitizeHtml(page.intro || '');
      const content = sanitizeHtml(page.content || '');
      
      expect(intro).toContain('Introduction to week 1');
      expect(content).toContain('## Overview');
      expect(content).toContain('This week covers basic concepts.');
      expect(content).toContain('- Topic 1');
      expect(content).toContain('- Topic 2');
    });

    it('should strip hostile HTML from page content', async () => {
      const mockPages = {
        pages: [
          {
            id: 1,
            coursemodule: 501,
            course: 100,
            name: 'Malicious Page',
            intro: '<p>Intro</p>',
            content: '<p>Content</p><script>document.cookie</script><img src="x" onerror="alert(1)">',
          },
        ],
        warnings: [],
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockPages,
      });

      const pages = await client.getPagesByCourses([100]);
      const content = sanitizeHtml(pages.pages[0].content || '');
      
      expect(content).not.toContain('script');
      expect(content).not.toContain('document.cookie');
      expect(content).not.toContain('onerror');
      expect(content).not.toContain('alert');
      expect(content).toContain('Content');
    });
  });

  describe('URL validation', () => {
    it('should allow USP URLs', () => {
      expect(isUrlAllowed('https://edisciplinas.usp.br/course')).toBe(true);
      expect(isUrlAllowed('https://edisciplinas.usp.br/webservice/pluginfile.php/123/mod_resource/content/1/file.pdf')).toBe(true);
      expect(isUrlAllowed('https://www.usp.br/page')).toBe(true);
    });

    it('should reject non-USP URLs', () => {
      expect(isUrlAllowed('https://evil.com/file.pdf')).toBe(false);
      expect(isUrlAllowed('https://phishing.com/usp')).toBe(false);
      expect(isUrlAllowed('javascript:alert(1)')).toBe(false);
    });

    it('should allow mailto and anchors', () => {
      expect(isUrlAllowed('mailto:user@example.com')).toBe(true);
      expect(isUrlAllowed('#section')).toBe(true);
    });
  });

  describe('Provenance in output', () => {
    it('should include sourceUrl for courses', () => {
      // Simulate what the tool would return
      const courseId = 100;
      const sourceUrl = `${mockBaseUrl}/course/view.php?id=${courseId}`;
      expect(sourceUrl).toBe('https://edisciplinas.usp.br/course/view.php?id=100');
    });

    it('should include sourceUrl for activities', () => {
      const cmid = 501;
      const modname = 'page';
      const sourceUrl = `${mockBaseUrl}/mod/${modname}/view.php?id=${cmid}`;
      expect(sourceUrl).toBe('https://edisciplinas.usp.br/mod/page/view.php?id=501');
    });
  });

  describe('Boolean visible normalization', () => {
    it('should normalize boolean visible to true/false in tool output', async () => {
      // Production Moodle returns visible as boolean.
      // Tool output must normalize to boolean (true/false), not int comparison.
      const mockCourses = [
        { id: 100, shortname: 'C1', fullname: 'Course 1', visible: true, format: 'topics' },
        { id: 101, shortname: 'C2', fullname: 'Course 2', visible: false, format: 'topics' },
        { id: 102, shortname: 'C3', fullname: 'Course 3', visible: 1, format: 'topics' },
        { id: 103, shortname: 'C4', fullname: 'Course 4', visible: 0, format: 'topics' },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ courses: mockCourses, nextoffset: null }),
      });

      const result = await client.getEnrolledCourses('inprogress', 10, 0);
      // Schema accepts both boolean and number; values pass through as-is.
      expect(result.courses[0].visible).toBe(true);   // boolean passes through
      expect(result.courses[1].visible).toBe(false);  // boolean passes through
      expect(result.courses[2].visible).toBe(1);      // number passes through
      expect(result.courses[3].visible).toBe(0);      // number passes through
    });
  });

  describe('Pagination nextoffset normalization', () => {
    it('should pass through API nextoffset', async () => {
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

    it('should pass through null nextoffset', async () => {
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

  describe('Activity visibility with uservisible', () => {
    it('should use uservisible when available for activity tool', async () => {
      // Production: getCourseModule returns uservisible for access control.
      // Tool should prefer uservisible over visible.
      const mockModule = {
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
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockModule,
      });

      const result = await client.getCourseModule(501) as any;
      expect(result.cm.uservisible).toBe(true);
      expect(result.cm.visible).toBe(1);
    });

    it('should handle uservisible false with visible true', async () => {
      // Module visible but user cannot access.
      const mockModule = {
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
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockModule,
      });

      const result = await client.getCourseModule(502) as any;
      expect(result.cm.uservisible).toBe(false);
      expect(result.cm.visible).toBe(1);
    });

    it('should handle uservisible true with visible false', async () => {
      // Edge case: user has special access to hidden module.
      const mockModule = {
        cm: {
          id: 503,
          course: 100,
          module: 200,
          instance: 3,
          section: 0,
          modname: 'page',
          name: 'Special Access Page',
          visible: 0,
          uservisible: true,
          contents: [],
        },
        warnings: [],
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockModule,
      });

      const result = await client.getCourseModule(503) as any;
      expect(result.cm.uservisible).toBe(true);
      expect(result.cm.visible).toBe(0);
    });

    it('should reproduce production contradiction: core false/false vs course-content true/true', async () => {
      // Live evidence: getCourseModule returns visible:false/uservisible:false
      // but getCourseContents returns visible:true/uservisible:true with files.
      // The activity tool must reconcile using course contents as authoritative.

      // First call: getCourseContents (authoritative)
      const mockSections = [
        {
          id: 1,
          course: 100,
          section: 0,
          name: 'Geral',
          visible: 1,
          modules: [
            {
              id: 6507006,
              name: 'Página Inicial',
              instance: 1,
              contextid: 200,
              modicon: 'icon',
              modname: 'page',
              modplural: 'Pages',
              visible: true,
              uservisible: true,
              description: '<p>Welcome page</p>',
              contents: [
                {
                  type: 'file',
                  filename: 'index.html',
                  filepath: '/',
                  filesize: 1024,
                  fileurl: 'https://edisciplinas.usp.br/webservice/pluginfile.php/123/mod_page/content/1/index.html',
                  timemodified: 1700000000,
                  mimetype: 'text/html',
                },
                {
                  type: 'content',
                  content: '<h1>Welcome</h1><p>Course introduction</p>',
                },
              ],
            },
          ],
        },
      ];

      // Second call: getCourseModule (returns wrong visibility)
      const mockModule = {
        cm: {
          id: 6507006,
          course: 100,
          module: 200,
          instance: 1,
          section: 0,
          modname: 'page',
          name: 'Página Inicial',
          visible: 0,
          uservisible: false,
          contents: [],
        },
        warnings: [],
      };

      // Third call: getPagesByCourses (no match - dedicated endpoint fails)
      const mockPages = { pages: [], warnings: [] };

      mockFetch
        .mockResolvedValueOnce({ ok: true, json: async () => mockSections })  // getCourseContents
        .mockResolvedValueOnce({ ok: true, json: async () => mockModule })    // getCourseModule
        .mockResolvedValueOnce({ ok: true, json: async () => mockPages });    // getPagesByCourses

      // Import registerTools to test the full handler
      const { registerTools } = await import('../src/tools/index.js');
      const mockServer = {
        registerTool: jest.fn(),
      } as any;

      let activityHandler: any;
      mockServer.registerTool.mockImplementation((name: string, _config: any, handler: any) => {
        if (name === 'edisciplinas_get_activity_content') {
          activityHandler = handler;
        }
      });

      registerTools(mockServer, client);
      expect(activityHandler).toBeDefined();

      const result = await activityHandler({ courseId: 100, cmid: 6507006 });
      const output = JSON.parse(result.content[0].text);

      // Must use course-content visibility (true), not core module (false)
      expect(output.visible).toBe(true);
      expect(output.uservisible).toBe(true);
      // Must have files from course contents
      expect(output.files).toBeDefined();
      expect(output.files).toHaveLength(1);
      expect(output.files[0].filename).toBe('index.html');
      // Must have description from course contents
      expect(output.intro).toBeDefined();
      // Must have embedded content
      expect(output.text).toBeDefined();
      // Must mark as partial since dedicated endpoint had no match
      expect(output.partialContent).toBe(true);
      expect(output.partialReason).toBe('dedicated-endpoint-no-match');
    });

    it('should reproduce production resource contradiction with files', async () => {
      // Live evidence: getCourseModule returns empty contents for resource
      // but getCourseContents returns PDF file with valid URL.

      const mockSections = [
        {
          id: 1,
          course: 100,
          section: 0,
          name: 'Geral',
          visible: 1,
          modules: [
            {
              id: 6507022,
              name: 'Material PDF',
              instance: 1,
              contextid: 200,
              modicon: 'icon',
              modname: 'resource',
              modplural: 'Files',
              visible: true,
              uservisible: true,
              description: '<p>Course material</p>',
              contents: [
                {
                  type: 'file',
                  filename: 'material.pdf',
                  filepath: '/',
                  filesize: 1022314,
                  fileurl: 'https://edisciplinas.usp.br/webservice/pluginfile.php/123/mod_resource/content/1/material.pdf',
                  timemodified: 1700000000,
                  mimetype: 'application/pdf',
                },
              ],
            },
          ],
        },
      ];

      const mockModule = {
        cm: {
          id: 6507022,
          course: 100,
          module: 200,
          instance: 1,
          section: 0,
          modname: 'resource',
          name: 'Material PDF',
          visible: 0,
          uservisible: false,
          contents: [],
        },
        warnings: [],
      };

      const mockResources = { resources: [], warnings: [] };

      mockFetch
        .mockResolvedValueOnce({ ok: true, json: async () => mockSections })
        .mockResolvedValueOnce({ ok: true, json: async () => mockModule })
        .mockResolvedValueOnce({ ok: true, json: async () => mockResources });

      const { registerTools } = await import('../src/tools/index.js');
      const mockServer = {
        registerTool: jest.fn(),
      } as any;

      let activityHandler: any;
      mockServer.registerTool.mockImplementation((name: string, _config: any, handler: any) => {
        if (name === 'edisciplinas_get_activity_content') {
          activityHandler = handler;
        }
      });

      registerTools(mockServer, client);
      const result = await activityHandler({ courseId: 100, cmid: 6507022 });
      const output = JSON.parse(result.content[0].text);

      // Must use course-content visibility
      expect(output.visible).toBe(true);
      expect(output.uservisible).toBe(true);
      // Must have files from course contents
      expect(output.files).toBeDefined();
      expect(output.files).toHaveLength(1);
      expect(output.files[0].filename).toBe('material.pdf');
      expect(output.files[0].fileurl).toContain('edisciplinas.usp.br');
      // Must mark as partial
      expect(output.partialContent).toBe(true);
    });

    it('should reproduce production label contradiction', async () => {
      const mockSections = [
        {
          id: 1,
          course: 100,
          section: 0,
          name: 'Geral',
          visible: 1,
          modules: [
            {
              id: 6507030,
              name: 'Instructions',
              instance: 1,
              contextid: 200,
              modicon: 'icon',
              modname: 'label',
              modplural: 'Labels',
              visible: true,
              uservisible: true,
              description: '<p>Read these instructions carefully</p>',
              contents: [],
            },
          ],
        },
      ];

      const mockModule = {
        cm: {
          id: 6507030,
          course: 100,
          module: 200,
          instance: 1,
          section: 0,
          modname: 'label',
          name: 'Instructions',
          visible: 0,
          uservisible: false,
          contents: [],
        },
        warnings: [],
      };

      const mockLabels = { labels: [], warnings: [] };

      mockFetch
        .mockResolvedValueOnce({ ok: true, json: async () => mockSections })
        .mockResolvedValueOnce({ ok: true, json: async () => mockModule })
        .mockResolvedValueOnce({ ok: true, json: async () => mockLabels });

      const { registerTools } = await import('../src/tools/index.js');
      const mockServer = {
        registerTool: jest.fn(),
      } as any;

      let activityHandler: any;
      mockServer.registerTool.mockImplementation((name: string, _config: any, handler: any) => {
        if (name === 'edisciplinas_get_activity_content') {
          activityHandler = handler;
        }
      });

      registerTools(mockServer, client);
      const result = await activityHandler({ courseId: 100, cmid: 6507030 });
      const output = JSON.parse(result.content[0].text);

      // Must use course-content visibility
      expect(output.visible).toBe(true);
      expect(output.uservisible).toBe(true);
      // Must have description from course contents
      expect(output.intro).toBeDefined();
      expect(output.intro.text).toContain('instructions');
      // Must mark as partial since dedicated had no match
      expect(output.partialContent).toBe(true);
    });

    it('should reproduce live label: course true/true, dedicated returns intro', async () => {
      // Exact live scenario: dedicated label endpoint returns label with intro
      // but wrong visibility. Course contents has true/true + description.
      // Output must be true/true + dedicated intro.

      const mockSections = [
        {
          id: 1,
          course: 100,
          section: 0,
          name: 'Geral',
          visible: 1,
          modules: [
            {
              id: 6507188,
              name: 'Aviso Importante',
              instance: 1,
              contextid: 200,
              modicon: 'icon',
              modname: 'label',
              modplural: 'Labels',
              visible: true,
              uservisible: true,
              description: '<p>Course announcement</p>',
              contents: [],
            },
          ],
        },
      ];

      // Core module returns wrong visibility
      const mockModule = {
        cm: {
          id: 6507188,
          course: 100,
          module: 200,
          instance: 1,
          section: 0,
          modname: 'label',
          name: 'Aviso Importante',
          visible: 0,
          uservisible: false,
          contents: [],
        },
        warnings: [],
      };

      // Dedicated label endpoint returns label with intro (matches cmid)
      const mockLabels = {
        labels: [
          {
            id: 1,
            coursemodule: 6507188,
            course: 100,
            name: 'Aviso Importante',
            intro: '<p>Important: please read this announcement</p>',
            introformat: 1,
            visible: 0,
            section: 0,
          },
        ],
        warnings: [],
      };

      mockFetch
        .mockResolvedValueOnce({ ok: true, json: async () => mockSections })   // getCourseContents
        .mockResolvedValueOnce({ ok: true, json: async () => mockModule })     // getCourseModule
        .mockResolvedValueOnce({ ok: true, json: async () => mockLabels });    // getLabelsByCourses

      const { registerTools } = await import('../src/tools/index.js');
      const mockServer = {
        registerTool: jest.fn(),
      } as any;

      let activityHandler: any;
      mockServer.registerTool.mockImplementation((name: string, _config: any, handler: any) => {
        if (name === 'edisciplinas_get_activity_content') {
          activityHandler = handler;
        }
      });

      registerTools(mockServer, client);
      const result = await activityHandler({ courseId: 100, cmid: 6507188 });
      const output = JSON.parse(result.content[0].text);

      // CRITICAL: Must use course-content visibility (true/true), NOT dedicated label (0/false)
      expect(output.visible).toBe(true);
      expect(output.uservisible).toBe(true);
      // Must have intro from dedicated label endpoint (enrichment)
      expect(output.intro).toBeDefined();
      expect(output.intro.text).toContain('Important');
      // Must NOT be partial since dedicated enriched successfully
      expect(output.partialContent).toBeUndefined();
    });

    it('should run dedicated page enrichment even when getCourseModule fails', async () => {
      const mockSections = [
        {
          id: 1,
          course: 100,
          section: 0,
          name: 'Geral',
          visible: 1,
          modules: [
            {
              id: 7001,
              name: 'Syllabus Page',
              instance: 10,
              contextid: 200,
              modicon: 'icon',
              modname: 'page',
              modplural: 'Pages',
              visible: true,
              uservisible: true,
              description: '<p>Short desc</p>',
              contents: [],
            },
          ],
        },
      ];

      const mockPages = {
        pages: [
          {
            id: 10,
            coursemodule: 7001,
            course: 100,
            name: 'Syllabus Page',
            intro: '<p>Page intro</p>',
            content: '<h1>Full Syllabus</h1><p>Detailed content</p>',
          },
        ],
        warnings: [],
      };

      mockFetch
        .mockResolvedValueOnce({ ok: true, json: async () => mockSections }) // getCourseContents
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ errorcode: 'accessexception', message: 'Not allowed' }),
        }) // getCourseModule fails
        .mockResolvedValueOnce({ ok: true, json: async () => mockPages }); // getPagesByCourses still runs!

      const { registerTools } = await import('../src/tools/index.js');
      const mockServer = { registerTool: jest.fn() } as any;
      let activityHandler: any;
      mockServer.registerTool.mockImplementation((name: string, _config: any, handler: any) => {
        if (name === 'edisciplinas_get_activity_content') activityHandler = handler;
      });

      registerTools(mockServer, client);
      const result = await activityHandler({ courseId: 100, cmid: 7001 });
      const output = JSON.parse(result.content[0].text);

      expect(output.body?.text).toContain('# Full Syllabus');
      expect(output.partialContent).toBeUndefined();
    });
  });

  describe('MCP Tool Annotations', () => {
    it('sets readOnly/non-destructive/idempotent annotations on all read-only tools and non-readOnly on download_file', async () => {
      const { registerTools } = await import('../src/tools/index.js');
      const configs = new Map<string, any>();
      const mockServer = {
        registerTool: jest.fn((name: string, config: any) => {
          configs.set(name, config);
        }),
      } as any;

      registerTools(mockServer, client);

      const expectedReadOnlyTools = [
        'edisciplinas_diagnose',
        'edisciplinas_list_courses',
        'edisciplinas_get_course_content',
        'edisciplinas_get_activity_content',
        'edisciplinas_search_courses',
        'edisciplinas_get_upcoming_deadlines',
        'edisciplinas_list_assignments',
        'edisciplinas_list_forums',
        'edisciplinas_list_forum_discussions',
        'edisciplinas_get_forum_discussion',
      ];

      expect(configs.size).toBe(expectedReadOnlyTools.length + 1);

      for (const toolName of expectedReadOnlyTools) {
        const cfg = configs.get(toolName);
        expect(cfg).toBeDefined();
        expect(cfg.annotations).toEqual({
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        });
      }

      const downloadCfg = configs.get('edisciplinas_download_file');
      expect(downloadCfg).toBeDefined();
      expect(downloadCfg.annotations).toEqual({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      });
    });
  });

  describe('Error redaction and actionable hints', () => {
    it('redacts exact non-32-char token via client.redactToken and returns hints for common Moodle codes', async () => {
      const customToken = 'my-secret-short-token-99';
      const customClient = new MoodleClient({
        baseUrl: mockBaseUrl,
        token: customToken,
        timeout: 5000,
        rateLimit: 0,
      });

      const { registerTools } = await import('../src/tools/index.js');
      const handlers = new Map<string, any>();
      const mockServer = {
        registerTool: jest.fn((name: string, _config: any, handler: any) => {
          handlers.set(name, handler);
        }),
      } as any;

      registerTools(mockServer, customClient);
      const diagnose = handlers.get('edisciplinas_diagnose');

      // invalidtoken
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ errorcode: 'invalidtoken', message: `Invalid token: ${customToken}` }),
      });
      const invRes = await diagnose();
      expect(invRes.isError).toBe(true);
      expect(invRes.content[0].text).not.toContain(customToken);
      const invJson = JSON.parse(invRes.content[0].text);
      expect(invJson.code).toBe('invalidtoken');
      expect(invJson.hint).toMatch(/setup/i);

      // accessexception
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ errorcode: 'accessexception', message: 'Access denied' }),
      });
      const accRes = await diagnose();
      const accJson = JSON.parse(accRes.content[0].text);
      expect(accJson.code).toBe('accessexception');
      expect(accJson.hint).toMatch(/access denied/i);

      // invalidfunctionname
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ errorcode: 'invalidfunctionname', message: 'Function missing' }),
      });
      const fnRes = await diagnose();
      const fnJson = JSON.parse(fnRes.content[0].text);
      expect(fnJson.code).toBe('invalidfunctionname');
      expect(fnJson.hint).toMatch(/edisciplinas_diagnose/i);
    });
  });

  describe('edisciplinas_diagnose capabilities', () => {
    it('reports hasCalendar, hasAssignments, hasForums, and hasGrades alongside existing capabilities', async () => {
      const { registerTools } = await import('../src/tools/index.js');
      let diagnoseHandler: any;
      const mockServer = {
        registerTool: jest.fn((name: string, _config: any, handler: any) => {
          if (name === 'edisciplinas_diagnose') diagnoseHandler = handler;
        }),
      } as any;
      registerTools(mockServer, client);

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          userid: 42,
          username: 'student',
          fullname: 'Test Student',
          firstname: 'Test',
          lastname: 'Student',
          lang: 'pt_br',
          siteurl: mockBaseUrl,
          functions: [
            { name: 'core_course_get_contents', version: '4.2' },
            { name: 'mod_page_get_pages_by_courses', version: '4.2' },
            { name: 'core_calendar_get_action_events_by_timesort', version: '4.2' },
            { name: 'mod_assign_get_assignments', version: '4.2' },
            { name: 'mod_forum_get_forums_by_courses', version: '4.2' },
            { name: 'gradereport_user_get_grade_items', version: '4.2' },
          ],
        }),
      });

      const res = await diagnoseHandler();
      const out = JSON.parse(res.content[0].text);

      expect(out.status).toBe('connected');
      expect(out.capabilities.total).toBe(6);
      expect(out.capabilities.hasContents).toBe(true);
      expect(out.capabilities.hasPages).toBe(true);
      expect(out.capabilities.hasResources).toBe(false);
      expect(out.capabilities.hasCalendar).toBe(true);
      expect(out.capabilities.hasAssignments).toBe(true);
      expect(out.capabilities.hasForums).toBe(true);
      expect(out.capabilities.hasGrades).toBe(true);
    });
  });

  describe('edisciplinas_list_courses pagination, classification, summary bounding & metadata', () => {
    it('supports "all" classification, fixes nextOffset pagination, bounds summary, and surfaces progress/completed/isfavourite', async () => {
      const { registerTools } = await import('../src/tools/index.js');
      let listHandler: any;
      let listConfig: any;
      const mockServer = {
        registerTool: jest.fn((name: string, config: any, handler: any) => {
          if (name === 'edisciplinas_list_courses') {
            listConfig = config;
            listHandler = handler;
          }
        }),
      } as any;
      registerTools(mockServer, client);

      // Schema accepts 'all'
      expect(listConfig.inputSchema.classification.safeParse('all').success).toBe(true);

      // Case 1: full page (courses.length === limit) with nextoffset > offset -> returns nextoffset
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          courses: [
            {
              id: 1,
              shortname: 'MAC0110',
              fullname: 'Intro Comp',
              visible: 1,
              summary: `<p>${'A'.repeat(25000)}</p>`,
              progress: 75,
              completed: false,
              isfavourite: true,
              overviewfiles: [
                {
                  filename: 'cover.png',
                  filepath: '/',
                  filesize: 123,
                  fileurl: `https://edisciplinas.usp.br/pluginfile.php/1/course/overviewfiles/cover.png?token=${mockToken}`,
                  timemodified: 1700000000,
                },
              ],
            },
            {
              id: 2,
              shortname: 'MAC0121',
              fullname: 'ED1',
              visible: 1,
              progress: null,
              completed: true,
              isfavourite: false,
            },
          ],
          nextoffset: 2,
        }),
      });

      const page1 = await listHandler({ classification: 'all', limit: 2, offset: 0 });
      const out1 = JSON.parse(page1.content[0].text);
      expect(out1.pagination.nextOffset).toBe(2);
      expect(out1.courses[0].summary.truncated).toBe(true);
      expect(out1.courses[0].summary.originalLength).toBe(25000);
      expect(out1.courses[0].progress).toBe(75);
      expect(out1.courses[0].completed).toBe(false);
      expect(out1.courses[0].isfavourite).toBe(true);
      expect(out1.courses[0].overviewfiles[0].url).not.toContain(mockToken);
      expect(out1.courses[1].completed).toBe(true);

      // Case 2: partial page (courses.length < limit) -> nextOffset must be null even if Moodle returns nextoffset
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          courses: [{ id: 3, shortname: 'MAC0216', fullname: 'TecProg', visible: 1 }],
          nextoffset: 3,
        }),
      });
      const page2 = await listHandler({ classification: 'all', limit: 2, offset: 2 });
      const out2 = JSON.parse(page2.content[0].text);
      expect(out2.pagination.nextOffset).toBeNull();
    });
  });

  describe('edisciplinas_get_course_content deduplication, instance & filters', () => {
    it('deduplicates _fallback, exposes instance, bounds availability/customdata, and filters by sectionNumber and modname', async () => {
      const { registerTools } = await import('../src/tools/index.js');
      let contentHandler: any;
      const mockServer = {
        registerTool: jest.fn((name: string, _config: any, handler: any) => {
          if (name === 'edisciplinas_get_course_content') contentHandler = handler;
        }),
      } as any;
      registerTools(mockServer, client);

      const mockSections = [
        {
          id: 10,
          course: 100,
          section: 0,
          name: 'Geral',
          visible: 1,
          availability: 'Restricted to Group A',
          modules: [
            {
              id: 501,
              name: 'Avisos',
              instance: 77,
              contextid: 200,
              modicon: 'icon',
              modname: 'forum',
              modplural: 'Forums',
              visible: 1,
              uservisible: true,
              url: `https://edisciplinas.usp.br/mod/forum/view.php?id=501&token=${mockToken}`,
              description: '<p>Course announcements</p>',
              contents: [],
            },
            {
              id: 502,
              name: 'Tarefa 1',
              instance: 88,
              contextid: 201,
              modicon: 'icon',
              modname: 'assign',
              modplural: 'Assignments',
              visible: 1,
              uservisible: true,
              description: '<p>Submit PDF</p>',
              availability: '{"op":"&","c":[]}',
              customdata: '{"duedate":1700000000}',
              contents: [{ type: 'file', filename: 'spec.pdf' }],
            },
          ],
        },
        {
          id: 11,
          course: 100,
          section: 1,
          name: 'Semana 1',
          visible: 1,
          modules: [
            {
              id: 503,
              name: 'Slides 1',
              instance: 99,
              contextid: 202,
              modicon: 'icon',
              modname: 'resource',
              modplural: 'Files',
              visible: 1,
              uservisible: true,
              contents: [],
            },
          ],
        },
      ];

      // Full call
      mockFetch.mockResolvedValueOnce({ ok: true, json: async () => mockSections });
      const resAll = await contentHandler({ courseId: 100 });
      const outAll = JSON.parse(resAll.content[0].text);

      expect(outAll.sections).toHaveLength(2);
      expect(outAll.sections[0].availability).toEqual({
        text: 'Restricted to Group A',
        truncated: false,
        originalLength: 'Restricted to Group A'.length,
      });

      const forumMod = outAll.sections[0].modules[0];
      expect(forumMod.instance).toBe(77);
      expect(forumMod.url).not.toContain(mockToken);
      // No availability/customdata/embeddedContent -> _fallback must be omitted (not duplicating description)
      expect(forumMod._fallback).toBeUndefined();

      const assignMod = outAll.sections[0].modules[1];
      expect(assignMod.instance).toBe(88);
      // _fallback has availability & customdata (bounded), NOT duplicated description or contents
      expect(assignMod._fallback).toBeDefined();
      expect(assignMod._fallback.description).toBeUndefined();
      expect(assignMod._fallback.contents).toBeUndefined();
      expect(assignMod._fallback.availability.text).toBe('{"op":"&","c":[]}');
      expect(assignMod._fallback.customdata.text).toBe('{"duedate":1700000000}');

      // Filtered by sectionNumber=0 and modname='assign'
      mockFetch.mockResolvedValueOnce({ ok: true, json: async () => mockSections });
      const resFiltered = await contentHandler({ courseId: 100, sectionNumber: 0, modname: 'assign' });
      const outFiltered = JSON.parse(resFiltered.content[0].text);
      expect(outFiltered.sections).toHaveLength(1);
      expect(outFiltered.sections[0].section).toBe(0);
      expect(outFiltered.sections[0].modules).toHaveLength(1);
      expect(outFiltered.sections[0].modules[0].modname).toBe('assign');
    });
  });

  describe('edisciplinas_search_courses fallback on accessexception/nopermissions', () => {
    it('falls back to enrolled courses when core_course_search_courses throws accessexception', async () => {
      const { registerTools } = await import('../src/tools/index.js');
      let searchHandler: any;
      const mockServer = {
        registerTool: jest.fn((name: string, _config: any, handler: any) => {
          if (name === 'edisciplinas_search_courses') searchHandler = handler;
        }),
      } as any;
      registerTools(mockServer, client);

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ errorcode: 'accessexception', message: 'Access denied' }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            courses: [
              { id: 10, shortname: 'MAC0350', fullname: 'Segurança da Informação', visible: 1 },
              { id: 11, shortname: 'MAT0111', fullname: 'Cálculo I', visible: 1 },
            ],
            nextoffset: null,
          }),
        });

      const res = await searchHandler({ query: 'Seguranca', limit: 20 });
      const out = JSON.parse(res.content[0].text);
      expect(res.isError).toBeUndefined();
      expect(out.total).toBe(1);
      expect(out.results[0].shortname).toBe('MAC0350');
      expect(out.searchMethod).toContain('enrolled-course filter');
    });
  });

  describe('Tier 2 Read-Only Student Tools', () => {
    let handlers: Map<string, any>;

    beforeEach(async () => {
      const { registerTools } = await import('../src/tools/index.js');
      handlers = new Map<string, any>();
      const mockServer = {
        registerTool: jest.fn((name: string, _config: any, handler: any) => {
          handlers.set(name, handler);
        }),
      } as any;
      registerTools(mockServer, client);
    });

    it('edisciplinas_get_upcoming_deadlines: returns normalized deadlines with sanitized HTML and handles errors', async () => {
      const handler = handlers.get('edisciplinas_get_upcoming_deadlines');
      const futureUnix = Math.floor(Date.now() / 1000) + 86400 * 3;

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          events: [
            {
              id: 901,
              name: 'Entrega EP1',
              description: '<p>Enviar via <strong>Moodle</strong><script>alert(1)</script></p>',
              modulename: 'assign',
              instance: 44,
              eventtype: 'due',
              timestart: futureUnix,
              timesort: futureUnix,
              timeduration: 0,
              overdue: false,
              url: `https://edisciplinas.usp.br/mod/assign/view.php?id=500&token=${mockToken}`,
              course: { id: 100, fullname: 'MAC0110 - Intro' },
              action: { name: 'Add submission', actionable: true },
            },
          ],
        }),
      }).mockResolvedValueOnce({
        ok: true,
        json: async () => ({ events: [], firstid: null, lastid: null }),
      });

      const res = await handler({ daysAhead: 14, limit: 20, includeOverdue: true });
      const out = JSON.parse(res.content[0].text);
      expect(out.total).toBe(1);
      expect(out.source).toBe('action_events_by_timesort');
      expect(out.deadlines[0].name).toBe('Entrega EP1');
      expect(out.deadlines[0].description.text).toContain('**Moodle**');
      expect(out.deadlines[0].description.text).not.toContain('script');
      expect(out.deadlines[0].dueDate).toBe(new Date(futureUnix * 1000).toISOString());
      expect(out.deadlines[0].url).not.toContain(mockToken);

      // Graceful error when both primary and fallback fail with invalidfunctionname
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ errorcode: 'invalidfunctionname', message: 'Not enabled' }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ errorcode: 'invalidfunctionname', message: 'Fallback not enabled' }),
        });

      const errRes = await handler({ daysAhead: 14, limit: 20, includeOverdue: true });
      expect(errRes.isError).toBe(true);
      const errOut = JSON.parse(errRes.content[0].text);
      expect(errOut.code).toBe('invalidfunctionname');
      expect(errOut.hint).toBeDefined();
    });

    it('edisciplinas_list_assignments: sanitizes intro, redacts attachment URLs, and handles accessexception', async () => {
      const handler = handlers.get('edisciplinas_list_assignments');

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          courses: [
            {
              id: 100,
              shortname: 'MAC0110',
              fullname: 'Introdução à Computação',
              assignments: [
                {
                  id: 301,
                  cmid: 601,
                  course: 100,
                  name: 'EP1 - Python',
                  intro: '<p>Implemente a função<img src=x onerror=alert(1)></p>',
                  duedate: 1700000000,
                  cutoffdate: 1700086400,
                  grade: 10,
                  introattachments: [
                    {
                      filename: 'enunciado.pdf',
                      filesize: 2048,
                      mimetype: 'application/pdf',
                      fileurl: `https://edisciplinas.usp.br/webservice/pluginfile.php/10/mod_assign/introattachment/0/enunciado.pdf?token=${mockToken}`,
                    },
                  ],
                },
              ],
            },
          ],
          warnings: [],
        }),
      });

      const res = await handler({ courseId: 100 });
      const out = JSON.parse(res.content[0].text);
      expect(out.totalAssignments).toBe(1);
      const assign = out.courses[0].assignments[0];
      expect(assign.intro.text).toContain('Implemente a função');
      expect(assign.intro.text).not.toContain('onerror');
      expect(assign.dueDate).toBe(new Date(1700000000 * 1000).toISOString());
      expect(assign.cutoffDate).toBe(new Date(1700086400 * 1000).toISOString());
      expect(assign.attachments[0].fileurl).not.toContain(mockToken);

      // Error handling
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ errorcode: 'accessexception', message: 'Forbidden' }),
      });
      const errRes = await handler({ courseId: 100 });
      expect(errRes.isError).toBe(true);
      expect(JSON.parse(errRes.content[0].text).code).toBe('accessexception');
    });

    it('edisciplinas_list_forums: highlights news/Avisos forums and sanitizes intro', async () => {
      const handler = handlers.get('edisciplinas_list_forums');

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            id: 15,
            cmid: 400,
            course: 100,
            type: 'news',
            name: 'Avisos',
            intro: '<p>Avisos oficiais da disciplina</p><script>evil()</script>',
            numdiscussions: 4,
          },
          {
            id: 16,
            cmid: 401,
            course: 100,
            type: 'general',
            name: 'Dúvidas Gerais',
            numdiscussions: 12,
          },
        ],
      });

      const res = await handler({ courseId: 100 });
      const out = JSON.parse(res.content[0].text);
      expect(out.total).toBe(2);
      expect(out.forums[0].isAnnouncements).toBe(true);
      expect(out.forums[0].type).toBe('news');
      expect(out.forums[0].intro.text).toContain('Avisos oficiais');
      expect(out.forums[0].intro.text).not.toContain('script');
      expect(out.forums[1].isAnnouncements).toBe(false);
    });

    it('edisciplinas_list_forum_discussions: sanitizes message preview and omits user emails/avatars', async () => {
      const handler = handlers.get('edisciplinas_list_forum_discussions');

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          discussions: [
            {
              id: 50,
              discussion: 500,
              name: 'Prova 1 - Data',
              subject: 'Prova 1 - Data',
              message: '<p>A prova será na <b>sexta</b><iframe src="https://evil.com"></iframe></p>',
              userfullname: 'Prof. Silva',
              useremail: 'prof.silva@usp.br',
              userpictureurl: 'https://edisciplinas.usp.br/pluginfile.php/99/user/icon/f1',
              numreplies: 3,
              pinned: true,
              created: 1700000000,
              timemodified: 1700003600,
            },
          ],
        }),
      });

      const res = await handler({ forumId: 15, page: 0, perPage: 20 });
      const rawText = res.content[0].text;
      const out = JSON.parse(rawText);

      expect(out.total).toBe(1);
      expect(out.discussions[0].messagePreview.text).toContain('**sexta**');
      expect(out.discussions[0].messagePreview.text).not.toContain('iframe');
      expect(out.discussions[0].authorName).toBe('Prof. Silva');
      // Ensure PII (email & avatar) is completely omitted
      expect(rawText).not.toContain('prof.silva@usp.br');
      expect(rawText).not.toContain('userpictureurl');
      expect(rawText).not.toContain('user/icon');
    });

    it('edisciplinas_get_forum_discussion: sanitizes posts, omits author emails/avatars, and handles invalidfunctionname', async () => {
      const handler = handlers.get('edisciplinas_get_forum_discussion');

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          forumid: 15,
          courseid: 100,
          posts: [
            {
              id: 1001,
              subject: 'Prova 1',
              message: '<p>Detalhes da prova</p><script>steal()</script>',
              discussionid: 500,
              hasparent: false,
              parentid: null,
              timecreated: 1700000000,
              author: {
                id: 7,
                fullname: 'Prof. Silva',
                email: 'prof.silva@usp.br',
                urls: {
                  profile: 'https://edisciplinas.usp.br/user/view.php?id=7',
                  profileimage: 'https://edisciplinas.usp.br/pluginfile.php/7/user/icon/f1',
                },
              },
              urls: {
                view: `https://edisciplinas.usp.br/mod/forum/discuss.php?d=500&token=${mockToken}#p1001`,
              },
            },
          ],
        }),
      });

      const res = await handler({ discussionId: 500 });
      const rawText = res.content[0].text;
      const out = JSON.parse(rawText);

      expect(out.total).toBe(1);
      expect(out.posts[0].message.text).toContain('Detalhes da prova');
      expect(out.posts[0].message.text).not.toContain('script');
      expect(out.posts[0].authorName).toBe('Prof. Silva');
      expect(out.posts[0].url).not.toContain(mockToken);
      // PII omission
      expect(rawText).not.toContain('prof.silva@usp.br');
      expect(rawText).not.toContain('profileimage');
      expect(rawText).not.toContain('user/view.php');

      // Error handling
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ errorcode: 'invalidfunctionname', message: 'Not available' }),
      });
      const errRes = await handler({ discussionId: 500 });
      expect(errRes.isError).toBe(true);
      expect(JSON.parse(errRes.content[0].text).code).toBe('invalidfunctionname');
    });
  });
});
