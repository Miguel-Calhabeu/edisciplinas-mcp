import { sanitizeHtml, stripHtml, extractUrls, isUrlAllowed } from '../src/utils/sanitize.js';

describe('HTML Sanitization', () => {
  describe('sanitizeHtml', () => {
    it('should strip script tags and content', () => {
      const html = '<p>Hello</p><script>alert("xss")</script><p>World</p>';
      expect(sanitizeHtml(html)).toBe('Hello\nWorld');
    });

    it('should strip style tags', () => {
      const html = '<style>body { color: red; }</style><p>Text</p>';
      expect(sanitizeHtml(html)).toBe('Text');
    });

    it('should preserve headings', () => {
      const html = '<h1>Title</h1><h2>Subtitle</h2>';
      expect(sanitizeHtml(html)).toBe('# Title\n## Subtitle');
    });

    it('should preserve lists', () => {
      const html = '<ul><li>Item 1</li><li>Item 2</li></ul>';
      expect(sanitizeHtml(html)).toBe('- Item 1\n- Item 2');
    });

    it('should preserve ordered lists', () => {
      const html = '<ol><li>First</li><li>Second</li></ol>';
      expect(sanitizeHtml(html)).toBe('1. First\n2. Second');
    });

    it('should preserve links', () => {
      const html = '<a href="https://edisciplinas.usp.br/course">Course</a>';
      expect(sanitizeHtml(html)).toBe('[Course](https://edisciplinas.usp.br/course)');
    });

    it('should handle images', () => {
      const html = '<img src="https://edisciplinas.usp.br/logo.png" alt="Logo">';
      expect(sanitizeHtml(html)).toBe('[Image: Logo]');
    });

    it('should decode HTML entities', () => {
      const html = '<p>&amp; &lt; &gt; &quot;</p>';
      expect(sanitizeHtml(html)).toBe('& < > "');
    });

    it('should handle tables', () => {
      const html = '<table><tr><td>Cell 1</td><td>Cell 2</td></tr></table>';
      expect(sanitizeHtml(html)).toBe('| Cell 1 | Cell 2 |');
    });

    it('should strip dangerous elements', () => {
      const html = '<p>Safe</p><iframe src="evil"></iframe><p>Also safe</p>';
      expect(sanitizeHtml(html)).toBe('Safe\nAlso safe');
    });

    it('should handle empty input', () => {
      expect(sanitizeHtml('')).toBe('');
    });

    it('should handle nested elements', () => {
      const html = '<div><p><strong>Bold</strong> and <em>italic</em></p></div>';
      expect(sanitizeHtml(html)).toBe('**Bold** and *italic*');
    });

    // Hostile HTML tests
    it('should strip event handlers', () => {
      const html = '<p onclick="alert(1)">Text</p>';
      const result = sanitizeHtml(html);
      expect(result).not.toContain('onclick');
      expect(result).toContain('Text');
    });

    it('should strip javascript: URLs', () => {
      const html = '<a href="javascript:alert(1)">Link</a>';
      const result = sanitizeHtml(html);
      expect(result).not.toContain('javascript:');
    });

    it('should strip data: URLs', () => {
      const html = '<img src="data:text/html,<script>alert(1)</script>">';
      const result = sanitizeHtml(html);
      expect(result).not.toContain('data:');
    });

    it('should strip onerror handlers', () => {
      const html = '<img src="x" onerror="alert(1)">';
      const result = sanitizeHtml(html);
      expect(result).not.toContain('onerror');
    });

    it('should handle nested script tags', () => {
      const html = '<scr<script>ipt>alert(1)</scr</script>ipt>';
      const result = sanitizeHtml(html);
      // The outer <script> tags are stripped, leaving text content
      // This is safe as the script tags themselves are removed
      expect(result).not.toContain('<script>');
      expect(result).not.toContain('</script>');
    });

    it('should handle encoded script injection', () => {
      const html = '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>';
      const result = sanitizeHtml(html);
      // Should decode entities but still be safe
      expect(result).toContain('<script>');
      // The actual script tags in the decoded text should be stripped
    });

    it('should strip SVG with script', () => {
      const html = '<svg onload="alert(1)"><script>alert(2)</script></svg>';
      const result = sanitizeHtml(html);
      expect(result).not.toContain('alert');
      expect(result).not.toContain('svg');
    });

    it('should strip form elements', () => {
      const html = '<form action="https://evil.com"><input name="data"><button>Submit</button></form>';
      const result = sanitizeHtml(html);
      expect(result).not.toContain('form');
      expect(result).not.toContain('input');
      expect(result).not.toContain('button');
    });

    it('should strip base tag', () => {
      const html = '<base href="https://evil.com/"><a href="page">Link</a>';
      const result = sanitizeHtml(html);
      expect(result).not.toContain('base');
    });

    it('should handle Moodle section summary with mixed content', () => {
      const html = `<div class="no-overflow">
        <p>Welcome to <strong>MAC0110</strong></p>
        <ul>
          <li>Lecture: Monday 10am</li>
          <li>Lab: Wednesday 2pm</li>
        </ul>
        <p><a href="https://edisciplinas.usp.br/mod/resource/view.php?id=123">Course Material</a></p>
      </div>`;
      const result = sanitizeHtml(html);
      expect(result).toContain('Welcome to **MAC0110**');
      expect(result).toContain('- Lecture: Monday 10am');
      expect(result).toContain('[Course Material](https://edisciplinas.usp.br/mod/resource/view.php?id=123)');
    });

    it('should handle page content with images and links', () => {
      const html = `<h2>Week 1 - Introduction</h2>
        <p><img src="https://edisciplinas.usp.br/pluginfile.php/123/mod_page/content/intro.png" alt="Intro"></p>
        <p>Read chapter 1 from the textbook.</p>
        <p><a href="https://edisciplinas.usp.br/mod/resource/view.php?id=456">Download slides</a></p>`;
      const result = sanitizeHtml(html);
      expect(result).toContain('## Week 1 - Introduction');
      expect(result).toContain('[Image: Intro]');
      expect(result).toContain('Read chapter 1 from the textbook.');
      expect(result).toContain('[Download slides]');
    });
  });

  describe('stripHtml', () => {
    it('should return plain text', () => {
      const html = '<p>Hello <strong>World</strong></p>';
      expect(stripHtml(html)).toBe('Hello World');
    });

    it('should remove images', () => {
      const html = '<p>Text</p><img src="test.png" alt="Img">';
      expect(stripHtml(html)).toBe('Text');
    });
  });

  describe('extractUrls', () => {
    it('should extract href URLs', () => {
      const html = '<a href="https://edisciplinas.usp.br/page">Link</a>';
      expect(extractUrls(html)).toContain('https://edisciplinas.usp.br/page');
    });

    it('should extract src URLs', () => {
      const html = '<img src="https://edisciplinas.usp.br/image.png">';
      expect(extractUrls(html)).toContain('https://edisciplinas.usp.br/image.png');
    });

    it('should filter disallowed URLs', () => {
      const html = '<a href="https://evil.com">Link</a>';
      expect(extractUrls(html)).toHaveLength(0);
    });
  });

  describe('isUrlAllowed', () => {
    it('should allow edisciplinas.usp.br', () => {
      expect(isUrlAllowed('https://edisciplinas.usp.br/page')).toBe(true);
    });

    it('should allow USP subdomains', () => {
      expect(isUrlAllowed('https://www.usp.br/page')).toBe(true);
    });

    it('should reject other domains', () => {
      expect(isUrlAllowed('https://evil.com/page')).toBe(false);
    });

    it('should allow mailto links', () => {
      expect(isUrlAllowed('mailto:user@example.com')).toBe(true);
    });

    it('should allow relative anchors', () => {
      expect(isUrlAllowed('#section')).toBe(true);
    });

    it('should handle empty URL', () => {
      expect(isUrlAllowed('')).toBe(true);
    });
  });
});
