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
  progress: z.number().nullable().optional(),
  completed: z.boolean().nullable().optional(),
  startdate: z.number().optional(),
  enddate: z.number().optional(),
  marker: z.number().optional(),
  lastaccess: z.number().nullable().optional(),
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
  availability: z.string().nullable().optional(),
  availabilityinfo: z.string().nullable().optional(),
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
    availability: z.string().nullable().optional(),
    availabilityinfo: z.string().nullable().optional(),
    dates: z.array(z.object({
      label: z.string(),
      timestamp: z.number(),
    })).optional(),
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
    legacyfileslast: z.number().nullable().optional(),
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
    legacyfileslast: z.number().nullable().optional(),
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

const MoodleCourseModuleSchema = z.object({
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

// Tier 2 Moodle 4.2+ read-only WS schemas (passthrough for minor version resilience)
const MoodleFileAttachmentSchema = z.object({
  filename: z.string().optional(),
  filepath: z.string().nullable().optional(),
  filesize: z.number().optional(),
  fileurl: z.string().optional(),
  timemodified: z.number().optional(),
  mimetype: z.string().optional(),
  isexternalfile: z.boolean().optional(),
}).passthrough();

const MoodleCalendarEventSchema = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string().nullable().optional(),
  descriptionformat: z.number().nullable().optional(),
  location: z.string().nullable().optional(),
  modulename: z.string().nullable().optional(),
  instance: z.number().nullable().optional(),
  eventtype: z.string().optional(),
  timestart: z.number(),
  timeduration: z.number().optional(),
  timesort: z.number().optional(),
  timemodified: z.number().optional(),
  overdue: z.boolean().optional(),
  visible: booleanishToInt,
  url: z.string().nullable().optional(),
  courseid: z.number().nullable().optional(),
  course: z.object({
    id: z.number(),
    fullname: z.string().optional(),
    shortname: z.string().optional(),
    viewurl: z.string().optional(),
  }).passthrough().nullable().optional(),
  action: z.object({
    name: z.string().optional(),
    url: z.string().optional(),
    itemcount: z.number().optional(),
    actionable: z.boolean().optional(),
  }).passthrough().nullable().optional(),
}).passthrough();

const MoodleActionEventsByTimesortSchema = z.object({
  events: z.array(MoodleCalendarEventSchema),
  // Moodle sends null for both when there are no events in the window
  firstid: z.number().nullable().optional(),
  lastid: z.number().nullable().optional(),
}).passthrough();

const MoodleCalendarUpcomingViewSchema = z.object({
  events: z.array(MoodleCalendarEventSchema),
}).passthrough();

const MoodleAssignmentSchema = z.object({
  id: z.number(),
  cmid: z.number(),
  course: z.number(),
  name: z.string(),
  nosubmissions: z.number().optional(),
  submissiondrafts: z.number().optional(),
  duedate: z.number().optional(),
  allowsubmissionsfromdate: z.number().optional(),
  grade: z.number().optional(),
  timemodified: z.number().optional(),
  cutoffdate: z.number().optional(),
  gradingduedate: z.number().optional(),
  intro: z.string().optional(),
  introformat: z.number().optional(),
  introfiles: z.array(MoodleFileAttachmentSchema).optional(),
  introattachments: z.array(MoodleFileAttachmentSchema).optional(),
  activity: z.string().optional(),
  activityformat: z.number().optional(),
  teamsubmission: z.number().optional(),
  maxattempts: z.number().optional(),
}).passthrough();

const MoodleAssignmentCourseSchema = z.object({
  id: z.number(),
  fullname: z.string().optional(),
  shortname: z.string().optional(),
  timemodified: z.number().optional(),
  assignments: z.array(MoodleAssignmentSchema),
}).passthrough();

const MoodleAssignmentsResponseSchema = z.object({
  courses: z.array(MoodleAssignmentCourseSchema),
  warnings: z.array(z.unknown()).optional(),
}).passthrough();

const MoodleForumSchema = z.object({
  id: z.number(),
  course: z.number(),
  type: z.string().optional(),
  name: z.string(),
  intro: z.string().optional(),
  introformat: z.number().optional(),
  introfiles: z.array(MoodleFileAttachmentSchema).optional(),
  duedate: z.number().optional(),
  cutoffdate: z.number().optional(),
  timemodified: z.number().optional(),
  cmid: z.number().optional(),
  numdiscussions: z.number().optional(),
  cancreatediscussions: z.boolean().optional(),
}).passthrough();

const MoodleForumDiscussionSchema = z.object({
  id: z.number(),
  name: z.string(),
  groupid: z.number().optional(),
  timemodified: z.number().optional(),
  usermodified: z.number().optional(),
  timestart: z.number().optional(),
  timeend: z.number().optional(),
  discussion: z.number(),
  parent: z.number().optional(),
  userid: z.number().optional(),
  created: z.number().optional(),
  modified: z.number().optional(),
  subject: z.string().optional(),
  message: z.string().optional(),
  messageformat: z.number().optional(),
  pinned: z.boolean().optional(),
  locked: z.boolean().optional(),
  starred: z.boolean().optional(),
  canreply: z.boolean().optional(),
  numreplies: z.number().optional(),
  userfullname: z.string().optional(),
  usermodifiedfullname: z.string().optional(),
  attachments: z.array(MoodleFileAttachmentSchema).optional(),
}).passthrough();

const MoodleForumDiscussionsResponseSchema = z.object({
  discussions: z.array(MoodleForumDiscussionSchema),
  warnings: z.array(z.unknown()).optional(),
}).passthrough();

const MoodleForumPostAuthorSchema = z.object({
  id: z.number().nullable().optional(),
  fullname: z.string().nullable().optional(),
  isdeleted: z.boolean().optional(),
}).passthrough();

const MoodleForumPostSchema = z.object({
  id: z.number(),
  subject: z.string().optional(),
  replysubject: z.string().optional(),
  message: z.string().optional(),
  messageformat: z.number().optional(),
  author: MoodleForumPostAuthorSchema.optional(),
  discussionid: z.number().optional(),
  hasparent: z.boolean().optional(),
  parentid: z.number().nullable().optional(),
  timecreated: z.number().optional(),
  timemodified: z.number().optional(),
  unread: z.boolean().nullable().optional(),
  isdeleted: z.boolean().optional(),
  isprivatereply: z.boolean().optional(),
  attachments: z.array(MoodleFileAttachmentSchema).optional(),
  urls: z.object({
    view: z.string().nullable().optional(),
    viewisolated: z.string().nullable().optional(),
    viewparent: z.string().nullable().optional(),
    discuss: z.string().nullable().optional(),
  }).passthrough().optional(),
}).passthrough();

const MoodleDiscussionPostsResponseSchema = z.object({
  posts: z.array(MoodleForumPostSchema),
  forumid: z.number().optional(),
  courseid: z.number().optional(),
  ratinginfo: z.unknown().optional(),
  warnings: z.array(z.unknown()).optional(),
}).passthrough();

// Export types
export type MoodleSiteInfo = z.infer<typeof MoodleSiteInfoSchema>;
export type MoodleCourse = z.infer<typeof MoodleCourseSchema>;
export type MoodleSection = z.infer<typeof MoodleSectionSchema>;
export type MoodlePage = z.infer<typeof MoodlePageSchema>;
export type MoodleResource = z.infer<typeof MoodleResourceSchema>;
export type MoodleLabel = z.infer<typeof MoodleLabelSchema>;
export type MoodleCourseModule = z.infer<typeof MoodleCourseModuleSchema>;
export type MoodleCalendarEvent = z.infer<typeof MoodleCalendarEventSchema>;
export interface MoodleCalendarEventsResult {
  events: MoodleCalendarEvent[];
  source: 'action_events_by_timesort' | 'calendar_upcoming_view';
  /** True when more events matched than were returned */
  truncated: boolean;
}
export type MoodleAssignment = z.infer<typeof MoodleAssignmentSchema>;
export type MoodleAssignmentCourse = z.infer<typeof MoodleAssignmentCourseSchema>;
export type MoodleAssignmentsResponse = z.infer<typeof MoodleAssignmentsResponseSchema>;
export type MoodleForum = z.infer<typeof MoodleForumSchema>;
export type MoodleForumDiscussion = z.infer<typeof MoodleForumDiscussionSchema>;
export type MoodleForumDiscussionsResponse = z.infer<typeof MoodleForumDiscussionsResponseSchema>;
export type MoodleForumPost = z.infer<typeof MoodleForumPostSchema>;
export type MoodleDiscussionPostsResponse = z.infer<typeof MoodleDiscussionPostsResponseSchema>;

// Client configuration
export interface MoodleClientConfig {
  baseUrl: string;
  token: string;
  timeout?: number; // ms
  maxRetries?: number;
  rateLimit?: number; // ms between requests
  maxFileDownloadBytes?: number;
  allowedDownloadDir?: string;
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

/** pluginfile.php reports failures as HTTP 200 + JSON, in a different shape from the WS API */
const MoodleFileErrorSchema = z.object({
  error: z.string(),
  errorcode: z.string(),
});
const MAX_FILE_ERROR_BYTES = 64 * 1024;

const AUTH_ERROR_CODES = ['invalidtoken', 'accessexception', 'requireloginerror'];

/** Same idea as Moodle's own timeline: older overdue items are noise from past semesters */
export const OVERDUE_WINDOW_DAYS = 30;
const MAX_ACTION_EVENTS = 50;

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

    // Drain 3xx redirect body before following next hop or throwing
    await response.body?.cancel?.().catch(() => {});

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

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ECONNRESET',
  'EAI_AGAIN',
  'ENOTFOUND',
]);

function isTransientNetworkOrTimeoutError(error: unknown): boolean {
  if (error instanceof MoodleTimeoutError) {
    return true;
  }
  if (!(error instanceof Error)) {
    return false;
  }
  if (error.name === 'AbortError') {
    return true;
  }
  const errWithCode = error as Error & { code?: unknown; cause?: unknown };
  if (typeof errWithCode.code === 'string' && TRANSIENT_NETWORK_CODES.has(errWithCode.code)) {
    return true;
  }
  if (errWithCode.cause && typeof errWithCode.cause === 'object') {
    const causeCode = (errWithCode.cause as { code?: unknown }).code;
    if (typeof causeCode === 'string' && TRANSIENT_NETWORK_CODES.has(causeCode)) {
      return true;
    }
  }
  for (const code of TRANSIENT_NETWORK_CODES) {
    if (error.message.includes(code)) {
      return true;
    }
  }
  return false;
}

/**
 * Derive safe filename from URL or content-disposition
 */
function deriveSafeFilename(url: string, contentDisposition?: string | null, override?: string): string {
  let name = override || '';

  // Try content-disposition first (prefer RFC 5987 filename*= over filename=)
  if (!name && contentDisposition) {
    const extMatch = contentDisposition.match(/filename\*\s*=\s*(?:[^']*''|"?)([^";\r\n]+)/i);
    const basicMatch = !extMatch
      ? contentDisposition.match(/filename\s*=\s*"?([^";\r\n]+)"?/i)
      : null;
    const rawName = (extMatch?.[1] ?? basicMatch?.[1])?.trim().replace(/^"|"$/g, '');
    if (rawName) {
      try {
        name = decodeURIComponent(rawName);
      } catch {
        // Malformed percent-encoding (e.g., literal '%' in "Nota_100%.pdf")
        name = rawName;
      }
    }
  }

  // Fall back to URL path
  if (!name) {
    try {
      const urlPath = new URL(url).pathname;
      const segments = urlPath.split('/').filter(Boolean);
      const rawSegment = segments[segments.length - 1] || 'download';
      try {
        name = decodeURIComponent(rawSegment);
      } catch {
        name = rawSegment;
      }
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
  // Cap length (guard against ext.length >= 200 causing negative slice)
  if (name.length > 200) {
    const lastDot = name.lastIndexOf('.');
    const ext = lastDot > 0 ? name.slice(lastDot) : '';
    if (ext.length > 0 && ext.length < 200) {
      name = name.slice(0, 200 - ext.length) + ext;
    } else {
      name = name.slice(0, 200);
    }
    name = name.replace(/[ .]+$/g, '') || 'download';
  }

  return name;
}

const ALLOWED_FILE_PATH_PREFIXES = [
  '/webservice/pluginfile.php/',
  '/pluginfile.php/',
  '/tokenpluginfile.php/',
];

/**
 * Check if a URL is within allowed Moodle origin and Moodle file endpoint path
 */
function isAllowedFileUrl(url: string, allowedOrigin: string): boolean {
  try {
    const parsed = new URL(url);
    const origin = new URL(allowedOrigin);
    if (!isAllowedOrigin(parsed, origin)) {
      return false;
    }
    const basePath = origin.pathname.replace(/\/+$/, '');
    return ALLOWED_FILE_PATH_PREFIXES.some(prefix =>
      parsed.pathname.startsWith(`${basePath}${prefix}`)
    );
  } catch {
    return false;
  }
}

/**
 * Build the authenticated download URL. Plain /pluginfile.php/ only accepts browser
 * sessions (it redirects tokens to an HTML page), so use its web service equivalent.
 */
function buildDownloadUrl(fileUrl: string, baseUrl: string, token: string): URL {
  const url = new URL(fileUrl);
  const basePath = new URL(baseUrl).pathname.replace(/\/+$/, '');
  const sessionPrefix = `${basePath}/pluginfile.php/`;
  if (url.pathname.startsWith(sessionPrefix)) {
    url.pathname = `${basePath}/webservice/pluginfile.php/${url.pathname.slice(sessionPrefix.length)}`;
  }
  url.searchParams.set('token', token);
  return url;
}

/**
 * Get default download/cache directory (platform-aware).
 */
export function getDefaultDownloadDir(): string {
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

function isPathInside(child: string, parent: string): boolean {
  const normChild = process.platform === 'win32' ? child.toLowerCase() : child;
  const normParent = process.platform === 'win32' ? parent.toLowerCase() : parent;
  if (normChild === normParent) {
    return true;
  }
  const parentWithSep = normParent.endsWith(path.sep) ? normParent : normParent + path.sep;
  return normChild.startsWith(parentWithSep);
}

/**
 * Resolve and validate output directory strictly inside allowedRoot without following symlinks.
 */
function resolveSafeDownloadDir(destDir: string | undefined, allowedRoot: string): string {
  fs.mkdirSync(allowedRoot, { recursive: true, mode: 0o700 });
  const realAllowedRoot = fs.realpathSync(allowedRoot);

  if (!destDir) {
    return realAllowedRoot;
  }

  const candidate = path.resolve(realAllowedRoot, destDir);

  // Walk up from candidate to deepest existing ancestor to validate before creating directories
  let existingAncestor = candidate;
  const missingSegments: string[] = [];
  while (!fs.existsSync(existingAncestor)) {
    const parent = path.dirname(existingAncestor);
    if (parent === existingAncestor) {
      break;
    }
    missingSegments.unshift(path.basename(existingAncestor));
    existingAncestor = parent;
  }

  if (!fs.existsSync(existingAncestor)) {
    throw new MoodleDownloadError('Destination directory must be inside the allowed download directory');
  }

  const realAncestor = fs.realpathSync(existingAncestor);
  const effectiveTarget = missingSegments.length > 0
    ? path.resolve(realAncestor, ...missingSegments)
    : realAncestor;

  if (!isPathInside(effectiveTarget, realAllowedRoot)) {
    throw new MoodleDownloadError('Destination directory must be inside the allowed download directory');
  }

  // Reject any symlink segment inside realAllowedRoot along the existing portion
  const relExisting = path.relative(realAllowedRoot, existingAncestor);
  if (relExisting && !relExisting.startsWith('..') && !path.isAbsolute(relExisting)) {
    let cursor = realAllowedRoot;
    for (const seg of relExisting.split(path.sep).filter(Boolean)) {
      cursor = path.join(cursor, seg);
      const st = fs.lstatSync(cursor);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new MoodleDownloadError('Destination directory must not traverse symlinks or non-directories');
      }
    }
  } else if (existingAncestor !== realAllowedRoot) {
    // existingAncestor might be a symlink pointing inside realAllowedRoot (e.g. via external alias)
    const st = fs.lstatSync(existingAncestor);
    if (st.isSymbolicLink()) {
      throw new MoodleDownloadError('Destination directory must not be a symlink');
    }
  }

  fs.mkdirSync(effectiveTarget, { recursive: true, mode: 0o700 });

  const realOutDir = fs.realpathSync(effectiveTarget);
  if (!isPathInside(realOutDir, realAllowedRoot)) {
    throw new MoodleDownloadError('Destination directory must be inside the allowed download directory');
  }
  const finalStat = fs.lstatSync(realOutDir);
  if (finalStat.isSymbolicLink() || !finalStat.isDirectory()) {
    throw new MoodleDownloadError('Destination directory must be a regular directory');
  }

  return realOutDir;
}

function writeAllSync(fd: number, chunk: Uint8Array): void {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const written = fs.writeSync(fd, chunk, offset, chunk.byteLength - offset);
    if (written <= 0) {
      throw new MoodleDownloadError('Failed to write downloaded data to disk');
    }
    offset += written;
  }
}

/**
 * Moodle Web Services client
 */
export class MoodleClient {
  private config: Required<MoodleClientConfig>;
  private nextRequestTime = 0;

  constructor(config: MoodleClientConfig) {
    this.config = {
      baseUrl: normalizeBaseUrl(config.baseUrl),
      token: config.token,
      timeout: config.timeout ?? 30000,
      maxRetries: config.maxRetries ?? 2,
      rateLimit: config.rateLimit ?? 1000,
      maxFileDownloadBytes: config.maxFileDownloadBytes ?? 50 * 1024 * 1024,
      allowedDownloadDir: config.allowedDownloadDir ?? getDefaultDownloadDir(),
    };
  }

  /**
   * Atomically reserve the next rate-limit slot so concurrent calls serialize properly.
   */
  private async waitForRateLimitSlot(): Promise<void> {
    if (this.config.rateLimit <= 0) {
      return;
    }
    const now = Date.now();
    const waitMs = Math.max(0, this.nextRequestTime - now);
    this.nextRequestTime = Math.max(now, this.nextRequestTime) + this.config.rateLimit;
    if (waitMs > 0) {
      await new Promise(resolve => setTimeout(resolve, waitMs));
    }
  }

  /**
   * Redact the configured token (exact match) as well as generic token patterns from text.
   */
  redactToken(text: string): string {
    let result = this.config.token
      ? text.split(this.config.token).join('[REDACTED]')
      : text;
    result = result.replace(/((?:ws)?token=)[^&\s"']+/gi, '$1[REDACTED]');
    result = result.replace(/(?<![A-Za-z0-9])[A-Za-z0-9]{32}(?![A-Za-z0-9])/g, '[REDACTED]');
    return result;
  }

  /**
   * Make a WS request with retry and rate limiting
   */
  async request<T>(
    wsfunction: string,
    params: Record<string, unknown> = {},
    schema: z.ZodType<T>
  ): Promise<T> {
    // Atomic rate-limit slot reservation
    await this.waitForRateLimitSlot();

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

        let data: unknown;
        try {
          const response = await fetchWithValidatedRedirects(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: body.toString(),
            signal: controller.signal,
          }, this.config.baseUrl);

          if (!response.ok) {
            await response.body?.cancel?.().catch(() => {});
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
          }

          data = await response.json();
        } catch (fetchError) {
          if (
            (fetchError instanceof Error && fetchError.name === 'AbortError') ||
            controller.signal.aborted
          ) {
            throw new MoodleTimeoutError(
              `Request timed out after ${this.config.timeout}ms`
            );
          }
          throw fetchError;
        } finally {
          clearTimeout(timeoutId);
        }

        // Check for Moodle error
        const errorResult = MoodleErrorSchema.safeParse(data);
        if (errorResult.success) {
          const err = errorResult.data;
          // Auth errors
          if (AUTH_ERROR_CODES.includes(err.errorcode)) {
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

        // Only retry on timeout or transient network errors
        if (isTransientNetworkOrTimeoutError(error)) {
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
   * symlink-safe directory containment, atomic file creation, and safe filename derivation.
   */
  async downloadFile(
    fileUrl: string,
    destDir?: string,
    overrideFilename?: string
  ): Promise<{ filename: string; filepath: string; size: number; mimetype: string | null }> {
    // Validate URL is from allowed origin and Moodle file endpoint
    if (!isAllowedFileUrl(fileUrl, this.config.baseUrl)) {
      throw new MoodleDownloadError(
        'File URL must be a Moodle pluginfile URL on the configured HTTPS origin without credentials'
      );
    }

    // Validate and resolve destination directory strictly inside allowedDownloadDir before network I/O
    const outDir = resolveSafeDownloadDir(destDir, this.config.allowedDownloadDir);

    // Rate-limit downloads alongside WS calls
    await this.waitForRateLimitSlot();

    // Build authenticated URL with token in query param
    const authUrl = buildDownloadUrl(fileUrl, this.config.baseUrl, this.config.token);

    // The timeout covers inactivity, not the whole transfer: it is re-armed on every
    // chunk so large files on slow links are not aborted while still progressing.
    const controller = new AbortController();
    let timeoutId: NodeJS.Timeout | undefined;
    const armTimeout = () => {
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => controller.abort(), this.config.timeout);
    };
    armTimeout();

    let onAbort: (() => void) | null = null;
    try {
      let response: Response;
      try {
        response = await fetchWithValidatedRedirects(authUrl.toString(), {
          method: 'GET',
          signal: controller.signal,
        }, this.config.baseUrl);
      } catch (err) {
        if ((err instanceof Error && err.name === 'AbortError') || controller.signal.aborted) {
          throw new MoodleTimeoutError(`File download timed out after ${this.config.timeout}ms`);
        }
        throw new MoodleDownloadError(redactToken(`Network error during download: ${err}`, this.config.token));
      }

      // Verify final redirect URL is still on allowed origin
      if (response.url) {
        try {
          const finalUrl = new URL(response.url);
          if (!isAllowedOrigin(finalUrl, new URL(this.config.baseUrl))) {
            await response.body?.cancel?.().catch(() => {});
            throw new MoodleDownloadError(
              `Redirect to disallowed host or origin: ${finalUrl.origin}`
            );
          }
          if (!isAllowedFileUrl(response.url, this.config.baseUrl)) {
            await response.body?.cancel?.().catch(() => {});
            throw new MoodleDownloadError(
              'Moodle redirected to a page instead of the file. You may not have access to it.'
            );
          }
        } catch (err) {
          if (err instanceof MoodleDownloadError) throw err;
          // URL parse failed on response.url - not critical, proceed
        }
      }

      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {});
        throw new MoodleDownloadError(`HTTP ${response.status}: ${response.statusText}`);
      }

      // Check content-length against cap
      const contentLength = response.headers.get('content-length');
      if (contentLength) {
        const size = parseInt(contentLength, 10);
        if (size > this.config.maxFileDownloadBytes) {
          await response.body?.cancel?.().catch(() => {});
          throw new MoodleDownloadError(
            `File too large: ${size} bytes exceeds limit of ${this.config.maxFileDownloadBytes} bytes`
          );
        }
      }

      const mimetype = response.headers.get('content-type');
      const contentDisposition = response.headers.get('content-disposition');
      const filename = deriveSafeFilename(fileUrl, contentDisposition, overrideFilename);

      const initialPath = path.join(outDir, filename);

      // Prevent traversal: resolved path must be strictly inside outDir
      const resolved = path.resolve(initialPath);
      if (!isPathInside(resolved, outDir) || resolved === outDir) {
        await response.body?.cancel?.().catch(() => {});
        throw new MoodleDownloadError('Path traversal detected in filename');
      }

      // Ensure response body exists before creating file on disk
      const body = response.body;
      if (!body) {
        throw new MoodleDownloadError('Response body is null');
      }

      // Atomically open destination file with O_WRONLY | O_CREAT | O_EXCL (+ O_NOFOLLOW where supported)
      const noFollowFlag = fs.constants.O_NOFOLLOW ?? 0;
      const openFlags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollowFlag;
      const ext = path.extname(filename);
      const base = path.basename(filename, ext);

      let fd: number | null = null;
      let finalPath = initialPath;

      for (let counter = 0; counter < 1000; counter++) {
        const candidatePath = counter === 0
          ? initialPath
          : path.join(outDir, `${base}_${counter}${ext}`);
        try {
          fd = fs.openSync(candidatePath, openFlags, 0o600);
          finalPath = candidatePath;
          break;
        } catch (openErr) {
          const code = (openErr as NodeJS.ErrnoException)?.code;
          if (code === 'EEXIST') {
            continue;
          }
          await body.cancel?.().catch(() => {});
          throw new MoodleDownloadError(
            redactToken(`Failed to create destination file: ${openErr}`, this.config.token)
          );
        }
      }

      if (fd === null) {
        await body.cancel?.().catch(() => {});
        throw new MoodleDownloadError('Too many filename collisions (limit: 1000)');
      }

      // Stream chunks directly to fd with byte cap and active timeout
      const reader = body.getReader();
      let totalBytes = 0;
      let succeeded = false;

      const abortPromise = new Promise<never>((_, reject) => {
        const handleAbort = () => {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        };
        if (controller.signal.aborted) {
          handleAbort();
          return;
        }
        onAbort = handleAbort;
        controller.signal.addEventListener('abort', handleAbort, { once: true });
      });
      // Prevent unhandled rejection if abort fires right as stream finishes
      abortPromise.catch(() => {});

      try {
        while (true) {
          const { done, value } = await Promise.race([reader.read(), abortPromise]);
          if (done) break;
          armTimeout();
          if (value) {
            totalBytes += value.length;
            if (totalBytes > this.config.maxFileDownloadBytes) {
              throw new MoodleDownloadError(
                `Download exceeded size limit of ${this.config.maxFileDownloadBytes} bytes`
              );
            }
            writeAllSync(fd, value);
          }
        }
        if (mimetype?.startsWith('application/json') && totalBytes <= MAX_FILE_ERROR_BYTES) {
          this.assertNotMoodleFileError(fs.readFileSync(finalPath, 'utf-8'));
        }
        succeeded = true;
      } catch (err) {
        await reader.cancel().catch(() => {});
        if ((err instanceof Error && err.name === 'AbortError') || controller.signal.aborted) {
          throw new MoodleTimeoutError(`File download timed out after ${this.config.timeout}ms`);
        }
        throw err;
      } finally {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close errors
        }
        if (!succeeded) {
          try {
            fs.unlinkSync(finalPath);
          } catch {
            // ignore cleanup errors
          }
        }
      }

      return {
        filename: path.basename(finalPath),
        filepath: finalPath,
        size: totalBytes,
        mimetype: mimetype,
      };
    } finally {
      if (onAbort) {
        controller.signal.removeEventListener('abort', onAbort);
      }
      clearTimeout(timeoutId);
    }
  }

  /**
   * Throw if a downloaded JSON body is a Moodle error rather than an actual .json file
   */
  private assertNotMoodleFileError(body: string): void {
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      return;
    }
    const parsed = MoodleFileErrorSchema.safeParse(data);
    if (!parsed.success) return;
    const { error, errorcode } = parsed.data;
    const message = redactToken(error, this.config.token);
    if (AUTH_ERROR_CODES.includes(errorcode)) {
      throw new MoodleAuthError(message, errorcode);
    }
    throw new MoodleError(message, errorcode);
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
    classification: 'all' | 'inprogress' | 'past' | 'future' | 'favourites' = 'inprogress',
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
      { criterianame: 'search', criteriavalue: query, page: 0, perpage: limit },
      schema
    );
  }

  /**
   * Get course module info
   */
  async getCourseModule(cmId: number): Promise<MoodleCourseModule> {
    return this.request(
      'core_course_get_course_module',
      { cmid: cmId },
      MoodleCourseModuleSchema
    );
  }

  /**
   * Get upcoming deadlines / calendar action events, sorted by date.
   * Upcoming events take priority over overdue ones when `limit` is reached.
   * Primary: core_calendar_get_action_events_by_timesort
   * Fallback: core_calendar_get_calendar_upcoming_view (on invalidfunctionname/accessexception/invalidparameter)
   */
  async getUpcomingDeadlines(options: {
    courseId?: number;
    daysAhead?: number;
    limit?: number;
    includeOverdue?: boolean;
  } = {}): Promise<MoodleCalendarEventsResult> {
    const { courseId, daysAhead = 30, includeOverdue = false } = options;
    const limit = Math.max(1, Math.min(options.limit ?? 20, MAX_ACTION_EVENTS));
    const now = Math.floor(Date.now() / 1000);
    const until = now + Math.round(daysAhead * 86400);
    const eventTime = (event: MoodleCalendarEvent) => event.timesort ?? event.timestart;
    const inCourse = (event: MoodleCalendarEvent) =>
      courseId === undefined || (event.course?.id ?? event.courseid) === courseId;

    // Always fetch the maximum: filtering and truncation happen on our side
    const fetchWindow = async (from: number, to: number) => {
      const { events } = await this.request(
        'core_calendar_get_action_events_by_timesort',
        { timesortfrom: from, timesortto: to, limitnum: MAX_ACTION_EVENTS },
        MoodleActionEventsByTimesortSchema
      );
      return { events: events.filter(inCourse), full: events.length >= MAX_ACTION_EVENTS };
    };

    try {
      // Separate windows: Moodle returns oldest first, so a single query would let
      // overdue events use up the page and hide what is coming next.
      const upcoming = await fetchWindow(now, until);
      const overdue = includeOverdue
        ? await fetchWindow(now - OVERDUE_WINDOW_DAYS * 86400, now - 1)
        : { events: [], full: false };

      const keptUpcoming = upcoming.events.slice(0, limit);
      const overdueSlots = limit - keptUpcoming.length;
      const keptOverdue = overdueSlots > 0 ? overdue.events.slice(-overdueSlots) : [];
      const events = [...keptOverdue, ...keptUpcoming];
      return {
        events,
        source: 'action_events_by_timesort',
        truncated: upcoming.full || overdue.full ||
          events.length < upcoming.events.length + overdue.events.length,
      };
    } catch (err) {
      const isFallbackError =
        err instanceof MoodleError &&
        ['invalidfunctionname', 'accessexception', 'invalidparameter'].includes(err.code);
      if (!isFallbackError) {
        throw err;
      }

      const fallback = await this.request(
        'core_calendar_get_calendar_upcoming_view',
        courseId !== undefined ? { courseid: courseId } : {},
        MoodleCalendarUpcomingViewSchema
      );
      const matching = fallback.events.filter(event =>
        inCourse(event) &&
        eventTime(event) <= until &&
        (includeOverdue || eventTime(event) >= now)
      );
      return {
        events: matching.slice(0, limit),
        source: 'calendar_upcoming_view',
        truncated: matching.length > limit,
      };
    }
  }

  /**
   * Get assignments for the given course IDs (or all enrolled courses when omitted).
   */
  async getAssignments(courseIds?: number[]): Promise<MoodleAssignmentsResponse> {
    const params: Record<string, unknown> = {};
    if (courseIds && courseIds.length > 0) {
      courseIds.forEach((id, i) => {
        params[`courseids[${i}]`] = id;
      });
    }
    return this.request(
      'mod_assign_get_assignments',
      params,
      MoodleAssignmentsResponseSchema
    );
  }

  /**
   * Get forums for the given course IDs (or all enrolled courses when omitted).
   */
  async getForumsByCourses(courseIds?: number[]): Promise<MoodleForum[]> {
    const params: Record<string, unknown> = {};
    if (courseIds && courseIds.length > 0) {
      courseIds.forEach((id, i) => {
        params[`courseids[${i}]`] = id;
      });
    }
    return this.request(
      'mod_forum_get_forums_by_courses',
      params,
      z.array(MoodleForumSchema)
    );
  }

  /**
   * Get discussions in a forum with optional pagination.
   */
  async getForumDiscussions(
    forumId: number,
    options?: { page?: number; perPage?: number }
  ): Promise<MoodleForumDiscussionsResponse> {
    const params: Record<string, unknown> = { forumid: forumId };
    if (options?.page !== undefined) {
      params.page = options.page;
    }
    if (options?.perPage !== undefined) {
      params.perpage = options.perPage;
    }
    return this.request(
      'mod_forum_get_forum_discussions',
      params,
      MoodleForumDiscussionsResponseSchema
    );
  }

  /**
   * Get posts in a forum discussion.
   */
  async getDiscussionPosts(discussionId: number): Promise<MoodleDiscussionPostsResponse> {
    return this.request(
      'mod_forum_get_discussion_posts',
      { discussionid: discussionId },
      MoodleDiscussionPostsResponseSchema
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
