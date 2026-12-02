import "server-only";
import { randomUUID } from "node:crypto";
import { DAVClient, type DAVCalendar, type DAVCalendarObject } from "tsdav";
import { BridgeError, type BridgeAction, type BridgeCalendar, type BridgeEvent } from "../gas/client";
import type { EventInput } from "../calendar/mapping";
import { discoverCaldav } from "./discover";
import { applyPatch, buildNewEvent, containsUid, expandCalendarObject, guardMutation, type EventPatch } from "./ical";

// 네이버 캘린더 CalDAV 클라이언트. Apps Script 브리지와 같은 동작(listCalendars, listEvents, createEvent,
// updateEvent, deleteEvent)을 같은 응답 형식으로 처리해서, 동기화·쓰기 코드는 그대로 쓴다.
// 필요 환경 변수: NAVER_CALDAV_USER(네이버 아이디), NAVER_CALDAV_PASSWORD(애플리케이션 비밀번호)

const SERVER_URL = process.env.NAVER_CALDAV_URL || "https://caldav.calendar.naver.com";
const REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_COLOR = "#4f7cff";
const DAY_MS = 86_400_000;

export function caldavConfigured(): boolean {
  return Boolean(process.env.NAVER_CALDAV_USER && process.env.NAVER_CALDAV_PASSWORD);
}

/** 요청마다 시간 제한을 걸고, 401은 바로 인증 오류로 바꾼다 */
function guardedFetch(deadline?: number): typeof fetch {
  return async (input, init) => {
    const remaining = deadline ? Math.max(1_000, deadline - Date.now()) : REQUEST_TIMEOUT_MS;
    let response: Response;
    try {
      response = await fetch(input, { ...init, signal: AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, remaining)) });
    } catch {
      throw new BridgeError("caldav_unreachable", "네이버 캘린더 서버에 연결하지 못했습니다.");
    }
    if (response.status === 401) {
      await response.body?.cancel().catch(() => undefined);
      throw new BridgeError("caldav_unauthorized", "네이버 캘린더 로그인에 실패했습니다.");
    }
    return response;
  };
}

async function connect(deadline?: number): Promise<DAVClient> {
  const username = process.env.NAVER_CALDAV_USER;
  const password = process.env.NAVER_CALDAV_PASSWORD;
  if (!username || !password) throw new BridgeError("server_not_configured", "네이버 캘린더 환경 변수가 설정되지 않았습니다.");
  const client = new DAVClient({
    serverUrl: SERVER_URL,
    credentials: { username, password },
    authMethod: "Basic",
    defaultAccountType: "caldav",
    fetch: guardedFetch(deadline),
  });
  try {
    await client.login();
    return client;
  } catch (error) {
    if (error instanceof BridgeError) throw error;
    // 기본 방식이 실패하면 후보 주소를 직접 찾아본다
    try {
      const authorization = `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
      const doFetch = guardedFetch(deadline);
      const found = await discoverCaldav(SERVER_URL, username, async (url, body, depth) => {
        const res = await doFetch(url, {
          method: "PROPFIND",
          headers: { authorization, depth, "content-type": "application/xml; charset=utf-8" },
          body,
        });
        return { status: res.status, text: await res.text(), location: res.headers.get("location") };
      });
      client.authHeaders = { authorization };
      client.account = { accountType: "caldav", serverUrl: SERVER_URL, credentials: { username, password }, ...found };
      return client;
    } catch (fallbackError) {
      if (fallbackError instanceof BridgeError) throw fallbackError;
      if ((fallbackError as { status?: number }).status === 401) {
        throw new BridgeError("caldav_unauthorized", "네이버 캘린더 로그인에 실패했습니다.");
      }
      throw new BridgeError(
        "caldav_error",
        `네이버 캘린더 연결 중 오류: ${(error as Error).message} / ${(fallbackError as Error).message}`,
      );
    }
  }
}

function displayName(cal: DAVCalendar): string {
  if (typeof cal.displayName === "string" && cal.displayName.trim()) return cal.displayName.trim();
  return decodeURIComponent(cal.url.replace(/\/$/, "").split("/").pop() ?? "캘린더");
}

function color(cal: DAVCalendar): string {
  const c = typeof cal.calendarColor === "string" ? cal.calendarColor.trim() : "";
  return /^#[0-9a-f]{6}/i.test(c) ? c.slice(0, 7) : DEFAULT_COLOR;
}

async function eventCalendars(client: DAVClient): Promise<DAVCalendar[]> {
  const calendars = await client.fetchCalendars();
  // 일정(VEVENT)을 담는 캘린더만 쓴다(할 일 전용 캘린더 제외)
  return calendars.filter((c) => !c.components || c.components.length === 0 || c.components.includes("VEVENT"));
}

async function findCalendar(client: DAVClient, calendarId: unknown): Promise<DAVCalendar> {
  if (typeof calendarId !== "string" || !calendarId) throw new BridgeError("bad_request", "calendarId가 필요합니다.");
  const cal = (await eventCalendars(client)).find((c) => c.url === calendarId);
  if (!cal) throw new BridgeError("not_found", "캘린더를 찾을 수 없습니다. 동기화 후 다시 시도해 주세요.");
  return cal;
}

async function objectsInRange(client: DAVClient, calendar: DAVCalendar, from: Date, to: Date): Promise<DAVCalendarObject[]> {
  try {
    return await client.fetchCalendarObjects({ calendar, timeRange: { start: from.toISOString(), end: to.toISOString() } });
  } catch (error) {
    if (error instanceof BridgeError) throw error;
    // 기간 조회를 지원하지 않으면 전체를 받아 걸러낸다
    return client.fetchCalendarObjects({ calendar });
  }
}

function parseIso(value: unknown, field: string): Date {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  if (Number.isNaN(ms)) throw new BridgeError("bad_request", `${field} 값이 올바르지 않습니다.`);
  return new Date(ms);
}

const WIDE_FROM = new Date("1970-01-01T00:00:00Z");
const WIDE_TO = new Date("2200-01-01T00:00:00Z");

function singleEvent(ics: string, uid: string): BridgeEvent {
  const ev = expandCalendarObject(ics, WIDE_FROM, WIDE_TO).find((e) => e.icalUid === uid);
  if (!ev) throw new BridgeError("bad_response", "저장한 일정을 다시 읽지 못했습니다.");
  return ev;
}

async function refetch(client: DAVClient, calendar: DAVCalendar, url: string, fallback: string, uid: string): Promise<BridgeEvent> {
  try {
    const [obj] = await client.fetchCalendarObjects({ calendar, objectUrls: [url] });
    if (obj?.data && containsUid(obj.data, uid)) return singleEvent(obj.data, uid);
  } catch (error) {
    if (error instanceof BridgeError && error.code === "caldav_unauthorized") throw error;
  }
  return singleEvent(fallback, uid);
}

type Locator = { calendarId?: unknown; icalUid?: unknown; instanceStart?: unknown; expectedLastUpdated?: unknown };

async function locate(client: DAVClient, params: Locator) {
  const calendar = await findCalendar(client, params.calendarId);
  if (typeof params.icalUid !== "string" || !params.icalUid) throw new BridgeError("bad_request", "icalUid가 필요합니다.");
  const uid = params.icalUid;
  const at = parseIso(params.instanceStart, "instanceStart");
  const expected = parseIso(params.expectedLastUpdated, "expectedLastUpdated").toISOString();
  const objects = await objectsInRange(client, calendar, new Date(at.getTime() - 1.5 * DAY_MS), new Date(at.getTime() + 1.5 * DAY_MS));
  const matches = objects.filter((o) => typeof o.data === "string" && containsUid(o.data, uid));
  if (matches.length === 0) throw new BridgeError("not_found", "일정을 찾을 수 없습니다.");
  if (matches.length > 1) throw new BridgeError("ambiguous", "같은 일정이 여러 개 있습니다.");
  const object = matches[0];
  guardMutation(object.data as string, uid, expected);
  return { calendar, object, uid };
}

async function checkWrite(response: Response, what: string) {
  if (response.ok) return;
  await response.body?.cancel().catch(() => undefined);
  if (response.status === 412) throw new BridgeError("conflict", "다른 곳에서 먼저 수정된 일정입니다. 새로고침 후 다시 시도해 주세요.");
  if (response.status === 404) throw new BridgeError("not_found", "일정을 찾을 수 없습니다.");
  if (response.status === 403) throw new BridgeError("forbidden", "이 캘린더에는 쓸 수 없습니다.");
  throw new BridgeError("caldav_error", `${what}에 실패했습니다 (HTTP ${response.status}).`);
}

export async function callCaldav<T>(action: BridgeAction, params: object = {}, options: { deadline?: number } = {}): Promise<T> {
  const client = await connect(options.deadline);
  const p = params as Record<string, unknown>;

  switch (action) {
    case "ping": {
      const calendars = await eventCalendars(client);
      return { calendars: calendars.length } as T;
    }
    case "listCalendars": {
      const calendars = await eventCalendars(client);
      return calendars.map((c): BridgeCalendar => ({ id: c.url, name: displayName(c), color: color(c), writable: true })) as T;
    }
    case "listEvents": {
      const calendar = await findCalendar(client, p.calendarId);
      const from = parseIso(p.from, "from");
      const to = parseIso(p.to, "to");
      const events: BridgeEvent[] = [];
      for (const obj of await objectsInRange(client, calendar, from, to)) {
        if (typeof obj.data !== "string") continue;
        try {
          events.push(...expandCalendarObject(obj.data, from, to));
        } catch {
          /* 해석하지 못한 일정 하나 때문에 전체를 멈추지 않는다 */
        }
      }
      return { events, truncated: false } as T;
    }
    case "createEvent": {
      const input = params as EventInput;
      const calendar = await findCalendar(client, input.calendarId);
      const id = randomUUID();
      const uid = `${id}@dash`;
      const ics = buildNewEvent(input, uid);
      const url = new URL(`${id}.ics`, calendar.url.endsWith("/") ? calendar.url : `${calendar.url}/`).href;
      const response = await client.createCalendarObject({ calendar, iCalString: ics, filename: `${id}.ics` });
      await checkWrite(response, "일정 만들기");
      return (await refetch(client, calendar, url, ics, uid)) as T;
    }
    case "updateEvent": {
      const { calendar, object, uid } = await locate(client, p);
      const data = applyPatch(object.data as string, uid, (p.patch ?? {}) as EventPatch);
      const response = await client.updateCalendarObject({ calendarObject: { url: object.url, etag: object.etag, data } });
      await checkWrite(response, "일정 수정");
      return (await refetch(client, calendar, object.url, data, uid)) as T;
    }
    case "deleteEvent": {
      const { object } = await locate(client, p);
      const response = await client.deleteCalendarObject({ calendarObject: { url: object.url, etag: object.etag } });
      if (response.status !== 404) await checkWrite(response, "일정 삭제");
      return { deleted: true } as T;
    }
    default:
      throw new BridgeError("bad_request", "지원하지 않는 요청입니다.");
  }
}
