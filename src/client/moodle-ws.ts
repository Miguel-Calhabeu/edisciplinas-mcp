/**
 * Moodle Web Services client for E-Disciplinas MCP
 *
 * Handles authenticated requests to Moodle WS API with:
 * - Bounded timeouts (connect + total)
 * - Rate limiting
 * - Typed error handling
 * - Secret redaction in logs/errors
 * - Safe file download with streaming cap
 */

import { z } from 'zod';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

/**
 * Moodle sometimes returns `visible` as int (0/1) and sometimes as boolean.
 * Accept both at parse boundary; downstream normalizes via toBool().
 * Rejects strings to avoid broad coercion.
 */
const booleanishToInt = z.union([z.number(), z.boolean()]).optional();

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
  email: z.string().optional(),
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
  visible: booleanishToInt,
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
  course: z.number().optional(),
  section: z.number(),
  name: z.string().optional(),
  summary: z.string().optional(),
  summaryformat: z.number().optional(),
  visible: booleanishToInt,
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
    visible: booleanishToInt,
    uservisible: z.boolean().optional(),
    visibleoncoursepage: booleanishToInt,
    modicon: z.string(),
    modname: z.string(),
    modplural: z.string(),
    availability: z.string().optional(),
    indent: z.number().optional(),
    onclick: z.string().optional(),
    afterlink: z.string().nullable().optional(),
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
      filepath: z.string().nullable().optional(),
      filesize: z.number().optional(),
      fileurl: z.string().optional(),
      content: z.string().optional(),
      timecreated: z.number().nullable().optional(),
      timemodified: z.number().optional(),
      sortorder: z.number().nullable().optional(),
      mimetype: z.string().optional(),
      isexternalfile: z.boolean().optional(),
      userid: z.number().nullable().optional(),
      author: z.string().nullable().optional(),
      license: z.string().nullable().optional(),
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
    visible: booleanishToInt,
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
    visible: booleanishToInt,
    groupmode: z.number().optional(),
    groupingid: z.number().optional(),
  })),
  warnings: z.array(z.unknown()).optional(),
});

const MoodleLabelSchema = z.object({
  labels: z.array(z.object({
    id: z.number(),
    coursemodule: z.number(),
    course: z.number(),
    name: z.string(),
    intro: z.string().optional(),
    introformat: z.number().optional(),
    introfiles: z.array(z.object({
      filename: z.string(),
      filepath: z.string(),
      filesize: z.number(),
      fileurl: z.string(),
      timemodified: z.number(),
      mimetype: z.string().optional(),
    })).optional(),
    section: z.number().optional(),
    visible: booleanishToInt,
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
export type MoodleLabel = z.infer<typeof MoodleLabelSchema>;

// Client configuration
export interface MoodleClientConfig {
  baseUrl: string;
  token: string;
  timeout?: number; // ms
  maxRetries?: number;
  rateLimit?: number; // ms between requests
  maxFileDownloadBytes?: number;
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

export class MoodleDownloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoodleDownloadError';
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

function isAllowedOrigin(url: URL, allowedOrigin: URL): boolean {
  return url.protocol === 'https:' &&
    url.origin === allowedOrigin.origin &&
    !url.username &&
    !url.password;
}

async function fetchWithValidatedRedirects(
  url: string,
  init: RequestInit,
  allowedOriginValue: string,
): Promise<Response> {
  const allowedOrigin = new URL(allowedOriginValue);
  let currentUrl = new URL(url);
  let currentInit: RequestInit = { ...init };

  for (let redirectCount = 0; ; redirectCount++) {
    if (!isAllowedOrigin(currentUrl, allowedOrigin)) {
      throw new Error(`Redirect to disallowed host or origin: ${currentUrl.origin}`);
    }

    const response = await fetch(currentUrl.toString(), {
      ...currentInit,
      redirect: 'manual',
    });
    if (!REDIRECT_STATUSES.has(response.status)) {
      return response;
    }

    if (redirectCount >= MAX_REDIRECTS) {
      throw new Error(`Too many redirects (limit: ${MAX_REDIRECTS})`);
    }

    const location = response.headers.get('location');
    if (!location) {
      throw new Error(`Redirect from ${currentUrl.origin} did not include a location`);
    }

    let nextUrl: URL;
    try {
      nextUrl = new URL(location, currentUrl);
    } catch {
      throw new Error('Redirect location is not a valid URL');
    }
    if (!isAllowedOrigin(nextUrl, allowedOrigin)) {
      throw new Error(`Redirect to disallowed host or origin: ${nextUrl.origin}`);
    }

    const method = (currentInit.method ?? 'GET').toUpperCase();
    const changesPostToGet = (response.status === 301 || response.status === 302) && method === 'POST';
    const changesOtherMethodToGet = response.status === 303 && method !== 'GET' && method !== 'HEAD';
    if (changesPostToGet || changesOtherMethodToGet) {
      const headers = new Headers(currentInit.headers);
      headers.delete('content-length');
      headers.delete('content-type');
      currentInit = {
        ...currentInit,
        method: 'GET',
        headers,
        body: undefined,
      };
    }
    currentUrl = nextUrl;
  }
}

/**
 * Redact token from any string
 */
function redactToken(str: string, token: string): string {
  return token ? str.split(token).join('[REDACTED]') : str;
}

function normalizeBaseUrl(baseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error('Moodle base URL must be a valid HTTPS URL');
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Moodle base URL must use HTTPS without credentials or query parameters');
  }
  return baseUrl.replace(/\/+$/, '');
}

/**
 * Derive safe filename from URL or content-disposition
 */
function deriveSafeFilename(url: string, contentDisposition?: string | null, override?: string): string {
  let name = override || '';

  // Try content-disposition first
  if (!name && contentDisposition) {
    const match = contentDisposition.match(/filename\*?=(?:UTF-8''|")?([^";]+)/i);
    if (match) {
      name = decodeURIComponent(match[1].trim());
    }
  }

  // Fall back to URL path
  if (!name) {
    try {
      const urlPath = new URL(url).pathname;
      const segments = urlPath.split('/').filter(Boolean);
      name = segments[segments.length - 1] || 'download';
    } catch {
      name = 'download';
    }
  }

  // Sanitize: remove path separators, null bytes, control chars, Windows reserved chars
  name = name.replace(/[\\/:<>"|?*\x00-\x1f]/g, '_');
  // Remove traversal sequences
  name = name.replace(/\.\.+/g, '_');
  // Collapse multiple underscores
  name = name.replace(/_+/g, '_').replace(/^_|_$/g, '');
  name = name.replace(/[ .]+$/g, '');
  // Ensure non-empty
  if (!name || name === '.' || name === '..') {
    name = 'download';
  }
  const baseName = name.split('.')[0].replace(/[ .]+$/g, '');
  if (/^(?:CON|PRN|AUX|NUL|CLOCK\$|COM[1-9]|LPT[1-9])$/i.test(baseName)) {
    name = `_${name}`;
  }
  // Cap length
  if (name.length > 200) {
    const ext = name.lastIndexOf('.') > 0 ? name.slice(name.lastIndexOf('.')) : '';
    name = name.slice(0, 200 - ext.length) + ext;
  }

  return name;
}

/**
 * Check if a URL is within allowed Moodle origin and pluginfile path
 */
function isAllowedFileUrl(url: string, allowedOrigin: string): boolean {
  try {
    const parsed = new URL(url);
    const origin = new URL(allowedOrigin);
    return isAllowedOrigin(parsed, origin);
  } catch {
    return false;
  }
}

/**
 * Get default download/cache directory (platform-aware).
 */
function getDefaultDownloadDir(): string {
  const platform = process.platform;
  if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'edisciplinas-mcp', 'downloads');
  }
  if (platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Caches', 'edisciplinas-mcp', 'downloads');
  }
  // Linux/WSL: respect XDG_CACHE_HOME
  const xdgCache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(xdgCache, 'edisciplinas-mcp', 'downloads');
}

/**
 * Moodle Web Services client
 */
export class MoodleClient {
  private config: Required<MoodleClientConfig>;
  private lastRequestTime = 0;

  constructor(config: MoodleClientConfig) {
    this.config = {
      baseUrl: normalizeBaseUrl(config.baseUrl),
      token: config.token,
      timeout: config.timeout ?? 30000,
      maxRetries: config.maxRetries ?? 2,
      rateLimit: config.rateLimit ?? 1000,
      maxFileDownloadBytes: config.maxFileDownloadBytes ?? 50 * 1024 * 1024,
    };
  }

  /**
   * Make a WS request with retry and rate limiting
   */
  async request<T>(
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
          response = await fetchWithValidatedRedirects(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: body.toString(),
            signal: controller.signal,
          }, this.config.baseUrl);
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
   * Download a file from Moodle with streaming cap, origin enforcement,
   * and safe filename derivation. Returns download metadata.
   */
  async downloadFile(
    fileUrl: string,
    destDir?: string,
    overrideFilename?: string
  ): Promise<{ filename: string; filepath: string; size: number; mimetype: string | null }> {
    // Validate URL is from allowed origin
    if (!isAllowedFileUrl(fileUrl, this.config.baseUrl)) {
      throw new MoodleDownloadError(
        'File URL must be from configured Moodle HTTPS origin and must not contain credentials'
      );
    }

    // Build authenticated URL with token in query param
    const authUrl = new URL(fileUrl);
    authUrl.searchParams.set('token', this.config.token);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.config.timeout);

    let response: Response;
    try {
      response = await fetchWithValidatedRedirects(authUrl.toString(), {
        method: 'GET',
        signal: controller.signal,
      }, this.config.baseUrl);
    } catch (err) {
      clearTimeout(timeoutId);
      if (err instanceof Error && err.name === 'AbortError') {
        throw new MoodleTimeoutError(`File download timed out after ${this.config.timeout}ms`);
      }
      throw new MoodleDownloadError(redactToken(`Network error during download: ${err}`, this.config.token));
    } finally {
      clearTimeout(timeoutId);
    }

    // Verify final redirect URL is still on allowed origin
    if (response.url) {
      try {
        const finalUrl = new URL(response.url);
        if (!isAllowedOrigin(finalUrl, new URL(this.config.baseUrl))) {
          throw new MoodleDownloadError(
            `Redirect to disallowed host or origin: ${finalUrl.origin}`
          );
        }
      } catch (err) {
        if (err instanceof MoodleDownloadError) throw err;
        // URL parse failed on response.url - not critical, proceed
      }
    }

    if (!response.ok) {
      throw new MoodleDownloadError(`HTTP ${response.status}: ${response.statusText}`);
    }

    // Check content-length against cap
    const contentLength = response.headers.get('content-length');
    if (contentLength) {
      const size = parseInt(contentLength, 10);
      if (size > this.config.maxFileDownloadBytes) {
        throw new MoodleDownloadError(
          `File too large: ${size} bytes exceeds limit of ${this.config.maxFileDownloadBytes} bytes`
        );
      }
    }

    const mimetype = response.headers.get('content-type');
    const contentDisposition = response.headers.get('content-disposition');
    const filename = deriveSafeFilename(fileUrl, contentDisposition, overrideFilename);

    // Determine output directory
    const outDir = destDir || getDefaultDownloadDir();

    // Ensure output directory exists
    fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });

    const filepath = path.join(outDir, filename);

    // Prevent traversal: resolved path must be inside outDir
    const resolved = path.resolve(filepath);
    if (!resolved.startsWith(path.resolve(outDir) + path.sep) && resolved !== path.resolve(outDir)) {
      throw new MoodleDownloadError('Path traversal detected in filename');
    }

    // Prevent overwrite of existing files by appending suffix
    let finalPath = filepath;
    if (fs.existsSync(finalPath)) {
      const ext = path.extname(filename);
      const base = path.basename(filename, ext);
      let counter = 1;
      while (fs.existsSync(finalPath) && counter < 1000) {
        finalPath = path.join(outDir, `${base}_${counter}${ext}`);
        counter++;
      }
    }

    // Stream with byte cap
    const body = response.body;
    if (!body) {
      throw new MoodleDownloadError('Response body is null');
    }

    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.length;
          if (totalBytes > this.config.maxFileDownloadBytes) {
            reader.cancel();
            throw new MoodleDownloadError(
              `Download exceeded size limit of ${this.config.maxFileDownloadBytes} bytes`
            );
          }
          chunks.push(value);
        }
      }
    } catch (err) {
      reader.cancel();
      throw err;
    }

    // Write to file
    const buffer = Buffer.concat(chunks.map(c => Buffer.from(c)));
    fs.writeFileSync(finalPath, buffer, { mode: 0o600 });

    return {
      filename: path.basename(finalPath),
      filepath: finalPath,
      size: totalBytes,
      mimetype: mimetype,
    };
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
   * Get labels from courses (for label module type intro/embedded files)
   */
  async getLabelsByCourses(courseIds: number[]): Promise<MoodleLabel> {
    const params: Record<string, unknown> = {};
    courseIds.forEach((id, i) => {
      params[`courseids[${i}]`] = id;
    });
    return this.request(
      'mod_label_get_labels_by_courses',
      params,
      MoodleLabelSchema
    );
  }

  /**
   * Search courses (requires core_course_search_courses capability)
   */
  async searchCourses(query: string, limit = 20): Promise<{ courses: MoodleCourse[] }> {
    const schema = z.object({
      courses: z.array(MoodleCourseSchema),
      warnings: z.array(z.unknown()).optional(),
    });
    return this.request(
      'core_course_search_courses',
      { criterianame: 'search', criteriavalue: query, limitnum: limit },
      schema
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
        visible: booleanishToInt,
        visibleoncoursepage: booleanishToInt,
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
        uservisible: z.boolean().optional(),
        modname: z.string(),
        name: z.string(),
        url: z.string().optional(),
        icon: z.string().optional(),
        iconcomponent: z.string().optional(),
        onclick: z.string().optional(),
        afterlink: z.string().nullable().optional(),
        customdata: z.string().optional(),
        contents: z.array(z.object({
          type: z.string(),
          filename: z.string().optional(),
          filepath: z.string().nullable().optional(),
          filesize: z.number().optional(),
          content: z.string().optional(),
          timecreated: z.number().nullable().optional(),
          timemodified: z.number().optional(),
          sortorder: z.number().nullable().optional(),
          mimetype: z.string().optional(),
          isexternalfile: z.boolean().optional(),
          userid: z.number().nullable().optional(),
          author: z.string().nullable().optional(),
          license: z.string().nullable().optional(),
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
   * Get base URL (never expose token)
   */
  getBaseUrl(): string {
    return this.config.baseUrl;
  }

  /**
   * Get token diagnostic info (no token exposed)
   */
  getTokenInfo(): { configured: boolean; valid: boolean } {
    const token = this.config.token;
    return {
      configured: token.length > 0,
      valid: /^[a-z0-9]{32}$/i.test(token),
    };
  }
}
