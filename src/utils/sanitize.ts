/**
 * HTML sanitization for agent consumption
 * 
 * Converts HTML to clean, readable text while:
 * - Stripping dangerous elements (script, style, iframe, etc.)
 * - Preserving structure (headings, lists, tables, links)
 * - Treating content as untrusted data
 * - Never executing embedded instructions
 */

// Elements to completely remove (with content)
const REMOVE_ELEMENTS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'applet',
  'form', 'input', 'textarea', 'select', 'button',
  'noscript', 'noembed', 'noframes',
  'svg', 'math', 'canvas',
]);

// Elements that should have their content preserved
const PRESERVE_CONTENT_ELEMENTS = new Set([
  'div', 'span', 'p', 'section', 'article', 'main', 'aside',
  'header', 'footer', 'nav', 'figure', 'figcaption',
  'blockquote', 'pre', 'code',
]);

// Inline elements (don't add newlines)
const INLINE_ELEMENTS = new Set([
  'a', 'abbr', 'acronym', 'b', 'bdo', 'big', 'br', 'cite',
  'code', 'dfn', 'em', 'i', 'img', 'input', 'kbd', 'label',
  'map', 'object', 'output', 'q', 'samp', 'select', 'small',
  'span', 'strong', 'sub', 'sup', 'textarea', 'tt', 'u', 'var',
]);

// URL allowlist for links and images
const ALLOWED_URL_PATTERNS = [
  /^https?:\/\/edisciplinas\.usp\.br/i,
  /^https?:\/\/www\.usp\.br/i,
  /^https?:\/\/[\w-]+\.usp\.br/i,
  /^mailto:/i,
  /^#/i, // relative anchors
];

/**
 * Check if a URL is allowed
 */
export function isUrlAllowed(url: string): boolean {
  if (!url) return true;
  return ALLOWED_URL_PATTERNS.some(pattern => pattern.test(url));
}

/**
 * Extract text from HTML with structure preservation
 */
export function sanitizeHtml(html: string): string {
  if (!html) return '';

  // State tracking
  const result: string[] = [];
  let currentLine = '';
  let inRemoveElement = false;
  let removeDepth = 0;
  let listType: 'ul' | 'ol' | null = null;
  let listIndex = 0;
  let inTable = false;
  let inPre = false;
  let inHeading = false;
  let headingLevel = 0;

  // Simple HTML tokenizer (not a full parser, but handles common Moodle HTML)
  const tagPattern = /<\/?([a-zA-Z][a-zA-Z0-9]*)[^>]*\/?>/g;
  const entityPattern = /&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi;

  // Decode HTML entities
  function decodeEntities(text: string): string {
    return text.replace(entityPattern, (match, entity) => {
      switch (entity) {
        case 'amp': return '&';
        case 'lt': return '<';
        case 'gt': return '>';
        case 'quot': return '"';
        case 'apos': return "'";
        default: {
          // Numeric entities
          const num = entity.startsWith('x')
            ? parseInt(entity.slice(1), 16)
            : parseInt(entity, 10);
          return isNaN(num) ? match : String.fromCharCode(num);
        }
      }
    });
  }

  // Extract attribute value
  function getAttr(tag: string, name: string): string | null {
    const match = tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`));
    return match ? match[1] : null;
  }

  // Process the HTML
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tagPattern.exec(html)) !== null) {
    // Add text before this tag
    const textBefore = html.slice(lastIndex, match.index);
    if (textBefore && !inRemoveElement) {
      const decoded = decodeEntities(textBefore);
      if (inPre) {
        currentLine += decoded;
      } else {
        // Collapse whitespace
        const collapsed = decoded.replace(/\s+/g, ' ');
        if (collapsed.trim()) {
          currentLine += collapsed;
        }
      }
    }
    lastIndex = match.index + match[0].length;

    const fullTag = match[0];
    const tagName = match[1].toLowerCase();
    const isClosing = fullTag.startsWith('</');
    const isSelfClosing = fullTag.endsWith('/>') || 
      ['br', 'hr', 'img', 'input', 'meta', 'link'].includes(tagName);

    // Handle remove elements
    if (REMOVE_ELEMENTS.has(tagName)) {
      if (isClosing) {
        removeDepth--;
        if (removeDepth <= 0) {
          inRemoveElement = false;
          removeDepth = 0;
        }
      } else if (!isSelfClosing) {
        inRemoveElement = true;
        removeDepth++;
      }
      continue;
    }

    if (inRemoveElement) continue;

    // Process tags
    switch (tagName) {
      case 'br':
        if (currentLine.trim()) {
          result.push(currentLine.trim());
        }
        currentLine = '';
        break;

      case 'hr':
        if (currentLine.trim()) {
          result.push(currentLine.trim());
        }
        result.push('---');
        currentLine = '';
        break;

      case 'img': {
        const src = getAttr(fullTag, 'src');
        const alt = getAttr(fullTag, 'alt') || '';
        if (src && isUrlAllowed(src)) {
          currentLine += alt ? `[Image: ${alt}]` : '[Image]';
        }
        break;
      }

      case 'a': {
        if (!isClosing) {
          const href = getAttr(fullTag, 'href');
          if (href && isUrlAllowed(href)) {
            // We'll add the link after processing the content
            currentLine += '[';
          }
        } else {
          // Closing anchor - we'll add the URL after
          const hrefMatch = html.slice(
            Math.max(0, match.index - 500),
            match.index
          ).match(/href\s*=\s*["']([^"']*)["']/);
          if (hrefMatch && isUrlAllowed(hrefMatch[1])) {
            currentLine += `](${hrefMatch[1]})`;
          } else {
            currentLine += ']';
          }
        }
        break;
      }

      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        if (isClosing) {
          if (currentLine.trim()) {
            const prefix = '#'.repeat(headingLevel);
            result.push(`${prefix} ${currentLine.trim()}`);
          }
          currentLine = '';
          inHeading = false;
          headingLevel = 0;
        } else {
          if (currentLine.trim()) {
            result.push(currentLine.trim());
          }
          currentLine = '';
          inHeading = true;
          headingLevel = parseInt(tagName[1]);
        }
        break;

      case 'p':
      case 'div':
      case 'section':
      case 'article':
        if (isClosing) {
          if (currentLine.trim()) {
            result.push(currentLine.trim());
          }
          currentLine = '';
        } else {
          if (currentLine.trim()) {
            result.push(currentLine.trim());
          }
          currentLine = '';
        }
        break;

      case 'ul':
        if (isClosing) {
          listType = null;
          if (currentLine.trim()) {
            result.push(currentLine.trim());
          }
          currentLine = '';
        } else {
          listType = 'ul';
          listIndex = 0;
        }
        break;

      case 'ol':
        if (isClosing) {
          listType = null;
          if (currentLine.trim()) {
            result.push(currentLine.trim());
          }
          currentLine = '';
        } else {
          listType = 'ol';
          listIndex = 0;
        }
        break;

      case 'li':
        if (isClosing) {
          if (currentLine.trim()) {
            result.push(currentLine.trim());
          }
          currentLine = '';
        } else {
          if (currentLine.trim()) {
            result.push(currentLine.trim());
          }
          listIndex++;
          const bullet = listType === 'ol' ? `${listIndex}. ` : '- ';
          currentLine = `  ${bullet}`;
        }
        break;

      case 'table':
        if (isClosing) {
          inTable = false;
          if (currentLine.trim()) {
            result.push(currentLine.trim());
          }
          currentLine = '';
        } else {
          inTable = true;
        }
        break;

      case 'tr':
        if (isClosing) {
          if (currentLine.trim()) {
            result.push(currentLine.trim());
          }
          currentLine = '';
        } else {
          if (currentLine.trim()) {
            result.push(currentLine.trim());
          }
          currentLine = '| ';
        }
        break;

      case 'td':
      case 'th':
        if (isClosing) {
          currentLine += ' | ';
        }
        break;

      case 'pre':
        if (isClosing) {
          inPre = false;
          if (currentLine.trim()) {
            result.push(`\`\`\`\n${currentLine.trim()}\n\`\`\``);
          }
          currentLine = '';
        } else {
          if (currentLine.trim()) {
            result.push(currentLine.trim());
          }
          currentLine = '';
          inPre = true;
        }
        break;

      case 'blockquote':
        if (isClosing) {
          if (currentLine.trim()) {
            result.push(`> ${currentLine.trim()}`);
          }
          currentLine = '';
        } else {
          if (currentLine.trim()) {
            result.push(currentLine.trim());
          }
          currentLine = '';
        }
        break;

      case 'b':
      case 'strong':
        // Markdown bold
        if (!isClosing) {
          currentLine += '**';
        } else {
          currentLine += '**';
        }
        break;

      case 'i':
      case 'em':
        // Markdown italic
        if (!isClosing) {
          currentLine += '*';
        } else {
          currentLine += '*';
        }
        break;

      case 'code':
        if (!inPre) {
          if (!isClosing) {
            currentLine += '`';
          } else {
            currentLine += '`';
          }
        }
        break;
    }
  }

  // Add any remaining text
  const remaining = html.slice(lastIndex);
  if (remaining && !inRemoveElement) {
    const decoded = decodeEntities(remaining);
    const collapsed = decoded.replace(/\s+/g, ' ');
    if (collapsed.trim()) {
      currentLine += collapsed;
    }
  }

  if (currentLine.trim()) {
    result.push(currentLine.trim());
  }

  // Clean up the result
  return result
    .filter(line => line.length > 0)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n') // Collapse multiple blank lines
    .trim();
}

/**
 * Strip all HTML tags (for simple text extraction)
 */
export function stripHtml(html: string): string {
  if (!html) return '';
  return sanitizeHtml(html)
    .replace(/\[Image[^\]]*\]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // Keep link text only
    .replace(/[#*`>|-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract URLs from HTML
 */
export function extractUrls(html: string): string[] {
  const urls: string[] = [];
  const urlPattern = /(?:href|src)\s*=\s*["']([^"']+)["']/gi;
  let match;

  while ((match = urlPattern.exec(html)) !== null) {
    const url = match[1];
    if (isUrlAllowed(url)) {
      urls.push(url);
    }
  }

  return [...new Set(urls)];
}
