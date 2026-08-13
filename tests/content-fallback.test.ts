import { describe, it, expect } from '@jest/globals';
import { sanitizeHtml } from '../src/utils/sanitize.js';

describe('Content Fallback and Long HTML', () => {
  describe('Long HTML content survival', () => {
    it('should preserve long section HTML without lossy truncation', () => {
      // Generate a long HTML content (10KB+)
      const longParagraphs = Array.from({ length: 100 }, (_, i) =>
        `<p>Paragraph ${i + 1}: ${'Lorem ipsum dolor sit amet. '.repeat(10)}</p>`
      ).join('');
      const html = `<div class="no-overflow">${longParagraphs}</div>`;

      const result = sanitizeHtml(html);

      // Should contain content from beginning, middle, and end
      expect(result).toContain('Paragraph 1:');
      expect(result).toContain('Paragraph 50:');
      expect(result).toContain('Paragraph 100:');

      // Should be materially complete (not truncated at 500 or 300 chars)
      expect(result.length).toBeGreaterThan(5000);
    });

    it('should preserve long page content HTML', () => {
      const longContent = Array.from({ length: 50 }, (_, i) => {
        return `<h2>Section ${i + 1}</h2><p>${'Content for section. '.repeat(20)}</p>`;
      }).join('');

      const result = sanitizeHtml(longContent);

      expect(result).toContain('## Section 1');
      expect(result).toContain('## Section 50');
      // Materially complete
      expect(result.length).toBeGreaterThan(3000);
    });

    it('should preserve tables with many rows', () => {
      const rows = Array.from({ length: 30 }, (_, i) =>
        `<tr><td>Row ${i + 1} Col 1</td><td>Row ${i + 1} Col 2</td></tr>`
      ).join('');
      const html = `<table>${rows}</table>`;

      const result = sanitizeHtml(html);

      expect(result).toContain('Row 1 Col 1');
      expect(result).toContain('Row 30 Col 2');
    });

    it('should preserve lists with many items', () => {
      const items = Array.from({ length: 50 }, (_, i) =>
        `<li>List item ${i + 1}</li>`
      ).join('');
      const html = `<ul>${items}</ul>`;

      const result = sanitizeHtml(html);

      expect(result).toContain('- List item 1');
      expect(result).toContain('- List item 50');
    });
  });

  describe('Structured content preservation', () => {
    it('should preserve section summary with mixed content', () => {
      const html = `
        <div class="no-overflow">
          <h3>Course Overview</h3>
          <p>This course covers <strong>advanced topics</strong> in computer science.</p>
          <ul>
            <li>Module 1: Algorithms</li>
            <li>Module 2: Data Structures</li>
            <li>Module 3: Complexity Theory</li>
          </ul>
          <p><a href="https://edisciplinas.usp.br/mod/resource/view.php?id=123">Syllabus PDF</a></p>
          <p><em>Note: Attendance is mandatory for all lab sessions.</em></p>
        </div>
      `;

      const result = sanitizeHtml(html);

      expect(result).toContain('### Course Overview');
      expect(result).toContain('**advanced topics**');
      expect(result).toContain('- Module 1: Algorithms');
      expect(result).toContain('[Syllabus PDF](https://edisciplinas.usp.br/mod/resource/view.php?id=123)');
      expect(result).toContain('*Note: Attendance is mandatory');
    });

    it('should preserve label with embedded images and links', () => {
      const html = `
        <div>
          <p><img src="https://edisciplinas.usp.br/pluginfile.php/123/label/intro/banner.png" alt="Course Banner"></p>
          <p>Welcome to the course! Please read the <a href="https://edisciplinas.usp.br/mod/page/view.php?id=456">introduction page</a>.</p>
        </div>
      `;

      const result = sanitizeHtml(html);

      expect(result).toContain('[Image: Course Banner]');
      expect(result).toContain('[introduction page](https://edisciplinas.usp.br/mod/page/view.php?id=456)');
    });

    it('should preserve module description with code blocks', () => {
      const html = `
        <p>For this assignment, write a Python function:</p>
        <pre><code>def fibonacci(n):
    if n <= 1:
        return n
    return fibonacci(n-1) + fibonacci(n-2)</code></pre>
        <p>Submit your solution by Friday.</p>
      `;

      const result = sanitizeHtml(html);

      expect(result).toContain('```');
      expect(result).toContain('def fibonacci');
      expect(result).toContain('Submit your solution');
    });
  });

  describe('Hostile HTML safety', () => {
    it('should strip event handlers from all elements', () => {
      const html = `
        <div onclick="steal()">
          <p onmouseover="track()">Text</p>
          <img src="x" onerror="alert(1)">
          <a href="https://edisciplinas.usp.br/page" onclick="phish()">Link</a>
        </div>
      `;

      const result = sanitizeHtml(html);

      expect(result).not.toContain('onclick');
      expect(result).not.toContain('onmouseover');
      expect(result).not.toContain('onerror');
      expect(result).not.toContain('steal');
      expect(result).not.toContain('track');
      expect(result).not.toContain('alert');
      expect(result).not.toContain('phish');
      expect(result).toContain('Text');
      expect(result).toContain('[Link](https://edisciplinas.usp.br/page)');
    });

    it('should strip nested script tags', () => {
      const html = '<scr<script>ipt>alert(1)</scr</script>ipt>';
      const result = sanitizeHtml(html);
      expect(result).not.toContain('<script>');
      expect(result).not.toContain('</script>');
    });

    it('should strip base tag injection', () => {
      const html = '<base href="https://evil.com/"><a href="page">Link</a>';
      const result = sanitizeHtml(html);
      expect(result).not.toContain('base');
      expect(result).not.toContain('evil.com');
    });

    it('should strip form elements', () => {
      const html = '<form action="https://evil.com"><input name="data"><button>Submit</button></form>';
      const result = sanitizeHtml(html);
      expect(result).not.toContain('form');
      expect(result).not.toContain('input');
      expect(result).not.toContain('button');
    });
  });
});
