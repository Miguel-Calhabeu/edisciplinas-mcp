/**
 * Regressions found by probing the real E-Disciplinas API. The mocks mirror the
 * response shapes production sends, which the documented shapes do not cover.
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MoodleAuthError, MoodleClient, MoodleDownloadError } from '../src/client/moodle-ws.js';
import { registerTools } from '../src/tools/index.js';
import { sanitizeHtml } from '../src/utils/sanitize.js';

const mockFetch: any = jest.fn();
(global as any).fetch = mockFetch;

const BASE = 'https://edisciplinas.usp.br';
const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);

let client: MoodleClient;
let tmpDir: string;
let tools: Map<string, any>;

const json = (data: unknown) => ({ ok: true, status: 200, json: async () => data });
const sentParams = (call: number) => new URLSearchParams(mockFetch.mock.calls[call][1].body);
const run = async (name: string, args: unknown) => JSON.parse((await tools.get(name)(args)).content[0].text);

beforeEach(() => {
  mockFetch.mockReset();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edisc-regr-'));
  client = new MoodleClient({
    baseUrl: BASE, token: 'test'.repeat(8), timeout: 300, rateLimit: 0, maxRetries: 0, allowedDownloadDir: tmpDir,
  });
  tools = new Map();
  registerTools({ registerTool: (name: string, _c: unknown, handler: unknown) => tools.set(name, handler) } as any, client);
});
afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

describe('course search', () => {
  it('uses perpage: Moodle rejects limitnum with invalidparameter', async () => {
    mockFetch.mockResolvedValueOnce(json({ courses: [] }));
    await client.searchCourses('gestao', 5);
    expect(sentParams(0).get('perpage')).toBe('5');
    expect(sentParams(0).has('limitnum')).toBe(false);
  });

  it('falls back to all enrolled courses, not only those in progress', async () => {
    mockFetch
      .mockResolvedValueOnce(json({ errorcode: 'accessexception', message: 'no' }))
      .mockResolvedValueOnce(json({ courses: [], nextoffset: 0 }));
    await run('edisciplinas_search_courses', { query: 'gestao', limit: 5 });
    expect(sentParams(1).get('classification')).toBe('all');
  });
});

describe('deadlines', () => {
  const event = (id: number, offsetDays: number) => ({ id, name: `e${id}`, timestart: now() + offsetDays * DAY, timesort: now() + offsetDays * DAY });

  it('accepts null firstid/lastid when there are no events', async () => {
    mockFetch.mockResolvedValueOnce(json({ events: [], firstid: null, lastid: null }));
    await expect(client.getUpcomingDeadlines()).resolves.toMatchObject({ events: [], truncated: false });
  });

  it('never lets overdue events hide upcoming ones, and keeps the most recent overdue', async () => {
    mockFetch
      .mockResolvedValueOnce(json({ events: [event(1, 1), event(2, 2)] }))
      .mockResolvedValueOnce(json({ events: [event(10, -20), event(11, -5), event(12, -1)] }));
    const result = await client.getUpcomingDeadlines({ limit: 4, includeOverdue: true });
    expect(result.events.map(e => e.id)).toEqual([11, 12, 1, 2]);
    expect(result.truncated).toBe(true);
    expect(Number(sentParams(1).get('timesortfrom'))).toBeGreaterThan(now() - 31 * DAY);
  });
});

describe('assignments across all courses', () => {
  const assignment = (id: number, dates: object) => ({ id, cmid: id, course: 1, name: `a${id}`, intro: '<p>texto</p>', ...dates });
  const enrolled = { courses: [
    { id: 1, shortname: 'A', fullname: 'A', enddate: now() + DAY },
    { id: 2, shortname: 'B', fullname: 'B', enddate: now() - DAY },
  ], nextoffset: 0 };

  it('lists only open assignments, without descriptions, and counts the rest', async () => {
    mockFetch
      .mockResolvedValueOnce(json({ courses: [
        { id: 1, assignments: [
          assignment(1, { duedate: now() - DAY }),
          assignment(2, { duedate: now() + DAY }),
          assignment(3, { duedate: now() - DAY, cutoffdate: now() + DAY }),
          assignment(4, { duedate: 0 }),
        ] },
        { id: 2, assignments: [assignment(5, { duedate: 0 })] },
      ] }))
      .mockResolvedValueOnce(json(enrolled));
    const out = await run('edisciplinas_list_assignments', {});
    expect(out.courses).toHaveLength(1);
    expect(out.courses[0].assignments.map((a: any) => a.id)).toEqual([2, 3, 4]);
    expect(out.courses[0].assignments[0]).not.toHaveProperty('intro');
    expect(out.omittedClosed).toBe(2);
  });

  it('lists everything, with descriptions, for a single course', async () => {
    mockFetch.mockResolvedValueOnce(json({ courses: [{ id: 1, assignments: [assignment(1, { duedate: now() - DAY })] }] }));
    const out = await run('edisciplinas_list_assignments', { courseId: 1 });
    expect(out.courses[0].assignments[0].intro.text).toBe('texto');
  });
});

describe('course content', () => {
  const module = (extra: object) => ({
    id: 7, name: 'Aula', instance: 1, contextid: 1, modicon: '', modname: 'url', modplural: 'URLs', visible: 1, ...extra,
  });
  const link = (fileurl: string) => ({ type: 'url', filename: 'Aula', fileurl });

  it('reports external targets of url activities, flagged, and only http(s)', async () => {
    mockFetch.mockResolvedValueOnce(json([{ id: 1, section: 0, modules: [
      module({ contents: [link('https://www.youtube.com/watch?v=abc')] }),
      module({ contents: [link('javascript:alert(1)')] }),
      module({ modname: 'folder', contents: [{ type: 'file', filename: 'x', fileurl: 'https://evil.com/x' }] }),
    ] }]));
    const [youtube, script, folder] = (await run('edisciplinas_get_course_content', { courseId: 1 })).sections[0].modules;
    expect(youtube.contents[0]).toMatchObject({ fileurl: 'https://www.youtube.com/watch?v=abc', external: true });
    expect(script.contents[0]).not.toHaveProperty('fileurl');
    expect(folder.contents[0]).not.toHaveProperty('fileurl');
  });

  it('reports activity dates and human-readable availability', async () => {
    mockFetch.mockResolvedValueOnce(json([{ id: 1, section: 0, modules: [
      module({ availabilityinfo: 'Dispon&iacute;vel em <b>maio</b>', dates: [{ label: 'Due: ', timestamp: 1767225600, dataid: 'duedate' }] }),
    ] }]));
    const [mod] = (await run('edisciplinas_get_course_content', { courseId: 1 })).sections[0].modules;
    expect(mod.dates).toEqual([{ label: 'Due:', date: '2026-01-01T00:00:00.000Z' }]);
    expect(mod._fallback.availabilityInfo.text).toBe('Disponível em **maio**');
  });

  it('keeps contents when the dedicated module endpoint omits them', async () => {
    mockFetch
      .mockResolvedValueOnce(json([{ id: 1, section: 0, modules: [module({ contents: [link('https://youtu.be/abc')] })] }]))
      .mockResolvedValueOnce(json({ cm: { id: 7, course: 1, module: 1, instance: 1, section: 1, modname: 'url', name: 'Aula' } }));
    const out = await run('edisciplinas_get_activity_content', { courseId: 1, cmid: 7 });
    expect(out._fallback.contents[0].fileurl).toBe('https://youtu.be/abc');
  });

  // Production sends legacyfileslast: null, which failed validation for the whole course
  it('returns the page text when legacyfileslast is null', async () => {
    const courseModule = { id: 7, name: 'Programa', modname: 'page', instance: 1, contextid: 1, modicon: '', modplural: '' };
    mockFetch.mockImplementation(async (_url: string, init: any) => {
      const fn = new URLSearchParams(init.body).get('wsfunction');
      if (fn === 'mod_page_get_pages_by_courses') {
        return json({ pages: [{ id: 1, coursemodule: 7, course: 1, name: 'Programa', content: '<p>Ementa</p>', legacyfiles: 0, legacyfileslast: null }] });
      }
      if (fn === 'core_course_get_contents') return json([{ id: 1, section: 0, modules: [courseModule] }]);
      return json({ errorcode: 'accessexception', message: 'no' });
    });
    const result = await run('edisciplinas_get_activity_content', { courseId: 1, cmid: 7 });
    expect(JSON.stringify(result)).toContain('Ementa');
    expect(result.partialContent).toBeUndefined();
  });

  it('accepts resources whose legacyfileslast is null', async () => {
    mockFetch.mockResolvedValueOnce(json({ resources: [{ id: 1, coursemodule: 7, course: 1, name: 'Slides', legacyfiles: 0, legacyfileslast: null }] }));
    await expect(client.getResourcesByCourses([1])).resolves.toMatchObject({ resources: [{ coursemodule: 7 }] });
  });
});

describe('downloads', () => {
  const fileUrl = `${BASE}/webservice/pluginfile.php/1/mod_resource/content/1/aula.pdf`;
  const file = (body: string, contentType: string) => new Response(body, { headers: { 'content-type': contentType } });

  it('raises Moodle errors sent as HTTP 200 + JSON instead of saving them as the file', async () => {
    mockFetch.mockResolvedValueOnce(file('{"error":"Invalid token","errorcode":"invalidtoken"}', 'application/json; charset=utf-8'));
    await expect(client.downloadFile(fileUrl)).rejects.toThrow(MoodleAuthError);
    expect(fs.readdirSync(tmpDir)).toEqual([]);
  });

  it('still saves real JSON files', async () => {
    mockFetch.mockResolvedValueOnce(file('{"error":"dado qualquer"}', 'application/json'));
    await expect(client.downloadFile(fileUrl)).resolves.toMatchObject({ size: 25 });
  });

  it('uses the web service endpoint for session-only pluginfile URLs', async () => {
    mockFetch.mockResolvedValueOnce(file('pdf', 'application/pdf'));
    await client.downloadFile(fileUrl.replace('/webservice', ''));
    expect(new URL(mockFetch.mock.calls[0][0]).pathname).toBe('/webservice/pluginfile.php/1/mod_resource/content/1/aula.pdf');
  });

  it('rejects being redirected to a page', async () => {
    const page = file('<html>', 'text/html');
    Object.defineProperty(page, 'url', { value: `${BASE}/enrol/index.php?id=1` });
    mockFetch
      .mockResolvedValueOnce(new Response(null, { status: 303, headers: { location: '/enrol/index.php?id=1' } }))
      .mockResolvedValueOnce(page);
    await expect(client.downloadFile(fileUrl)).rejects.toThrow(MoodleDownloadError);
    expect(fs.readdirSync(tmpDir)).toEqual([]);
  });

  it('does not time out while data keeps arriving', async () => {
    let chunks = 5; // 5 x 100ms exceeds the 300ms timeout
    const body = new ReadableStream({
      async pull(controller) {
        await new Promise(resolve => setTimeout(resolve, 100));
        if (chunks-- > 0) controller.enqueue(new Uint8Array(10));
        else controller.close();
      },
    });
    mockFetch.mockResolvedValueOnce(new Response(body, { headers: { 'content-type': 'application/pdf' } }));
    await expect(client.downloadFile(fileUrl)).resolves.toMatchObject({ size: 50 });
  });
});

describe('HTML entities', () => {
  it('decodes Portuguese named entities, case-sensitively and only once', () => {
    expect(sanitizeHtml('<p>Avalia&ccedil;&atilde;o &Aacute;gua &ndash; 1&ordm; &amp;lt; &naoexiste;</p>'))
      .toBe('Avaliação Água – 1º &lt; &naoexiste;');
  });

  it('decodes entities in links before validating them', () => {
    expect(sanitizeHtml(`<a href="${BASE}/mod/x.php?a=1&amp;b=2">x</a>`)).toBe(`[x](${BASE}/mod/x.php?a=1&b=2)`);
    expect(sanitizeHtml('<a href="https&#58;//evil.com">x</a>')).not.toContain('evil.com');
  });
});
