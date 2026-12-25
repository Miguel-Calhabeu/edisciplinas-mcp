/**
 * MCP Tools for E-Disciplinas
 *
 * Each tool follows the MCP protocol and provides:
 * - Zod schema validation
 * - MCP tool annotations (read-only / non-destructive hints)
 * - Secret redaction (exact token + regex + URL query params)
 * - Proper error handling with actionable hints
 * - Source URL provenance
 * - Bounded output with explicit truncation metadata for long text
 */

import {
  MoodleClient,
  MoodleCourseModule,
  MoodleDownloadError,
  MoodleTimeoutError,
  OVERDUE_WINDOW_DAYS,
} from '../client/moodle-ws.js';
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

/** Maximum characters for HTML/text fields in tool output */
const DEFAULT_MAX_HTML_CHARS = 20000;
const FORUM_PREVIEW_MAX_CHARS = 2000;

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const DOWNLOAD_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

/**
 * Truncate text with explicit metadata when it exceeds the limit.
 * Returns the text (possibly truncated) and truncation metadata.
 */
function boundedText(
  text: string,
  limit: number = DEFAULT_MAX_HTML_CHARS
): { text: string; truncated: boolean; originalLength: number } {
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

function redactUrl(url: string, extraRedactor?: (text: string) => string): string {
  const applyRedactors = (value: string): string => {
    const withExtra = extraRedactor ? extraRedactor(value) : value;
    return redactSensitiveText(withExtra);
  };

  try {
    const parsed = new URL(url);
    parsed.username = '';
    parsed.password = '';
    for (const key of parsed.searchParams.keys()) {
      if (/token|password|secret|credential|api[_-]?key/i.test(key)) {
        parsed.searchParams.set(key, '[REDACTED_TOKEN]');
      }
    }
    return applyRedactors(parsed.toString());
  } catch {
    return applyRedactors(url);
  }
}

function getErrorHint(code: string | undefined, isTimeout: boolean): string | undefined {
  if (isTimeout) {
    return 'Request timed out. Check network connectivity or try again later; Moodle may be responding slowly.';
  }
  switch (code) {
    case 'invalidtoken':
    case 'requireloginerror':
      return 'Your Moodle token may be invalid or expired. Run "npx edisciplinas-mcp setup" to configure a new Moodle mobile web service token.';
    case 'accessexception':
      return 'Access denied by Moodle. Verify you are enrolled in this course and that the Moodle mobile web service is enabled for your account.';
    case 'nopermissions':
      return 'Your Moodle account does not have permission to access this resource or perform this action.';
    case 'invalidfunctionname':
      return 'This Moodle Web Service function is not enabled on the server. Run "edisciplinas_diagnose" to inspect available capabilities.';
    default:
      return undefined;
  }
}

/**
 * Build module content fallback for module types without dedicated WS functions.
 * Preserves availability, customdata, embedded content, and optionally description/contents.
 */
function buildModuleContentFallback(
  mod: any,
  resolveLink: (modname: string, content: any) => Record<string, unknown>,
  options: { includeDescriptionAndContents?: boolean } = {}
): Record<string, unknown> {
  const { includeDescriptionAndContents = true } = options;
  const result: Record<string, unknown> = {};

  if (includeDescriptionAndContents && mod.description) {
    const desc = sanitizeHtml(mod.description);
    result.description = boundedText(desc);
  }

  // Availability text (restriction info)
  if (mod.availabilityinfo) {
    result.availabilityInfo = boundedText(sanitizeHtml(mod.availabilityinfo));
  }
  if (mod.availability) {
    result.availability = boundedText(String(mod.availability));
  }

  // Contents metadata (files, embedded content, etc.)
  if (mod.contents && mod.contents.length > 0) {
    if (includeDescriptionAndContents) {
      const contentsMeta = mod.contents.map((c: any) => {
        const entry: Record<string, unknown> = { type: c.type };
        if (c.filename) entry.filename = c.filename;
        if (c.filepath) entry.filepath = c.filepath;
        if (c.filesize != null) entry.filesize = c.filesize;
        if (c.mimetype) entry.mimetype = c.mimetype;
        if (c.timemodified) entry.timemodified = new Date(c.timemodified * 1000).toISOString();
        Object.assign(entry, resolveLink(mod.modname, c));
        if (c.content) entry.content = boundedText(sanitizeHtml(c.content));
        if (c.author) entry.author = c.author;
        return entry;
      });
      result.contents = contentsMeta;
    }

    // Check for embedded HTML content
    const htmlContent = mod.contents.find((c: any) => c.type === 'content' && c.content);
    if (htmlContent) {
      result.embeddedContent = boundedText(sanitizeHtml(htmlContent.content));
    }
  }

  // Custom data (some module types use this)
  if (mod.customdata) {
    result.customdata = boundedText(String(mod.customdata));
  }

  return result;
}

/**
 * Register all tools with the MCP server using registerTool (not deprecated tool())
 */
export function registerTools(server: McpServer, client: MoodleClient): void {
  const redactText = (text: string): string => {
    const clientRedacted = typeof client.redactToken === 'function'
      ? client.redactToken(text)
      : text;
    return redactSensitiveText(clientRedacted);
  };

  const safeRedactUrl = (url: string): string => redactUrl(url, redactText);

  const safeAllowedUrl = (url: string | null | undefined): string | null => {
    if (!url || !isUrlAllowed(url)) return null;
    return safeRedactUrl(url);
  };

  /**
   * Link of a module content entry. "url" activities exist only to point somewhere,
   * usually outside USP (video, Drive, article), so their target is reported and flagged
   * as external. The server never fetches it: downloads stay restricted to Moodle.
   */
  const resolveLink = (modname: string, content: { type?: string; fileurl?: string }): Record<string, unknown> => {
    if (!content.fileurl) return {};
    const allowed = safeAllowedUrl(content.fileurl);
    if (allowed) return { fileurl: allowed };
    if (modname !== 'url' || content.type !== 'url') return {};
    try {
      const { protocol } = new URL(content.fileurl);
      if (protocol !== 'https:' && protocol !== 'http:') return {};
    } catch {
      return {};
    }
    return { fileurl: safeRedactUrl(content.fileurl), external: true };
  };

  /**
   * Format error for MCP response, redacting exact token and regex patterns + adding actionable hints
   */
  const formatError = (error: unknown): { content: Array<{ type: 'text'; text: string }>; isError: boolean } => {
    let message: string;
    let code: string | undefined;
    let isTimeout = false;

    if (error instanceof MoodleTimeoutError) {
      message = error.message;
      code = 'timeout';
      isTimeout = true;
    } else if (error instanceof Error) {
      message = error.message;
      if ('code' in error && typeof (error as any).code === 'string') {
        code = (error as any).code;
      }
      if (error.name === 'AbortError' || error.name === 'MoodleTimeoutError' || /timed?\s*out/i.test(message)) {
        isTimeout = true;
        code = code ?? 'timeout';
      }
    } else if (typeof error === 'string') {
      message = error;
    } else {
      message = 'Unknown error occurred';
    }

    message = redactText(message);
    const hint = getErrorHint(code, isTimeout);

    const payload: Record<string, unknown> = {
      error: message,
      code,
      ...(hint ? { hint } : {}),
      timestamp: new Date().toISOString(),
    };

    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify(payload, null, 2),
      }],
      isError: true,
    };
  };

  // Tool: edisciplinas_diagnose
  server.registerTool('edisciplinas_diagnose', {
    description: 'Diagnostic tool to verify E-Disciplinas connection and capabilities. Shows connection status and capability counts. Never exposes tokens or identity.',
    annotations: READ_ONLY_ANNOTATIONS,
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
              baseUrl: safeRedactUrl(client.getBaseUrl()),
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
              hasCalendar:
                functionNames.includes('core_calendar_get_action_events_by_timesort') ||
                functionNames.includes('core_calendar_get_calendar_upcoming_view'),
              hasAssignments: functionNames.includes('mod_assign_get_assignments'),
              hasForums: functionNames.includes('mod_forum_get_forums_by_courses'),
              hasGrades:
                functionNames.includes('gradereport_user_get_grade_items') ||
                functionNames.includes('gradereport_overview_get_course_grades'),
            },
          }, null, 2),
        }],
      };
    } catch (error) {
      return formatError(error);
    }
  });

  // Tool: edisciplinas_list_courses
  server.registerTool('edisciplinas_list_courses', {
    description: 'List courses/disciplines the authenticated user is enrolled in. Returns course metadata including ID, name, dates, visibility, and progress when available.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      classification: z.enum(['all', 'inprogress', 'past', 'future', 'favourites'])
        .default('inprogress')
        .describe('Timeline filter: all, inprogress (current), past, future, or favourites'),
      limit: z.number().int().min(1).max(100).default(50)
        .describe('Maximum number of courses to return'),
      offset: z.number().int().min(0).default(0)
        .describe('Offset for pagination'),
    },
  }, async ({ classification, limit, offset }) => {
    try {
      const result = await client.getEnrolledCourses(
        classification,
        limit,
        offset
      );

      const courses = result.courses.map(course => {
        const entry: Record<string, unknown> = {
          id: course.id,
          shortname: course.shortname,
          fullname: course.fullname,
          format: course.format,
          visible: toBool(course.visible),
          startdate: course.startdate ? new Date(course.startdate * 1000).toISOString() : null,
          enddate: course.enddate ? new Date(course.enddate * 1000).toISOString() : null,
          summary: course.summary ? boundedText(sanitizeHtml(course.summary)) : null,
          overviewfiles: course.overviewfiles?.map(f => ({
            filename: f.filename,
            url: safeAllowedUrl(f.fileurl),
            mimetype: f.mimetype,
          })),
        };
        if (course.progress !== undefined) entry.progress = course.progress;
        if (course.completed !== undefined) entry.completed = course.completed;
        if (course.isfavourite !== undefined) entry.isfavourite = course.isfavourite;
        return entry;
      });

      const nextOffset =
        courses.length < limit || result.nextoffset == null || result.nextoffset <= offset
          ? null
          : result.nextoffset;

      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            courses,
            pagination: {
              total: courses.length,
              offset,
              limit,
              nextOffset,
            },
            sourceUrl: safeRedactUrl(`${client.getBaseUrl()}/my/courses.php`),
          }, null, 2),
        }],
      };
    } catch (error) {
      return formatError(error);
    }
  });

  // Tool: edisciplinas_get_course_content
  server.registerTool('edisciplinas_get_course_content', {
    description: 'Get the full course structure with sections, modules, and activities. Supports optional sectionNumber and modname filters. Preserves section summaries, availability text, label descriptions, and module descriptions. Custom course format rendering may not be fully representable through this API.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      courseId: z.number().int().positive()
        .describe('Course ID from list_courses'),
      sectionNumber: z.number().int().min(0).optional()
        .describe('Optional section number filter (e.g., 0 for General)'),
      modname: z.string().min(1).optional()
        .describe('Optional module type filter (e.g., "resource", "assign", "forum", "page")'),
    },
  }, async ({ courseId, sectionNumber, modname }) => {
    try {
      const sections = await client.getCourseContents(courseId);
      const normalizedModname = modname?.toLowerCase();

      const filteredSections = sections.filter(section => {
        if (sectionNumber !== undefined && section.section !== sectionNumber) {
          return false;
        }
        return true;
      });

      const result = filteredSections
        .map(section => {
          const rawModules = section.modules ?? [];
          const matchedModules = normalizedModname
            ? rawModules.filter(mod => mod.modname.toLowerCase() === normalizedModname)
            : rawModules;

          if (normalizedModname && matchedModules.length === 0) {
            return null;
          }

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

          if (section.availabilityinfo) {
            sectionResult.availabilityInfo = boundedText(sanitizeHtml(section.availabilityinfo));
          }

          // Section availability (bounded)
          if (section.availability) {
            sectionResult.availability = boundedText(section.availability);
          }

          sectionResult.modules = matchedModules.map(mod => {
            const modResult: Record<string, unknown> = {
              id: mod.id,
              cmid: mod.id,
              name: mod.name,
              modname: mod.modname,
              modplural: mod.modplural,
              visible: toBool(mod.visible),
              uservisible: mod.uservisible,
              url: safeAllowedUrl(mod.url),
            };

            if (mod.instance != null) {
              modResult.instance = mod.instance;
            }

            // Module description with explicit truncation metadata when bounded
            if (mod.description) {
              modResult.description = boundedText(sanitizeHtml(mod.description));
            }

            // Activity dates (opening, due, closing)
            if (mod.dates && mod.dates.length > 0) {
              modResult.dates = mod.dates.map(d => ({
                label: d.label.trim(),
                date: new Date(d.timestamp * 1000).toISOString(),
              }));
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
                Object.assign(entry, resolveLink(mod.modname, c));
                if (c.content) entry.content = boundedText(sanitizeHtml(c.content));
                if (c.author) entry.author = c.author;
                if (c.timemodified) entry.timemodified = new Date(c.timemodified * 1000).toISOString();
                return entry;
              });
            }

            // Generic content fallback for types without dedicated WS functions (non-duplicated fields only)
            if (!['page', 'resource'].includes(mod.modname)) {
              const fallback = buildModuleContentFallback(mod, resolveLink, {
                includeDescriptionAndContents: false,
              });
              if (Object.keys(fallback).length > 0) {
                modResult._fallback = fallback;
              }
            }

            return modResult;
          });

          return sectionResult;
        })
        .filter((s): s is Record<string, unknown> => s !== null);

      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            courseId,
            sections: result,
            sourceUrl: safeRedactUrl(`${client.getBaseUrl()}/course/view.php?id=${courseId}`),
            note: 'Custom course format rendering HTML may not be fully representable through this API. Content shown is what Moodle WS returns.',
          }, null, 2),
        }],
      };
    } catch (error) {
      return formatError(error);
    }
  });

  // Tool: edisciplinas_get_activity_content
  server.registerTool('edisciplinas_get_activity_content', {
    description: 'Get detailed content of a specific activity or resource. Returns full normalized text for pages (via mod_page_get_pages_by_courses), file info for resources (via mod_resource_get_resources_by_courses), label intro for labels (via mod_label_get_labels_by_courses), and generic content fallback for other module types. All HTML is sanitized for agent consumption.',
    annotations: READ_ONLY_ANNOTATIONS,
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
      let dedicatedModule: MoodleCourseModule['cm'] | null = null;
      try {
        const moduleInfo = await client.getCourseModule(cmid);
        if (moduleInfo?.cm) {
          dedicatedModule = moduleInfo.cm;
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

      const sourceUrl = safeAllowedUrl(cm.url) ??
        safeRedactUrl(`${client.getBaseUrl()}/mod/${modname}/view.php?id=${cmid}`);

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
              fileurl: safeAllowedUrl(f.fileurl),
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

      // Step 5: Enrich with dedicated endpoint data (runs even if getCourseModule failed)
      let dedicatedEnriched = false;
      let dedicatedCallFailed = false;

      if (modname === 'page') {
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
          dedicatedCallFailed = true;
        }
      }

      if (modname === 'resource') {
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
                fileurl: safeAllowedUrl(f.fileurl),
              }));
              dedicatedEnriched = true;
            }
          }
        } catch {
          dedicatedCallFailed = true;
        }
      }

      if (modname === 'label') {
        try {
          const labels = await client.getLabelsByCourses([courseId]);
          const label = labels.labels.find(l => l.coursemodule === cmid);
          if (label) {
            if (label.intro) {
              content.intro = boundedText(sanitizeHtml(label.intro));
              dedicatedEnriched = true;
            }
            if (label.introfiles && label.introfiles.length > 0) {
              content.files = label.introfiles.map(f => ({
                filename: f.filename,
                filesize: f.filesize,
                mimetype: f.mimetype,
                fileurl: safeAllowedUrl(f.fileurl),
              }));
              dedicatedEnriched = true;
            }
          }
        } catch {
          dedicatedCallFailed = true;
        }
      }

      // Step 6: Generic fallback for other module types
      if (!['page', 'resource', 'label'].includes(modname)) {
        // core_course_get_course_module omits contents and description, so merge both sources
        const fallback = buildModuleContentFallback({ ...courseModule, ...dedicatedModule }, resolveLink);
        if (Object.keys(fallback).length > 0) {
          content._fallback = fallback;
          contentSources.push('generic-fallback');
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
        result.partialReason = dedicatedCallFailed
          ? 'dedicated-endpoint-unavailable'
          : 'dedicated-endpoint-no-match';
      }

      // Add content source provenance
      if (contentSources.length > 0) {
        result._contentSources = contentSources;
      }

      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify(result, null, 2),
        }],
      };
    } catch (error) {
      return formatError(error);
    }
  });

  // Tool: edisciplinas_download_file
  server.registerTool('edisciplinas_download_file', {
    description: 'Download a file from a course resource. Validates URL is from configured Moodle HTTPS pluginfile endpoint, restricts destination to the default downloads directory, streams with size cap, derives safe filename, prevents path traversal. Returns file metadata and local path. Token is never exposed.',
    annotations: DOWNLOAD_ANNOTATIONS,
    inputSchema: {
      fileUrl: z.string().url()
        .describe('File URL from get_activity_content or get_course_content response'),
      destDir: z.string().optional()
        .describe('Optional subdirectory within the default downloads directory (enforced by client; paths outside the default downloads directory or traversing symlinks are rejected). Default root: Linux $XDG_CACHE_HOME/edisciplinas-mcp/downloads (or ~/.cache), macOS ~/Library/Caches/edisciplinas-mcp/downloads, Windows %LOCALAPPDATA%/edisciplinas-mcp/downloads.'),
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
          }, null, 2),
        }],
      };
    } catch (error) {
      if (error instanceof MoodleDownloadError) {
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              error: redactText(error.message),
              fileUrl: safeRedactUrl(fileUrl),
            }, null, 2),
          }],
          isError: true,
        };
      }
      return formatError(error);
    }
  });

  // Tool: edisciplinas_search_courses
  server.registerTool('edisciplinas_search_courses', {
    description: 'Search for courses by name or code. Attempts server-side search via core_course_search_courses first; falls back to filtering enrolled courses if that function is unavailable or restricted. Search scope depends on Moodle capabilities.',
    annotations: READ_ONLY_ANNOTATIONS,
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
            }, null, 2),
          }],
        };
      } catch (err: any) {
        // If function not available, restricted, or parameter error, fall back to enrolled-course filtering
        if (
          err?.code === 'invalidfunctionname' ||
          err?.code === 'invalidrecord' ||
          err?.code === 'invalidparameter' ||
          err?.code === 'accessexception' ||
          err?.code === 'nopermissions'
        ) {
          const result = await client.getEnrolledCourses('all', 100, 0);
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
              }, null, 2),
            }],
          };
        }
        throw err;
      }
    } catch (error) {
      return formatError(error);
    }
  });

  // =========================================================================
  // Tier 2: Read-Only Student Tools (Deadlines, Assignments, Forums)
  // =========================================================================

  // Tool: edisciplinas_get_upcoming_deadlines
  server.registerTool('edisciplinas_get_upcoming_deadlines', {
    description: 'Get upcoming (and optionally overdue) academic deadlines and calendar action events across enrolled courses or for a specific course. Read-only; HTML descriptions are sanitized and bounded.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      courseId: z.number().int().positive().optional()
        .describe('Optional course ID to filter deadlines'),
      daysAhead: z.number().int().min(1).max(90).default(14)
        .describe('Number of days ahead to include (1-90, default 14)'),
      limit: z.number().int().min(1).max(50).default(20)
        .describe('Maximum number of deadlines to return (1-50, default 20)'),
      includeOverdue: z.boolean().default(true)
        .describe(`Include deadlines overdue by up to ${OVERDUE_WINDOW_DAYS} days (default true). Upcoming ones take priority when limit is reached`),
    },
  }, async ({ courseId, daysAhead, limit, includeOverdue }) => {
    try {
      const result = await client.getUpcomingDeadlines({
        courseId,
        daysAhead,
        limit,
        includeOverdue,
      });

      const nowMs = Date.now();
      const deadlines = result.events.map(event => {
        const dueUnix = event.timesort ?? event.timestart;
        const dueMs = dueUnix * 1000;
        return {
          id: event.id,
          name: event.name,
          description: event.description ? boundedText(sanitizeHtml(event.description)) : null,
          modulename: event.modulename ?? null,
          instance: event.instance ?? null,
          eventtype: event.eventtype ?? null,
          courseId: event.course?.id ?? event.courseid ?? null,
          courseName: event.course?.fullname ?? event.course?.shortname ?? null,
          dueDate: new Date(dueMs).toISOString(),
          timestart: new Date(event.timestart * 1000).toISOString(),
          timeduration: event.timeduration ?? 0,
          overdue: event.overdue ?? dueMs < nowMs,
          url: safeAllowedUrl(event.url) ?? safeAllowedUrl(event.action?.url),
          action: event.action
            ? {
                name: event.action.name ?? null,
                actionable: event.action.actionable ?? null,
              }
            : null,
        };
      });

      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            deadlines,
            total: deadlines.length,
            truncated: result.truncated,
            source: result.source,
            filters: {
              courseId: courseId ?? null,
              daysAhead,
              limit,
              includeOverdue,
            },
            sourceUrl: safeRedactUrl(`${client.getBaseUrl()}/calendar/view.php?view=upcoming`),
          }, null, 2),
        }],
      };
    } catch (error) {
      return formatError(error);
    }
  });

  // Tool: edisciplinas_list_assignments
  server.registerTool('edisciplinas_list_assignments', {
    description: 'List assignments (tarefas) for a specific course or across all enrolled courses. With courseId: every assignment, with sanitized descriptions and attachment URLs. Without it: only assignments still open, without descriptions or attachments, to keep the output small. Strictly read-only.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      courseId: z.number().int().positive().optional()
        .describe('Optional course ID; omit to list assignments across all enrolled courses'),
      includeClosed: z.boolean().optional()
        .describe('Include assignments past their due/cutoff date (default: true with courseId, false without)'),
    },
  }, async ({ courseId, includeClosed = courseId !== undefined }) => {
    try {
      const result = await client.getAssignments(courseId ? [courseId] : undefined);
      const courseEndDates = new Map<number, number | undefined>();
      if (!includeClosed) {
        const enrolled = await client.getEnrolledCourses('all', 100, 0);
        enrolled.courses.forEach(course => courseEndDates.set(course.id, course.enddate));
      }

      const nowSec = Date.now() / 1000;
      let totalAssignments = 0;
      let omittedClosed = 0;
      const courses = result.courses.map(course => {
        const listed = course.assignments.filter(a => {
          // Late submissions are accepted until the cutoff, when there is one.
          // Without either date, an assignment is as open as its course.
          const closesAt = a.cutoffdate || a.duedate || courseEndDates.get(course.id);
          return includeClosed || !closesAt || closesAt >= nowSec;
        });
        totalAssignments += listed.length;
        omittedClosed += course.assignments.length - listed.length;
        const assignments = listed.map(a => {
          const rawAttachments = [
            ...(a.introattachments ?? []),
            ...(a.introfiles ?? []),
          ];
          const attachments = rawAttachments.map(f => ({
            filename: f.filename ?? null,
            filesize: f.filesize ?? null,
            mimetype: f.mimetype ?? null,
            fileurl: safeAllowedUrl(f.fileurl),
            timemodified: f.timemodified ? new Date(f.timemodified * 1000).toISOString() : null,
          }));

          return {
            id: a.id,
            cmid: a.cmid,
            courseId: a.course,
            name: a.name,
            ...(courseId ? {
              intro: a.intro ? boundedText(sanitizeHtml(a.intro)) : null,
              activity: a.activity ? boundedText(sanitizeHtml(a.activity)) : null,
              attachments,
            } : {}),
            dueDate: a.duedate ? new Date(a.duedate * 1000).toISOString() : null,
            cutoffDate: a.cutoffdate ? new Date(a.cutoffdate * 1000).toISOString() : null,
            allowSubmissionsFrom: a.allowsubmissionsfromdate
              ? new Date(a.allowsubmissionsfromdate * 1000).toISOString()
              : null,
            grade: a.grade ?? null,
            nosubmissions: toBool(a.nosubmissions),
            teamsubmission: toBool(a.teamsubmission),
            maxattempts: a.maxattempts ?? null,
            sourceUrl: safeRedactUrl(`${client.getBaseUrl()}/mod/assign/view.php?id=${a.cmid}`),
          };
        });

        return {
          id: course.id,
          shortname: course.shortname ?? null,
          fullname: course.fullname ?? null,
          assignments,
        };
      }).filter(course => courseId || course.assignments.length > 0);

      const sourceUrl = courseId
        ? safeRedactUrl(`${client.getBaseUrl()}/mod/assign/index.php?id=${courseId}`)
        : safeRedactUrl(`${client.getBaseUrl()}/my/courses.php`);

      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            courses,
            totalAssignments,
            omittedClosed,
            sourceUrl,
          }, null, 2),
        }],
      };
    } catch (error) {
      return formatError(error);
    }
  });

  // Tool: edisciplinas_list_forums
  server.registerTool('edisciplinas_list_forums', {
    description: 'List forums (including course announcements / Avisos with type "news") for a specific course or across all enrolled courses. Returns sanitized descriptions and forum metadata. Strictly read-only.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      courseId: z.number().int().positive().optional()
        .describe('Optional course ID; omit to list forums across all enrolled courses'),
    },
  }, async ({ courseId }) => {
    try {
      const rawForums = await client.getForumsByCourses(courseId ? [courseId] : undefined);

      const forums = rawForums.map(f => ({
        id: f.id,
        cmid: f.cmid ?? null,
        courseId: f.course,
        name: f.name,
        type: f.type ?? 'general',
        isAnnouncements: f.type === 'news',
        intro: f.intro ? boundedText(sanitizeHtml(f.intro)) : null,
        numDiscussions: f.numdiscussions ?? null,
        dueDate: f.duedate ? new Date(f.duedate * 1000).toISOString() : null,
        cutoffDate: f.cutoffdate ? new Date(f.cutoffdate * 1000).toISOString() : null,
        sourceUrl: f.cmid
          ? safeRedactUrl(`${client.getBaseUrl()}/mod/forum/view.php?id=${f.cmid}`)
          : safeRedactUrl(`${client.getBaseUrl()}/mod/forum/view.php?f=${f.id}`),
      }));

      const sourceUrl = courseId
        ? safeRedactUrl(`${client.getBaseUrl()}/mod/forum/index.php?id=${courseId}`)
        : safeRedactUrl(`${client.getBaseUrl()}/my/courses.php`);

      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            forums,
            total: forums.length,
            sourceUrl,
          }, null, 2),
        }],
      };
    } catch (error) {
      return formatError(error);
    }
  });

  // Tool: edisciplinas_list_forum_discussions
  server.registerTool('edisciplinas_list_forum_discussions', {
    description: 'List discussions in a forum with pagination. Returns sanitized message previews and omits user emails/avatars. Strictly read-only.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      forumId: z.number().int().positive()
        .describe('Forum ID from list_forums'),
      page: z.number().int().min(0).default(0)
        .describe('Page number (0-indexed, default 0)'),
      perPage: z.number().int().min(1).max(50).default(20)
        .describe('Discussions per page (1-50, default 20)'),
    },
  }, async ({ forumId, page, perPage }) => {
    try {
      const result = await client.getForumDiscussions(forumId, { page, perPage });

      const discussions = result.discussions.map(d => {
        const modTs = d.timemodified ?? d.modified;
        return {
          id: d.id,
          discussionId: d.discussion,
          name: d.name,
          subject: d.subject ?? d.name,
          messagePreview: d.message ? boundedText(sanitizeHtml(d.message), FORUM_PREVIEW_MAX_CHARS) : null,
          authorName: d.userfullname ?? null,
          numReplies: d.numreplies ?? 0,
          pinned: d.pinned ?? false,
          locked: d.locked ?? false,
          created: d.created ? new Date(d.created * 1000).toISOString() : null,
          modified: modTs ? new Date(modTs * 1000).toISOString() : null,
          attachments: (d.attachments ?? []).map(a => ({
            filename: a.filename ?? null,
            filesize: a.filesize ?? null,
            mimetype: a.mimetype ?? null,
            fileurl: safeAllowedUrl(a.fileurl),
          })),
          sourceUrl: safeRedactUrl(`${client.getBaseUrl()}/mod/forum/discuss.php?d=${d.discussion}`),
        };
      });

      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            forumId,
            discussions,
            total: discussions.length,
            pagination: {
              page,
              perPage,
            },
            sourceUrl: safeRedactUrl(`${client.getBaseUrl()}/mod/forum/view.php?f=${forumId}`),
          }, null, 2),
        }],
      };
    } catch (error) {
      return formatError(error);
    }
  });

  // Tool: edisciplinas_get_forum_discussion
  server.registerTool('edisciplinas_get_forum_discussion', {
    description: 'Get all posts in a specific forum discussion thread. Returns sanitized and bounded post messages, omits user emails/avatars. Strictly read-only.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      discussionId: z.number().int().positive()
        .describe('Discussion ID from list_forum_discussions'),
    },
  }, async ({ discussionId }) => {
    try {
      const result = await client.getDiscussionPosts(discussionId);

      const posts = result.posts.map(p => ({
        id: p.id,
        parentId: p.parentid ?? null,
        hasParent: p.hasparent ?? false,
        subject: p.subject ?? null,
        message: p.message ? boundedText(sanitizeHtml(p.message)) : null,
        authorName: p.author?.isdeleted ? '[deleted]' : (p.author?.fullname ?? null),
        created: p.timecreated ? new Date(p.timecreated * 1000).toISOString() : null,
        modified: p.timemodified ? new Date(p.timemodified * 1000).toISOString() : null,
        isDeleted: p.isdeleted ?? false,
        attachments: (p.attachments ?? []).map(a => ({
          filename: a.filename ?? null,
          filesize: a.filesize ?? null,
          mimetype: a.mimetype ?? null,
          fileurl: safeAllowedUrl(a.fileurl),
        })),
        url: safeAllowedUrl(p.urls?.view),
      }));

      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            discussionId,
            forumId: result.forumid ?? null,
            courseId: result.courseid ?? null,
            posts,
            total: posts.length,
            sourceUrl: safeRedactUrl(`${client.getBaseUrl()}/mod/forum/discuss.php?d=${discussionId}`),
          }, null, 2),
        }],
      };
    } catch (error) {
      return formatError(error);
    }
  });
}
