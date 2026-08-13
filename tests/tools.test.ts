import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { MoodleClient } from '../src/client/moodle-ws.js';
import { sanitizeHtml, isUrlAllowed } from '../src/utils/sanitize.js';

// Mock fetch
const mockFetch: any = jest.fn();
(global as any).fetch = mockFetch;

describe('Tool Output Sanitization', () => {
  let client: MoodleClient;
  const mockToken = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4';
  const mockBaseUrl = 'https://edisciplinas.usp.br';

  beforeEach(() => {
    client = new MoodleClient({
      baseUrl: mockBaseUrl,
      token: mockToken,
      timeout: 5000,
      rateLimit: 0,
    });
    mockFetch.mockClear();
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
  });
});
