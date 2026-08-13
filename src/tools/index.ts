/**
 * MCP Tools for E-Disciplinas
 *
 * Each tool follows the MCP protocol and provides:
 * - Zod schema validation
 * - Secret redaction
 * - Proper error handling
 * - Source URL provenance
 * - Bounded but materially complete output (no lossy truncation)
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

/** Maximum characters for full HTML fields in tool output (configurable by callers) */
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
  message = message.replace(/[a-f0-9]{32,}/gi, '[REDACTED_TOKEN]');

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
                baseUrl: client.getBaseUrl(),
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

          // Section summary - full content, no lossy truncation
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

            // Module description - full content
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
        // Get module info
        const moduleInfo = await client.getCourseModule(cmid) as any;

        if (!moduleInfo?.cm) {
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

        const cm = moduleInfo.cm;
        const sourceUrl = cm.url && isUrlAllowed(cm.url)
          ? cm.url
          : `${client.getBaseUrl()}/mod/${cm.modname}/view.php?id=${cmid}`;

        // Determine user-facing visibility: uservisible takes precedence
        const userVisible = cm.uservisible !== undefined ? cm.uservisible : toBool(cm.visible);

        // Build response based on module type
        const baseInfo: Record<string, unknown> = {
          type: cm.modname,
          cmid: cm.id,
          name: cm.name,
          visible: userVisible,
          uservisible: userVisible,
          sourceUrl,
        };

        // Extract content based on type
        const content: Record<string, unknown> = {};

        if (cm.contents && cm.contents.length > 0) {
          // Resource with files
          const files = cm.contents
            .filter((c: any) => c.type === 'file')
            .map((f: any) => ({
              filename: f.filename,
              filepath: f.filepath,
              filesize: f.filesize,
              mimetype: f.mimetype,
              fileurl: f.fileurl && isUrlAllowed(f.fileurl) ? f.fileurl : null,
              timemodified: f.timemodified
                ? new Date(f.timemodified * 1000).toISOString()
                : null,
            }));

          if (files.length > 0) {
            content.files = files;
          }

          // Check for embedded content
          const htmlContent = cm.contents.find((c: any) => c.type === 'content');
          if (htmlContent?.content) {
            content.text = boundedText(sanitizeHtml(htmlContent.content));
          }
        }

        // For page module, get full content
        if (cm.modname === 'page') {
          try {
            const pages = await client.getPagesByCourses([courseId]);
            const page = pages.pages.find(p => p.coursemodule === cmid);
            if (page) {
              if (page.intro) content.intro = boundedText(sanitizeHtml(page.intro));
              if (page.content) content.body = boundedText(sanitizeHtml(page.content));
            } else {
              // Fallback: locate module in course contents
              const sections = await client.getCourseContents(courseId);
              for (const section of sections) {
                const mod = section.modules?.find(m => m.id === cmid);
                if (mod) {
                  if (mod.description) content.intro = boundedText(sanitizeHtml(mod.description));
                  if (mod.contents && mod.contents.length > 0) {
                    const htmlContent = mod.contents.find(c => c.type === 'content' && c.content);
                    if (htmlContent?.content) content.body = boundedText(sanitizeHtml(htmlContent.content));
                    // Also extract file metadata
                    const fileEntries = mod.contents.filter(c => c.type === 'file' && c.filename);
                    if (fileEntries.length > 0 && !content.files) {
                      content.files = fileEntries.map(f => ({
                        filename: f.filename,
                        filepath: f.filepath,
                        filesize: f.filesize,
                        mimetype: f.mimetype,
                        fileurl: f.fileurl && isUrlAllowed(f.fileurl) ? f.fileurl : null,
                        timemodified: f.timemodified ? new Date(f.timemodified * 1000).toISOString() : null,
                      }));
                    }
                  }
                  break;
                }
              }
            }
          } catch {
            // Fall back to module info content
          }
        }

        // For resource module, get file info
        if (cm.modname === 'resource') {
          try {
            const resources = await client.getResourcesByCourses([courseId]);
            const resource = resources.resources.find(r => r.coursemodule === cmid);
            if (resource) {
              if (resource.intro) content.intro = boundedText(sanitizeHtml(resource.intro));
              if (resource.contentfiles) {
                content.files = resource.contentfiles.map(f => ({
                  filename: f.filename,
                  filesize: f.filesize,
                  mimetype: f.mimetype,
                  fileurl: f.fileurl && isUrlAllowed(f.fileurl) ? f.fileurl : null,
                }));
              }
            } else {
              // Fallback: locate module in course contents
              const sections = await client.getCourseContents(courseId);
              for (const section of sections) {
                const mod = section.modules?.find(m => m.id === cmid);
                if (mod) {
                  if (mod.description) content.intro = boundedText(sanitizeHtml(mod.description));
                  if (mod.contents && mod.contents.length > 0) {
                    const fileEntries = mod.contents.filter(c => c.type === 'file' && c.filename);
                    if (fileEntries.length > 0) {
                      content.files = fileEntries.map(f => ({
                        filename: f.filename,
                        filepath: f.filepath,
                        filesize: f.filesize,
                        mimetype: f.mimetype,
                        fileurl: f.fileurl && isUrlAllowed(f.fileurl) ? f.fileurl : null,
                        timemodified: f.timemodified ? new Date(f.timemodified * 1000).toISOString() : null,
                      }));
                    }
                  }
                  break;
                }
              }
            }
          } catch {
            // Fall back to module info content
          }
        }

        // For label module, get intro content
        if (cm.modname === 'label') {
          try {
            const labels = await client.getLabelsByCourses([courseId]);
            const label = labels.labels.find(l => l.coursemodule === cmid);
            if (label) {
              if (label.intro) content.intro = boundedText(sanitizeHtml(label.intro));
              if (label.introfiles) {
                content.files = label.introfiles.map((f: any) => ({
                  filename: f.filename,
                  filesize: f.filesize,
                  mimetype: f.mimetype,
                  fileurl: f.fileurl && isUrlAllowed(f.fileurl) ? f.fileurl : null,
                }));
              }
            } else {
              // Fallback: locate module in course contents
              const sections = await client.getCourseContents(courseId);
              for (const section of sections) {
                const mod = section.modules?.find(m => m.id === cmid);
                if (mod) {
                  if (mod.description) content.intro = boundedText(sanitizeHtml(mod.description));
                  if (mod.contents && mod.contents.length > 0) {
                    const htmlContent = mod.contents.find(c => c.type === 'content' && c.content);
                    if (htmlContent?.content) content.body = boundedText(sanitizeHtml(htmlContent.content));
                    // Also extract file metadata
                    const fileEntries = mod.contents.filter(c => c.type === 'file' && c.filename);
                    if (fileEntries.length > 0 && !content.files) {
                      content.files = fileEntries.map(f => ({
                        filename: f.filename,
                        filepath: f.filepath,
                        filesize: f.filesize,
                        mimetype: f.mimetype,
                        fileurl: f.fileurl && isUrlAllowed(f.fileurl) ? f.fileurl : null,
                        timemodified: f.timemodified ? new Date(f.timemodified * 1000).toISOString() : null,
                      }));
                    }
                  }
                  break;
                }
              }
            }
          } catch {
            // Fall back to module info content
          }
        }

        // Generic fallback for other module types
        if (!['page', 'resource', 'label'].includes(cm.modname)) {
          const fallback = buildModuleContentFallback(cm);
          if (Object.keys(fallback).length > 0) {
            content._fallback = fallback;
          }
        }

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              ...baseInfo,
              ...content,
            }, null, 2)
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
        .describe('Custom destination directory (default: ~/.cache/edisciplinas-mcp/downloads)'),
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
                error: error.message,
                fileUrl,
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
