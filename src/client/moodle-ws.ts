/**
 * Moodle Web Services client for E-Disciplinas MCP
 * 
 * Handles authenticated requests to Moodle WS API with:
 * - Bounded timeouts (connect + total)
 * - Rate limiting
 * - Typed error handling
 * - Secret redaction in logs/errors
 */

import { z } from 'zod';

// Moodle WS response schemas
const MoodleErrorSchema = z.object({
  exception: z.string().optional(),
  errorcode: z.string(),
  message: z.string(),
  debuginfo: z.string().nullable().optional(),
});

const MoodleSiteInfoSchema = z.object({
  userid: z.number(),
  username: z.string(),
  fullname: z.string(),
  firstname: z.string(),
  lastname: z.string(),
  email: z.string(),
  lang: z.string(),
  siteurl: z.string(),
  userpictureurl: z.string().optional(),
  functions: z.array(z.object({
    name: z.string(),
    version: z.string(),
  })).optional(),
});

const MoodleCourseSchema = z.object({
  id: z.number(),
  shortname: z.string(),
  fullname: z.string(),
  displayname: z.string().optional(),
  idnumber: z.string().optional(),
  visible: z.number().optional(),
  summary: z.string().optional(),
  summaryformat: z.number().optional(),
  format: z.string().optional(),
  showgrades: z.number().optional(),
  lang: z.string().optional(),
  enablecompletion: z.number().optional(),
  category: z.number().optional(),
  progress: z.number().optional(),
  completed: z.boolean().optional(),
  startdate: z.number().optional(),
  enddate: z.number().optional(),
  marker: z.number().optional(),
  lastaccess: z.number().optional(),
  isfavourite: z.boolean().optional(),
  hidden: z.boolean().optional(),
  overviewfiles: z.array(z.object({
    filename: z.string(),
    filepath: z.string(),
    filesize: z.number(),
    fileurl: z.string(),
    timemodified: z.number(),
    mimetype: z.string().optional(),
  })).optional(),
});

const MoodleSectionSchema = z.object({
  id: z.number(),
  course: z.number(),
  section: z.number(),
  name: z.string().optional(),
  summary: z.string().optional(),
  summaryformat: z.number().optional(),
  visible: z.number().optional(),
  availability: z.string().optional(),
  idnumber: z.string().optional(),
  sectionformatoptions: z.array(z.unknown()).optional(),
  modules: z.array(z.object({
    id: z.number(),
    url: z.string().optional(),
    name: z.string(),
    instance: z.number(),
    contextid: z.number(),
    description: z.string().optional(),
    visible: z.number().optional(),
    uservisible: z.boolean().optional(),
    visibleoncoursepage: z.number().optional(),
    modicon: z.string(),
    modname: z.string(),
    modplural: z.string(),
    availability: z.string().optional(),
    indent: z.number().optional(),
    onclick: z.string().optional(),
    afterlink: z.string().optional(),
    customdata: z.string().optional(),
    noviewlink: z.boolean().optional(),
    completion: z.number().optional(),
    completiondata: z.object({
      state: z.number(),
      timecompleted: z.number(),
      overrideby: z.unknown().optional(),
      valueused: z.boolean().optional(),
      hascompletion: z.boolean(),
      isautomatic: z.boolean(),
      istrackeduser: z.boolean(),
      uservisible: z.boolean(),
    }).optional(),
    contents: z.array(z.object({
      type: z.string(),
      filename: z.string().optional(),
      filepath: z.string().optional(),
      filesize: z.number().optional(),
      fileurl: z.string().optional(),
      content: z.string().optional(),
      timecreated: z.number().optional(),
      timemodified: z.number().optional(),
      sortorder: z.number().optional(),
      mimetype: z.string().optional(),
      isexternalfile: z.boolean().optional(),
      userid: z.number().optional(),
      author: z.string().optional(),
      license: z.string().optional(),
      tags: z.array(z.unknown()).optional(),
      id: z.number().optional(),
      html: z.string().optional(),
    })).optional(),
  })).optional(),
});

const MoodlePageSchema = z.object({
  pages: z.array(z.object({
    id: z.number(),
    coursemodule: z.number(),
    course: z.number(),
    name: z.string(),
    intro: z.string().optional(),
    introformat: z.number().optional(),
    introfiles: z.array(z.unknown()).optional(),
    content: z.string().optional(),
    contentformat: z.number().optional(),
    contentfiles: z.array(z.object({
      filename: z.string(),
      filepath: z.string(),
      filesize: z.number(),
      fileurl: z.string(),
      timemodified: z.number(),
      mimetype: z.string().optional(),
    })).optional(),
    legacyfiles: z.number().optional(),
    legacyfileslast: z.number().optional(),
    display: z.number().optional(),
    displayoptions: z.string().optional(),
    revision: z.number().optional(),
    timemodified: z.number().optional(),
    section: z.number().optional(),
    visible: z.number().optional(),
    groupmode: z.number().optional(),
    groupingid: z.number().optional(),
  })),
  warnings: z.array(z.unknown()).optional(),
});

const MoodleResourceSchema = z.object({
  resources: z.array(z.object({
    id: z.number(),
    coursemodule: z.number(),
    course: z.number(),
    name: z.string(),
    intro: z.string().optional(),
    introformat: z.number().optional(),
    introfiles: z.array(z.unknown()).optional(),
    contentfiles: z.array(z.object({
      filename: z.string(),
      filepath: z.string(),
      filesize: z.number(),
      fileurl: z.string(),
      timemodified: z.number(),
      mimetype: z.string().optional(),
    })).optional(),
    legacyfiles: z.number().optional(),
    legacyfileslast: z.number().optional(),
    display: z.number().optional(),
    displayoptions: z.string().optional(),
    filterfiles: z.number().optional(),
    revision: z.number().optional(),
    timemodified: z.number().optional(),
    section: z.number().optional(),
    visible: z.number().optional(),
    groupmode: z.number().optional(),
    groupingid: z.number().optional(),
  })),
  warnings: z.array(z.unknown()).optional(),
});

// Export types
export type MoodleSiteInfo = z.infer<typeof MoodleSiteInfoSchema>;
export type MoodleCourse = z.infer<typeof MoodleCourseSchema>;
export type MoodleSection = z.infer<typeof MoodleSectionSchema>;
export type MoodlePage = z.infer<typeof MoodlePageSchema>;
export type MoodleResource = z.infer<typeof MoodleResourceSchema>;

// Client configuration
export interface MoodleClientConfig {
  baseUrl: string;
  token: string;
  timeout?: number; // ms
  connectTimeout?: number; // ms
  maxRetries?: number;
  rateLimit?: number; // ms between requests
}

// Custom error classes
export class MoodleError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly debugInfo?: string | null
  ) {
    super(message);
    this.name = 'MoodleError';
  }
}

export class MoodleAuthError extends MoodleError {
  constructor(message: string, code: string) {
    super(message, code);
    this.name = 'MoodleAuthError';
  }
}

export class MoodleTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoodleTimeoutError';
  }
}

/**
 * Redact token from any string
 */
function redactToken(str: string, token: string): string {
  return str.replace(new RegExp(token, 'g'), '[REDACTED]');
}

/**
 * Moodle Web Services client
 */
export class MoodleClient {
  private config: Required<MoodleClientConfig>;
  private lastRequestTime = 0;

  constructor(config: MoodleClientConfig) {
    this.config = {
      baseUrl: config.baseUrl.replace(/\/$/, ''),
      token: config.token,
      timeout: config.timeout ?? 30000,
      connectTimeout: config.connectTimeout ?? 10000,
      maxRetries: config.maxRetries ?? 2,
      rateLimit: config.rateLimit ?? 1000,
    };
  }

  /**
   * Make a WS request with retry and rate limiting
   */
  private async request<T>(
    wsfunction: string,
    params: Record<string, unknown> = {},
    schema: z.ZodType<T>
  ): Promise<T> {
    // Rate limiting
    const now = Date.now();
    const timeSinceLastRequest = now - this.lastRequestTime;
    if (timeSinceLastRequest < this.config.rateLimit) {
      await new Promise(resolve => 
        setTimeout(resolve, this.config.rateLimit - timeSinceLastRequest)
      );
    }
    this.lastRequestTime = Date.now();

    const url = `${this.config.baseUrl}/webservice/rest/server.php`;
    const body = new URLSearchParams({
      wsfunction,
      wstoken: this.config.token,
      moodlewsrestformat: 'json',
      ...Object.fromEntries(
        Object.entries(params).map(([k, v]) => [k, String(v)])
      ),
    });

    let lastError: Error | null = null;
    
    for (let attempt = 0; attempt <= this.config.maxRetries; attempt++) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), this.config.timeout);

        let response: Response;
        try {
          response = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: body.toString(),
            signal: controller.signal,
          });
        } catch (fetchError) {
          clearTimeout(timeoutId);
          if (fetchError instanceof Error && fetchError.name === 'AbortError') {
            throw new MoodleTimeoutError(
              `Request timed out after ${this.config.timeout}ms`
            );
          }
          throw fetchError;
        }

        clearTimeout(timeoutId);

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();

        // Check for Moodle error
        const errorResult = MoodleErrorSchema.safeParse(data);
        if (errorResult.success) {
          const err = errorResult.data;
          // Auth errors
          if (['invalidtoken', 'accessexception', 'requireloginerror'].includes(err.errorcode)) {
            throw new MoodleAuthError(
              redactToken(err.message, this.config.token),
              err.errorcode
            );
          }
          // Other Moodle errors
          throw new MoodleError(
            redactToken(err.message, this.config.token),
            err.errorcode,
            err.debuginfo ? redactToken(err.debuginfo, this.config.token) : null
          );
        }

        // Validate response
        return schema.parse(data);

      } catch (error) {
        lastError = error as Error;
        
        // Don't retry auth errors or validation errors
        if (error instanceof MoodleAuthError || error instanceof z.ZodError) {
          throw error;
        }

        // Don't retry on last attempt
        if (attempt === this.config.maxRetries) {
          break;
        }

        // Only retry on timeout/network errors
        if (error instanceof Error && 
            (error.name === 'AbortError' || 
             error.message.includes('ECONNREFUSED') ||
             error.message.includes('ETIMEDOUT'))) {
          // Exponential backoff
          await new Promise(resolve => 
            setTimeout(resolve, Math.pow(2, attempt) * 1000)
          );
          continue;
        }

        // Don't retry other errors
        throw error;
      }
    }

    // All retries exhausted
    if (lastError instanceof Error) {
      if (lastError.name === 'AbortError') {
        throw new MoodleTimeoutError(
          `Request timed out after ${this.config.timeout}ms`
        );
      }
      throw lastError;
    }
    throw new Error('Unknown error after retries');
  }

  /**
   * Get site info and current user capabilities
   */
  async getSiteInfo(): Promise<MoodleSiteInfo> {
    return this.request(
      'core_webservice_get_site_info',
      {},
      MoodleSiteInfoSchema
    );
  }

  /**
   * Get enrolled courses grouped by timeline classification
   */
  async getEnrolledCourses(
    classification: 'inprogress' | 'past' | 'future' | 'favourites' = 'inprogress',
    limit = 50,
    offset = 0
  ): Promise<{ courses: MoodleCourse[]; nextoffset: number | null }> {
    const schema = z.object({
      courses: z.array(MoodleCourseSchema),
      nextoffset: z.number().nullable(),
      favourites: z.array(z.unknown()).optional(),
    });

    return this.request(
      'core_course_get_enrolled_courses_by_timeline_classification',
      { classification, limit, offset },
      schema
    );
  }

  /**
   * Get course structure with sections and modules
   */
  async getCourseContents(courseId: number): Promise<MoodleSection[]> {
    return this.request(
      'core_course_get_contents',
      { courseid: courseId },
      z.array(MoodleSectionSchema)
    );
  }

  /**
   * Get pages from courses
   */
  async getPagesByCourses(courseIds: number[]): Promise<MoodlePage> {
    const params: Record<string, unknown> = {};
    courseIds.forEach((id, i) => {
      params[`courseids[${i}]`] = id;
    });
    return this.request(
      'mod_page_get_pages_by_courses',
      params,
      MoodlePageSchema
    );
  }

  /**
   * Get resources from courses
   */
  async getResourcesByCourses(courseIds: number[]): Promise<MoodleResource> {
    const params: Record<string, unknown> = {};
    courseIds.forEach((id, i) => {
      params[`courseids[${i}]`] = id;
    });
    return this.request(
      'mod_resource_get_resources_by_courses',
      params,
      MoodleResourceSchema
    );
  }

  /**
   * Get course module info
   */
  async getCourseModule(cmId: number): Promise<unknown> {
    const schema = z.object({
      cm: z.object({
        id: z.number(),
        course: z.number(),
        module: z.number(),
        instance: z.number(),
        section: z.number(),
        idnumber: z.string().optional(),
        added: z.number().optional(),
        score: z.number().optional(),
        indent: z.number().optional(),
        visible: z.number().optional(),
        visibleoncoursepage: z.number().optional(),
        visibleold: z.number().optional(),
        groupmode: z.number().optional(),
        groupingid: z.number().optional(),
        completion: z.number().optional(),
        completiongradeitemnumber: z.unknown().optional(),
        completionview: z.number().optional(),
        completionexpected: z.number().optional(),
        showdescription: z.number().optional(),
        availability: z.string().optional(),
        deletioninprogress: z.number().optional(),
        downloadcontent: z.number().optional(),
        noviewlink: z.boolean().optional(),
        modname: z.string(),
        name: z.string(),
        url: z.string().optional(),
        icon: z.string().optional(),
        iconcomponent: z.string().optional(),
        onclick: z.string().optional(),
        afterlink: z.string().optional(),
        customdata: z.string().optional(),
        contents: z.array(z.object({
          type: z.string(),
          filename: z.string().optional(),
          filepath: z.string().optional(),
          filesize: z.number().optional(),
          content: z.string().optional(),
          timecreated: z.number().optional(),
          timemodified: z.number().optional(),
          sortorder: z.number().optional(),
          mimetype: z.string().optional(),
          isexternalfile: z.boolean().optional(),
          userid: z.number().optional(),
          author: z.string().optional(),
          license: z.string().optional(),
          tags: z.array(z.unknown()).optional(),
          id: z.number().optional(),
          html: z.string().optional(),
        })).optional(),
        contentsinfo: z.object({
          filescount: z.number(),
          filessize: z.number(),
          lastmodified: z.number().optional(),
          mimetypes: z.array(z.string()).optional(),
          repositorytype: z.string().optional(),
        }).optional(),
      }),
      warnings: z.array(z.unknown()).optional(),
    });

    return this.request(
      'core_course_get_course_module',
      { cmid: cmId },
      schema
    );
  }

  /**
   * Get base URL for file downloads
   */
  getBaseUrl(): string {
    return this.config.baseUrl;
  }

  /**
   * Get redacted token info for diagnostics
   */
  getTokenInfo(): { configured: boolean; preview: string } {
    const token = this.config.token;
    return {
      configured: token.length > 0,
      preview: token.length > 8 
        ? `${token.slice(0, 4)}...${token.slice(-4)}`
        : '[SHORT]',
    };
  }
}
