/**
 * HTML sanitization for agent consumption
 *
 * Converts HTML to clean, readable text while:
 * - Stripping dangerous elements (script, style, iframe, etc.)
 * - Preserving structure (headings, lists, tables, links)
 * - Treating content as untrusted data
 * - Never executing embedded instructions
 * - Using structural stack for proper nesting
 * - Preserving provenance and safe links
 */

// Elements to completely remove (with content)
const REMOVE_ELEMENTS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'applet',
  'form', 'input', 'textarea', 'select', 'button',
  'noscript', 'noembed', 'noframes',
  'svg', 'math', 'canvas', 'base', 'template',
]);

// Named entities common in Portuguese course content. Case-sensitive: &Aacute; is not &aacute;
const LATIN1_ENTITY_NAMES = (
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr ' +
  'deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest ' +
  'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ' +
  'ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig ' +
  'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml ' +
  'eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'
).split(' ');
const NAMED_ENTITIES = new Map<string, string>([
  ...LATIN1_ENTITY_NAMES.map((name, i): [string, string] => [name, String.fromCharCode(160 + i)]),
  ['nbsp', ' '], ['shy', ''],
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"],
  ['ndash', '–'], ['mdash', '—'], ['lsquo', '‘'], ['rsquo', '’'], ['ldquo', '“'], ['rdquo', '”'],
  ['bull', '•'], ['hellip', '…'], ['euro', '€'], ['rarr', '→'], ['larr', '←'],
  ['le', '≤'], ['ge', '≥'], ['ne', '≠'],
]);

function decodeEntities(text: string): string {
  return text.replace(/&(#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi, (match, entity: string) => {
    if (!entity.startsWith('#')) {
      return NAMED_ENTITIES.get(entity) ?? NAMED_ENTITIES.get(entity.toLowerCase()) ?? match;
    }
    const isHex = entity[1].toLowerCase() === 'x';
    const code = isHex ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return code <= 0x10FFFF ? String.fromCodePoint(code) : match;
  });
}

/**
 * Check if a URL is allowed
 */
export function isUrlAllowed(url: string): boolean {
  if (!url) return true;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#') || /^mailto:/i.test(trimmed)) {
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') {
    return false;
  }

  if (parsed.username || parsed.password) {
    return false;
  }

  const hostname = parsed.hostname.toLowerCase();
  return hostname === 'usp.br' || hostname.endsWith('.usp.br');
}

/**
 * Sanitize a URL for safe inclusion in a Markdown link `[text](url)`
 */
function sanitizeMarkdownUrl(url: string): string {
  return url
    .trim()
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\s/g, ch => encodeURIComponent(ch));
}

/**
 * Extract href attribute from tag string
 */
function getAttr(tag: string, name: string): string | null {
  // Match name="value" or name='value' (case-insensitive)
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i'));
  return match ? match[1] : null;
}

/**
 * Extract text from HTML with structure preservation using a structural stack
 * for proper nesting of anchors and other elements.
 */
export function sanitizeHtml(html: string): string {
  if (!html) return '';

  // Strip HTML comments (including unclosed comments) before tokenizing
  const cleanedHtml = html.replace(/<!--[\s\S]*?(?:-->|$)/g, '');

  const result: string[] = [];
  let currentLine = '';
  let inRemoveElement = false;
  let removeDepth = 0;
  let inPre = false;

  // Structural stack for proper nesting
  type StackEntry =
    | { tag: 'a'; href?: string }
    | { tag: 'ul'; listIndex?: number }
    | { tag: 'ol'; listIndex?: number };
  const stack: StackEntry[] = [];

  function popMatchingTag<T extends StackEntry['tag']>(
    tag: T,
  ): Extract<StackEntry, { tag: T }> | undefined {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].tag === tag) {
        const [entry] = stack.splice(i, 1);
        return entry as Extract<StackEntry, { tag: T }>;
      }
    }
    return undefined;
  }

  // Simple HTML tokenizer
  const tagPattern = /<\/?([a-zA-Z][a-zA-Z0-9]*)[^>]*\/?>/g;

  function flushLine() {
    if (currentLine.trim()) {
      result.push(currentLine.trim());
    }
    currentLine = '';
  }

  // Process the HTML
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tagPattern.exec(cleanedHtml)) !== null) {
    // Add text before this tag
    const textBefore = cleanedHtml.slice(lastIndex, match.index);
    if (textBefore && !inRemoveElement) {
      const decoded = decodeEntities(textBefore);
      if (inPre) {
        currentLine += decoded;
      } else {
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
        flushLine();
        break;

      case 'hr':
        flushLine();
        result.push('---');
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
          const href = decodeEntities(getAttr(fullTag, 'href') ?? '');
          // Push onto stack
          stack.push({ tag: 'a', href: href || undefined });
          if (href && isUrlAllowed(href)) {
            currentLine += '[';
          }
        } else {
          // Pop matching anchor from stack and close
          const entry = popMatchingTag('a');
          if (entry?.href && isUrlAllowed(entry.href)) {
            currentLine += `](${sanitizeMarkdownUrl(entry.href)})`;
          } else if (entry && currentLine.endsWith('[')) {
            // Remove the opening bracket if no content
            currentLine = currentLine.slice(0, -1);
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
            const level = parseInt(tagName[1]);
            const prefix = '#'.repeat(level);
            result.push(`${prefix} ${currentLine.trim()}`);
          }
          currentLine = '';
        } else {
          flushLine();
        }
        break;

      case 'p':
      case 'div':
      case 'section':
      case 'article':
        if (isClosing || !isSelfClosing) {
          flushLine();
        }
        break;

      case 'ul':
        if (isClosing) {
          flushLine();
          popMatchingTag('ul');
        } else {
          stack.push({ tag: 'ul' });
        }
        break;

      case 'ol':
        if (isClosing) {
          flushLine();
          popMatchingTag('ol');
        } else {
          stack.push({ tag: 'ol' });
        }
        break;

      case 'li': {
        if (isClosing) {
          flushLine();
        } else {
          flushLine();
          // Find enclosing list type and track index
          const enclosingList = [...stack].reverse().find(
            (s): s is { tag: 'ul' | 'ol'; listIndex?: number } =>
              s.tag === 'ul' || s.tag === 'ol',
          );
          const listType = enclosingList?.tag || 'ul';
          if (listType === 'ol') {
            // Track ordered list index via stack entry
            if (enclosingList) {
              enclosingList.listIndex = (enclosingList.listIndex || 0) + 1;
            }
            const idx = enclosingList?.listIndex || 1;
            currentLine = `  ${idx}. `;
          } else {
            currentLine = '  - ';
          }
        }
        break;
      }

      case 'table':
        if (isClosing) {
          flushLine();
        }
        break;

      case 'tr':
        if (isClosing) {
          flushLine();
        } else {
          flushLine();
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
          flushLine();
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
          flushLine();
        }
        break;

      case 'b':
      case 'strong':
        if (!isClosing) {
          currentLine += '**';
        } else {
          currentLine += '**';
        }
        break;

      case 'i':
      case 'em':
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
  const remaining = cleanedHtml.slice(lastIndex);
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
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Strip all HTML tags (for simple text extraction)
 */
export function stripHtml(html: string): string {
  if (!html) return '';
  return sanitizeHtml(html)
    .replace(/\[Image[^\]]*\]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s+/gm, '')
    .replace(/^---$/gm, '')
    .replace(/^\s*-\s+/gm, '')
    .replace(/^```$/gm, '')
    .replace(/[*`|]/g, '')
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
