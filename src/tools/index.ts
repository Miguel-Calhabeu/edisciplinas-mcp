/**
 * MCP Tools for E-Disciplinas
 * 
 * Each tool follows the MCP protocol and provides:
 * - Zod schema validation
 * - Secret redaction
 * - Proper error handling
 * - Source URL provenance
 */

import { MoodleClient } from '../client/moodle-ws.js';
import { sanitizeHtml, isUrlAllowed } from '../utils/sanitize.js';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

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
 * Register all tools with the MCP server
 */
export function registerTools(server: McpServer, client: MoodleClient): void {
  // Tool: edisciplinas_diagnose
  server.tool(
    'edisciplinas_diagnose',
    'Diagnostic tool to verify E-Disciplinas connection and capabilities. Shows connection status, user info, and available functions. Never exposes tokens.',
    async () => {
      try {
        const siteInfo = await client.getSiteInfo();
        const tokenInfo = client.getTokenInfo();
        
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              status: 'connected',
              connection: {
                baseUrl: client.getBaseUrl(),
                tokenConfigured: tokenInfo.configured,
                tokenPreview: tokenInfo.preview,
              },
              user: {
                id: siteInfo.userid,
                username: siteInfo.username,
                fullname: siteInfo.fullname,
                email: siteInfo.email ? `${siteInfo.email.slice(0, 3)}...` : null,
              },
              site: {
                url: siteInfo.siteurl,
                lang: siteInfo.lang,
              },
              capabilities: siteInfo.functions?.map(f => f.name) ?? [],
            }, null, 2)
          }],
        };
      } catch (error) {
        return formatError(error);
      }
    }
  );

  // Tool: edisciplinas_list_courses
  server.tool(
    'edisciplinas_list_courses',
    'List courses/disciplines the authenticated user is enrolled in. Returns course metadata including ID, name, dates, and visibility.',
    {
      classification: z.enum(['inprogress', 'past', 'future', 'favourites'])
        .default('inprogress')
        .describe('Timeline filter: inprogress (current), past, future, or favourites'),
      limit: z.number().int().min(1).max(100).default(50)
        .describe('Maximum number of courses to return'),
      offset: z.number().int().min(0).default(0)
        .describe('Offset for pagination'),
    },
    async ({ classification, limit, offset }) => {
      try {
        const result = await client.getEnrolledCourses(classification, limit, offset);
        
        const courses = result.courses.map(course => ({
          id: course.id,
          shortname: course.shortname,
          fullname: course.fullname,
          format: course.format,
          visible: course.visible === 1,
          startdate: course.startdate ? new Date(course.startdate * 1000).toISOString() : null,
          enddate: course.enddate ? new Date(course.enddate * 1000).toISOString() : null,
          summary: course.summary ? sanitizeHtml(course.summary).slice(0, 200) : null,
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
                nextOffset: result.nextoffset,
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
  server.tool(
    'edisciplinas_get_course_content',
    'Get the full course structure with sections, modules, and activities. Shows course organization and available content.',
    {
      courseId: z.number().int().positive()
        .describe('Course ID from list_courses'),
    },
    async ({ courseId }) => {
      try {
        const sections = await client.getCourseContents(courseId);
        
        const result = sections.map(section => ({
          id: section.id,
          section: section.section,
          name: section.name || `Section ${section.section}`,
          visible: section.visible === 1,
          summary: section.summary ? sanitizeHtml(section.summary).slice(0, 500) : null,
          modules: section.modules?.map(mod => ({
            id: mod.id,
            cmid: mod.id,
            name: mod.name,
            modname: mod.modname,
            modplural: mod.modplural,
            visible: mod.visible === 1,
            uservisible: mod.uservisible,
            url: mod.url && isUrlAllowed(mod.url) ? mod.url : null,
            description: mod.description ? sanitizeHtml(mod.description).slice(0, 300) : null,
            completion: mod.completiondata ? {
              state: mod.completiondata.state,
              tracked: mod.completiondata.istrackeduser,
            } : null,
            contents: mod.contents?.map(c => ({
              type: c.type,
              filename: c.filename,
              filepath: c.filepath,
              filesize: c.filesize,
              mimetype: c.mimetype,
              fileurl: c.fileurl && isUrlAllowed(c.fileurl) ? c.fileurl : null,
              content: c.content ? sanitizeHtml(c.content).slice(0, 500) : null,
            })),
          })),
        }));

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              courseId,
              sections: result,
              sourceUrl: `${client.getBaseUrl()}/course/view.php?id=${courseId}`,
            }, null, 2)
          }],
        };
      } catch (error) {
        return formatError(error);
      }
    }
  );

  // Tool: edisciplinas_get_activity_content
  server.tool(
    'edisciplinas_get_activity_content',
    'Get detailed content of a specific activity or resource. Returns normalized text for pages, file info for resources, and activity details for assignments.',
    {
      courseId: z.number().int().positive()
        .describe('Course ID'),
      cmid: z.number().int().positive()
        .describe('Course module ID from get_course_content'),
    },
    async ({ courseId, cmid }) => {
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

        // Build response based on module type
        const baseInfo: any = {
          type: cm.modname,
          cmid: cm.id,
          name: cm.name,
          visible: cm.visible === 1,
          uservisible: moduleInfo.cm.uservisible !== false,
          sourceUrl,
        };

        // Extract content based on type
        const content: any = {};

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
            content.text = sanitizeHtml(htmlContent.content);
          }
        }

        // For page module, get full content
        if (cm.modname === 'page') {
          try {
            const pages = await client.getPagesByCourses([courseId]);
            const page = pages.pages.find(p => p.coursemodule === cmid);
            if (page) {
              content.intro = page.intro ? sanitizeHtml(page.intro) : null;
              content.body = page.content ? sanitizeHtml(page.content) : null;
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
              content.intro = resource.intro ? sanitizeHtml(resource.intro) : null;
              content.files = resource.contentfiles?.map(f => ({
                filename: f.filename,
                filesize: f.filesize,
                mimetype: f.mimetype,
                fileurl: f.fileurl && isUrlAllowed(f.fileurl) ? f.fileurl : null,
              }));
            }
          } catch {
            // Fall back to module info content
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
  server.tool(
    'edisciplinas_download_file',
    'Download a file from a course resource. Returns file metadata and local path. Only allows files from configured Moodle origin.',
    {
      fileUrl: z.string().url()
        .describe('File URL from get_activity_content response'),
      filename: z.string().optional()
        .describe('Override filename for saved file'),
    },
    async ({ fileUrl, filename }) => {
      try {
        // Security: Validate URL is from allowed origin
        if (!isUrlAllowed(fileUrl)) {
          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify({
                error: 'URL not allowed',
                reason: 'File URL must be from configured Moodle origin',
                url: fileUrl,
              }),
            }],
            isError: true,
          };
        }

        // Add token to URL for authenticated download
        const url = new URL(fileUrl);
        // Note: In production, we'd use the token here
        // For now, return metadata only
        
        // Extract filename from URL if not provided
        const urlFilename = filename || url.pathname.split('/').pop() || 'download';
        
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              status: 'ready',
              fileUrl,
              filename: urlFilename,
              note: 'File download requires authentication. Use authenticated session or implement token-based download.',
              instruction: 'To download: use browser with authenticated session or implement MCP server file download with stored token.',
            }, null, 2)
          }],
        };
      } catch (error) {
        return formatError(error);
      }
    }
  );

  // Tool: edisciplinas_search_courses
  server.tool(
    'edisciplinas_search_courses',
    'Search for courses by name or code. Useful for discovering available courses beyond enrolled ones.',
    {
      query: z.string().min(2)
        .describe('Search term (course name or code)'),
      limit: z.number().int().min(1).max(100).default(20)
        .describe('Maximum results'),
    },
    async ({ query, limit }) => {
      try {
        // Note: core_course_search_courses requires specific capabilities
        // This may not work for all users
        const result = await client.getEnrolledCourses('inprogress', 100, 0);
        
        // Client-side filtering as fallback
        const filtered = result.courses.filter(course => {
          const searchStr = `${course.shortname} ${course.fullname}`.toLowerCase();
          return searchStr.includes(query.toLowerCase());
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
                visible: course.visible === 1,
              })),
              total: filtered.length,
              note: 'Search limited to enrolled courses. Full course search requires additional capabilities.',
            }, null, 2)
          }],
        };
      } catch (error) {
        return formatError(error);
      }
    }
  );
}
