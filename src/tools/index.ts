/**
 * MCP Tools for E-Disciplinas
 *
 * Each tool follows the MCP protocol and provides:
 * - Zod schema validation
 * - Secret redaction
 * - Proper error handling
 * - Source URL provenance
 * - Bounded output with explicit truncation metadata for long text
 */

import { MoodleClient, MoodleDownloadError } from '../client/moodle-ws.js';
import { sanitizeHtml, isUrlAllowed } from '../utils/sanitize.js';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

/**
 * Normalize Moodle booleanish field (0/1 or true/false) to boolean.
 * After Zod parse with booleanishToInt, value is always number.
 * This helper handles both for defense-in-depth.
 */
function toBool(value: number | boolean | undefined | null): boolean {
  if (value === undefined || value === null) return false;
  return value === 1 || value === true;
}

/** Maximum characters for HTML fields in tool output (configurable by callers) */
const DEFAULT_MAX_HTML_CHARS = 20000;

/**
 * Truncate text with explicit metadata when it exceeds the limit.
 * Returns the text (possibly truncated) and truncation metadata.
 */
function boundedText(text: string, limit: number = DEFAULT_MAX_HTML_CHARS): { text: string; truncated: boolean; originalLength: number } {
  if (text.length <= limit) {
    return { text, truncated: false, originalLength: text.length };
  }
  return {
    text: text.slice(0, limit),
    truncated: true,
    originalLength: text.length,
  };
}

function redactSensitiveText(text: string): string {
  return text.replace(/(?<![A-Za-z0-9])[A-Za-z0-9]{32}(?![A-Za-z0-9])/g, '[REDACTED_TOKEN]');
}

function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.username = '';
    parsed.password = '';
    for (const key of parsed.searchParams.keys()) {
      if (/token|password|secret|credential|api[_-]?key/i.test(key)) {
        parsed.searchParams.set(key, '[REDACTED_TOKEN]');
      }
    }
    return redactSensitiveText(parsed.toString());
  } catch {
    return redactSensitiveText(url);
  }
}

/**
 * Format error for MCP response, redacting secrets
 */
function formatError(error: unknown): { content: Array<{ type: 'text'; text: string }>; isError: boolean } {
  let message: string;
  let code: string | undefined;

  if (error instanceof Error) {
    message = error.message;
    if ('code' in error) {
      code = (error as any).code;
    }
  } else if (typeof error === 'string') {
    message = error;
  } else {
    message = 'Unknown error occurred';
  }

  // Redact any potential tokens from error messages
  message = redactSensitiveText(message);

  return {
    content: [{
      type: 'text' as const,
      text: JSON.stringify({
        error: message,
        code,
        timestamp: new Date().toISOString(),
      }, null, 2),
    }],
    isError: true,
  };
}

/**
 * Build module content fallback for module types without dedicated WS functions.
 * Preserves section summary, availability, label description, module description,
 * and safe contents metadata from core_course_get_contents.
 */
function buildModuleContentFallback(mod: any): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  // Module description (all types may have this)
  if (mod.description) {
    const desc = sanitizeHtml(mod.description);
    result.description = boundedText(desc);
  }

  // Availability text (restriction info)
  if (mod.availability) {
    try {
      result.availability = mod.availability;
    } catch { /* ignore */ }
  }

  // Contents metadata (files, embedded content, etc.)
  if (mod.contents && mod.contents.length > 0) {
    const contentsMeta = mod.contents.map((c: any) => {
      const entry: Record<string, unknown> = { type: c.type };
      if (c.filename) entry.filename = c.filename;
      if (c.filepath) entry.filepath = c.filepath;
      if (c.filesize != null) entry.filesize = c.filesize;
      if (c.mimetype) entry.mimetype = c.mimetype;
      if (c.timemodified) entry.timemodified = new Date(c.timemodified * 1000).toISOString();
      if (c.fileurl && isUrlAllowed(c.fileurl)) entry.fileurl = c.fileurl;
      if (c.content) entry.content = boundedText(sanitizeHtml(c.content));
      if (c.author) entry.author = c.author;
      return entry;
    });
    result.contents = contentsMeta;

    // Check for embedded HTML content
    const htmlContent = mod.contents.find((c: any) => c.type === 'content' && c.content);
    if (htmlContent) {
      result.embeddedContent = boundedText(sanitizeHtml(htmlContent.content));
    }
  }

  // Custom data (some module types use this)
  if (mod.customdata) {
    try {
      result.customdata = mod.customdata;
    } catch { /* ignore */ }
  }

  return result;
}

/**
 * Register all tools with the MCP server using registerTool (not deprecated tool())
 */
export function registerTools(server: McpServer, client: MoodleClient): void {

  // Tool: edisciplinas_diagnose
  server.registerTool('edisciplinas_diagnose', {
    description: 'Diagnostic tool to verify E-Disciplinas connection and capabilities. Shows connection status and capability counts. Never exposes tokens or identity.',
  }, async () => {
      try {
        const siteInfo = await client.getSiteInfo();
        const tokenInfo = client.getTokenInfo();
        const functionNames = siteInfo.functions?.map(f => f.name) ?? [];

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              status: 'connected',
              connection: {
                baseUrl: redactUrl(client.getBaseUrl()),
                tokenConfigured: tokenInfo.configured,
                tokenValid: tokenInfo.valid,
              },
              capabilities: {
                total: functionNames.length,
                hasContents: functionNames.includes('core_course_get_contents'),
                hasPages: functionNames.includes('mod_page_get_pages_by_courses'),
                hasResources: functionNames.includes('mod_resource_get_resources_by_courses'),
                hasLabels: functionNames.includes('mod_label_get_labels_by_courses'),
                hasCourseSearch: functionNames.includes('core_course_search_courses'),
              },
            }, null, 2)
          }],
        };
      } catch (error) {
        return formatError(error);
      }
    }
  );

  // Tool: edisciplinas_list_courses
  server.registerTool('edisciplinas_list_courses', {
    description: 'List courses/disciplines the authenticated user is enrolled in. Returns course metadata including ID, name, dates, and visibility.',
    inputSchema: {
      classification: z.enum(['inprogress', 'past', 'future', 'favourites'])
        .default('inprogress')
        .describe('Timeline filter: inprogress (current), past, future, or favourites'),
      limit: z.number().int().min(1).max(100).default(50)
        .describe('Maximum number of courses to return'),
      offset: z.number().int().min(0).default(0)
        .describe('Offset for pagination'),
    },
  }, async ({ classification, limit, offset }) => {
      try {
        const result = await client.getEnrolledCourses(classification, limit, offset);

        const courses = result.courses.map(course => ({
          id: course.id,
          shortname: course.shortname,
          fullname: course.fullname,
          format: course.format,
          visible: toBool(course.visible),
          startdate: course.startdate ? new Date(course.startdate * 1000).toISOString() : null,
          enddate: course.enddate ? new Date(course.enddate * 1000).toISOString() : null,
          summary: course.summary ? sanitizeHtml(course.summary) : null,
          overviewfiles: course.overviewfiles?.map(f => ({
            filename: f.filename,
            url: isUrlAllowed(f.fileurl) ? f.fileurl : null,
            mimetype: f.mimetype,
          })),
        }));

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              courses,
              pagination: {
                total: courses.length,
                offset,
                limit,
                nextOffset: result.nextoffset != null && result.nextoffset > offset + courses.length ? null : result.nextoffset,
              },
              sourceUrl: `${client.getBaseUrl()}/my/courses.php`,
            }, null, 2)
          }],
        };
      } catch (error) {
        return formatError(error);
      }
    }
  );

  // Tool: edisciplinas_get_course_content
  server.registerTool('edisciplinas_get_course_content', {
    description: 'Get the full course structure with sections, modules, and activities. Shows course organization and available content. Preserves section summaries, availability text, label descriptions, and module descriptions. Custom course format rendering may not be fully representable through this API.',
    inputSchema: {
      courseId: z.number().int().positive()
        .describe('Course ID from list_courses'),
    },
  }, async ({ courseId }) => {
      try {
        const sections = await client.getCourseContents(courseId);

        const result = sections.map(section => {
          const sectionResult: Record<string, unknown> = {
            id: section.id,
            section: section.section,
            name: section.name || `Section ${section.section}`,
            visible: toBool(section.visible),
          };

          // Section summary with explicit truncation metadata when bounded
          if (section.summary) {
            const sanitized = sanitizeHtml(section.summary);
            sectionResult.summary = boundedText(sanitized);
          }

          // Section availability
          if (section.availability) {
            sectionResult.availability = section.availability;
          }

          sectionResult.modules = section.modules?.map(mod => {
            const modResult: Record<string, unknown> = {
              id: mod.id,
              cmid: mod.id,
              name: mod.name,
              modname: mod.modname,
              modplural: mod.modplural,
              visible: toBool(mod.visible),
              uservisible: mod.uservisible,
              url: mod.url && isUrlAllowed(mod.url) ? mod.url : null,
            };

            // Module description with explicit truncation metadata when bounded
            if (mod.description) {
              modResult.description = boundedText(sanitizeHtml(mod.description));
            }

            // Completion data
            if (mod.completiondata) {
              modResult.completion = {
                state: mod.completiondata.state,
                tracked: mod.completiondata.istrackeduser,
              };
            }

            // Contents metadata
            if (mod.contents && mod.contents.length > 0) {
              modResult.contents = mod.contents.map(c => {
                const entry: Record<string, unknown> = {
                  type: c.type,
                };
                if (c.filename) entry.filename = c.filename;
                if (c.filepath) entry.filepath = c.filepath;
                if (c.filesize != null) entry.filesize = c.filesize;
                if (c.mimetype) entry.mimetype = c.mimetype;
                if (c.fileurl && isUrlAllowed(c.fileurl)) entry.fileurl = c.fileurl;
                if (c.content) entry.content = boundedText(sanitizeHtml(c.content));
                if (c.author) entry.author = c.author;
                if (c.timemodified) entry.timemodified = new Date(c.timemodified * 1000).toISOString();
                return entry;
              });
            }

            // Generic content fallback for types without dedicated WS functions
            if (!['page', 'resource'].includes(mod.modname)) {
              const fallback = buildModuleContentFallback(mod);
              if (Object.keys(fallback).length > 0) {
                modResult._fallback = fallback;
              }
            }

            return modResult;
          });

          return sectionResult;
        });

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              courseId,
              sections: result,
              sourceUrl: `${client.getBaseUrl()}/course/view.php?id=${courseId}`,
              note: 'Custom course format rendering HTML may not be fully representable through this API. Content shown is what Moodle WS returns.',
            }, null, 2)
          }],
        };
      } catch (error) {
        return formatError(error);
      }
    }
  );

  // Tool: edisciplinas_get_activity_content
  server.registerTool('edisciplinas_get_activity_content', {
    description: 'Get detailed content of a specific activity or resource. Returns full normalized text for pages (via mod_page_get_pages_by_courses), file info for resources (via mod_resource_get_resources_by_courses), label intro for labels (via mod_label_get_labels_by_courses), and generic content fallback for other module types. All HTML is sanitized for agent consumption.',
    inputSchema: {
      courseId: z.number().int().positive()
        .describe('Course ID'),
      cmid: z.number().int().positive()
        .describe('Course module ID from get_course_content'),
    },
  }, async ({ courseId, cmid }) => {
      try {
        // Step 1: Fetch course contents as authoritative source
        let courseModule: any = null;
        let courseContentAvailable = false;
        try {
          const sections = await client.getCourseContents(courseId);
          for (const section of sections) {
            const mod = section.modules?.find(m => m.id === cmid);
            if (mod) {
              courseModule = mod;
              courseContentAvailable = true;
              break;
            }
          }
        } catch {
          // Course contents fetch failed; will rely on getCourseModule
        }

        // Step 2: Fetch dedicated module info (may have richer metadata)
        let dedicatedModule: any = null;
        let dedicatedAvailable = false;
        try {
          const moduleInfo = await client.getCourseModule(cmid) as any;
          if (moduleInfo?.cm) {
            dedicatedModule = moduleInfo.cm;
            dedicatedAvailable = true;
          }
        } catch {
          // Module info fetch failed; will rely on course contents
        }

        // If neither source found the module, return error
        if (!courseModule && !dedicatedModule) {
          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify({
                error: 'Module not found or not accessible',
                courseId,
                cmid,
              }),
            }],
            isError: true,
          };
        }

        // Step 3: Build authoritative normalized view
        // Course contents is authoritative for visibility; dedicated enriches
        const cm = dedicatedModule || courseModule;
        const modname = cm.modname || courseModule?.modname || 'unknown';
        const name = cm.name || courseModule?.name || 'Unknown';

        // Visibility: course contents wins (it reflects actual user access)
        const userVisible = courseModule
          ? (courseModule.uservisible !== undefined ? courseModule.uservisible : toBool(courseModule.visible))
          : (dedicatedModule?.uservisible !== undefined ? dedicatedModule.uservisible : toBool(dedicatedModule?.visible));

        const sourceUrl = cm.url && isUrlAllowed(cm.url)
          ? cm.url
          : `${client.getBaseUrl()}/mod/${modname}/view.php?id=${cmid}`;

        const baseInfo: Record<string, unknown> = {
          type: modname,
          cmid,
          name,
          visible: userVisible,
          uservisible: userVisible,
          sourceUrl,
        };

        // Step 4: Extract content from authoritative source
        const content: Record<string, unknown> = {};
        const contentSources: string[] = [];

        // Extract from course contents (authoritative)
        if (courseModule) {
          if (courseModule.description) {
            content.intro = boundedText(sanitizeHtml(courseModule.description));
            contentSources.push('course-content:description');
          }
          if (courseModule.contents && courseModule.contents.length > 0) {
            // File metadata
            const fileEntries = courseModule.contents.filter((c: any) => c.type === 'file' && c.filename);
            if (fileEntries.length > 0) {
              content.files = fileEntries.map((f: any) => ({
                filename: f.filename,
                filepath: f.filepath,
                filesize: f.filesize,
                mimetype: f.mimetype,
                fileurl: f.fileurl && isUrlAllowed(f.fileurl) ? f.fileurl : null,
                timemodified: f.timemodified ? new Date(f.timemodified * 1000).toISOString() : null,
              }));
              contentSources.push('course-content:files');
            }
            // Embedded HTML content
            const htmlContent = courseModule.contents.find((c: any) => c.type === 'content' && c.content);
            if (htmlContent?.content) {
              content.text = boundedText(sanitizeHtml(htmlContent.content));
              contentSources.push('course-content:embedded');
            }
          }
        }

        // Step 5: Enrich with dedicated endpoint data
        let dedicatedEnriched = false;

        if (modname === 'page' && dedicatedAvailable) {
          try {
            const pages = await client.getPagesByCourses([courseId]);
            const page = pages.pages.find(p => p.coursemodule === cmid);
            if (page) {
              if (page.intro) {
                content.intro = boundedText(sanitizeHtml(page.intro));
                dedicatedEnriched = true;
              }
              if (page.content) {
                content.body = boundedText(sanitizeHtml(page.content));
                dedicatedEnriched = true;
              }
            }
          } catch {
            // Dedicated endpoint failed; course content already populated
          }
        }

        if (modname === 'resource' && dedicatedAvailable) {
          try {
            const resources = await client.getResourcesByCourses([courseId]);
            const resource = resources.resources.find(r => r.coursemodule === cmid);
            if (resource) {
              if (resource.intro) {
                content.intro = boundedText(sanitizeHtml(resource.intro));
                dedicatedEnriched = true;
              }
              if (resource.contentfiles && resource.contentfiles.length > 0) {
                content.files = resource.contentfiles.map(f => ({
                  filename: f.filename,
                  filesize: f.filesize,
                  mimetype: f.mimetype,
                  fileurl: f.fileurl && isUrlAllowed(f.fileurl) ? f.fileurl : null,
                }));
                dedicatedEnriched = true;
              }
            }
          } catch {
            // Dedicated endpoint failed; course content already populated
          }
        }

        if (modname === 'label' && dedicatedAvailable) {
          try {
            const labels = await client.getLabelsByCourses([courseId]);
            const label = labels.labels.find(l => l.coursemodule === cmid);
            if (label) {
              if (label.intro) {
                content.intro = boundedText(sanitizeHtml(label.intro));
                dedicatedEnriched = true;
              }
              if (label.introfiles && label.introfiles.length > 0) {
                content.files = label.introfiles.map((f: any) => ({
                  filename: f.filename,
                  filesize: f.filesize,
                  mimetype: f.mimetype,
                  fileurl: f.fileurl && isUrlAllowed(f.fileurl) ? f.fileurl : null,
                }));
                dedicatedEnriched = true;
              }
            }
          } catch {
            // Dedicated endpoint failed; course content already populated
          }
        }

        // Step 6: Generic fallback for other module types
        if (!['page', 'resource', 'label'].includes(modname)) {
          const fallbackSource = dedicatedModule || courseModule;
          if (fallbackSource) {
            const fallback = buildModuleContentFallback(fallbackSource);
            if (Object.keys(fallback).length > 0) {
              content._fallback = fallback;
              contentSources.push('generic-fallback');
            }
          }
        }

        // Step 7: Add content availability status
        const result: Record<string, unknown> = {
          ...baseInfo,
          ...content,
        };

        // Add partial content marker if dedicated enrichment failed
        if (!dedicatedEnriched && ['page', 'resource', 'label'].includes(modname)) {
          result.contentAvailability = courseContentAvailable ? 'partial' : 'limited';
          result.partialContent = true;
          result.partialReason = dedicatedAvailable
            ? 'dedicated-endpoint-no-match'
            : 'dedicated-endpoint-unavailable';
        }

        // Add content source provenance
        if (contentSources.length > 0) {
          result._contentSources = contentSources;
        }

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify(result, null, 2)
          }],
        };
      } catch (error) {
        return formatError(error);
      }
    }
  );
  // Tool: edisciplinas_download_file
  server.registerTool('edisciplinas_download_file', {
    description: 'Download a file from a course resource. Validates URL is from configured Moodle HTTPS origin, streams with size cap, derives safe filename, prevents path traversal. Returns file metadata and local path. Token is never exposed.',
    inputSchema: {
      fileUrl: z.string().url()
        .describe('File URL from get_activity_content or get_course_content response'),
      destDir: z.string().optional()
        .describe('Custom destination directory. Default: Linux $XDG_CACHE_HOME/edisciplinas-mcp/downloads (or ~/.cache), macOS ~/Library/Caches/edisciplinas-mcp/downloads, Windows %LOCALAPPDATA%/edisciplinas-mcp/downloads.'),
      filename: z.string().optional()
        .describe('Override filename for saved file'),
    },
  }, async ({ fileUrl, destDir, filename }) => {
      try {
        const result = await client.downloadFile(fileUrl, destDir, filename);

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              status: 'downloaded',
              filename: result.filename,
              filepath: result.filepath,
              size: result.size,
              mimetype: result.mimetype,
            }, null, 2)
          }],
        };
      } catch (error) {
        if (error instanceof MoodleDownloadError) {
          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify({
                error: redactSensitiveText(error.message),
                fileUrl: redactUrl(fileUrl),
              }, null, 2),
            }],
            isError: true,
          };
        }
        return formatError(error);
      }
    }
  );

  // Tool: edisciplinas_search_courses
  server.registerTool('edisciplinas_search_courses', {
    description: 'Search for courses by name or code. Attempts server-side search via core_course_search_courses first; falls back to filtering enrolled courses if that function is unavailable. Search scope depends on Moodle capabilities.',
    inputSchema: {
      query: z.string().min(2)
        .describe('Search term (course name or code)'),
      limit: z.number().int().min(1).max(100).default(20)
        .describe('Maximum results'),
    },
  }, async ({ query, limit }) => {
      try {
        // Try server-side search first
        try {
          const result = await client.searchCourses(query, limit);
          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify({
                query,
                results: result.courses.map(course => ({
                  id: course.id,
                  shortname: course.shortname,
                  fullname: course.fullname,
                  visible: toBool(course.visible),
                })),
                total: result.courses.length,
                searchMethod: 'server-side (core_course_search_courses)',
              }, null, 2)
            }],
          };
        } catch (err: any) {
          // If function not available or parameter error, fall back to enrolled-course filtering
          if (err?.code === 'invalidfunctionname' || err?.code === 'invalidrecord' || err?.code === 'invalidparameter') {
            const result = await client.getEnrolledCourses('inprogress', 100, 0);
            // Normalize for Unicode/diacritic-robust matching (Portuguese: Segurança = Seguranca)
            const normalizeForSearch = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            const normalizedQuery = normalizeForSearch(query);
            const filtered = result.courses.filter(course => {
              const searchStr = `${course.shortname} ${course.fullname}`;
              return normalizeForSearch(searchStr).includes(normalizedQuery);
            }).slice(0, limit);

            return {
              content: [{
                type: 'text' as const,
                text: JSON.stringify({
                  query,
                  results: filtered.map(course => ({
                    id: course.id,
                    shortname: course.shortname,
                    fullname: course.fullname,
                    visible: toBool(course.visible),
                  })),
                  total: filtered.length,
                  searchMethod: 'enrolled-course filter (core_course_search_courses unavailable)',
                  note: 'Server-side search not available; limited to enrolled courses only.',
                }, null, 2)
              }],
            };
          }
          throw err;
        }
      } catch (error) {
        return formatError(error);
      }
    }
  );
}
