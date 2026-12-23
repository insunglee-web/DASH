import { addDays, isValidYmd, seoulDayRange } from "../date";
import type { BridgeAction, BridgeCalendar, BridgeEvent } from "../gas/client";
import { BridgeError } from "../gas/client";
import { validateEventInput } from "./mapping";

// 숙박사업실 대시보드(NBDB)의 「영업 › 휴무·영업 일정」이 쓰는 공용 캘린더 통로.
// 로그인 없이 열리므로 아래 이름과 똑같은 캘린더 하나만 다룬다.
// 캘린더 ID는 밖에서 받지도, 돌려주지도 않는다 → 다른(개인) 캘린더는 읽거나 고칠 수 없다.
export const TEAM_CALENDAR = "놀발_휴무및영업";
// 달력 페이지가 열리는 주소 (짧은 주소와 원래 주소)
export const TEAM_ORIGINS = ["https://nolcal.vercel.app", "https://price-scraper-iota.vercel.app"];
const MAX_RANGE_DAYS = 800; // 이름 검색이 앞뒤 1년을 한 번에 읽는다

type Call = <T>(action: BridgeAction, params?: object) => Promise<T>;
export type TeamEvent = {
  uid: string;
  at: string;
  rev: string;
  title: string;
  allDay: boolean;
  start: string | null;
  end: string | null;
  firstDate: string | null;
  lastDate: string | null;
  location: string;
  memo: string;
  locked: boolean;
};

const sameName = (a: string) => a.normalize("NFC").replace(/\s+/g, "") === TEAM_CALENDAR;

async function calendarId(call: Call): Promise<string> {
  const hits = (await call<BridgeCalendar[]>("listCalendars")).filter((c) => sameName(c.name));
  if (hits.length === 0) throw new BridgeError("no_calendar", `네이버 캘린더에 「${TEAM_CALENDAR}」 캘린더가 아직 없어요.`);
  if (hits.length > 1) throw new BridgeError("ambiguous", `「${TEAM_CALENDAR}」 캘린더가 여러 개예요. 하나만 남겨 주세요.`);
  return hits[0].id;
}

export function toTeamEvent(e: BridgeEvent): TeamEvent {
  return {
    uid: e.icalUid,
    at: e.instanceStart,
    rev: e.lastUpdated,
    title: e.title,
    allDay: e.allDay,
    start: e.start,
    end: e.end,
    firstDate: e.startDate,
    lastDate: e.allDay && e.startDate ? (e.endDate && e.endDate > e.startDate ? addDays(e.endDate, -1) : e.startDate) : null,
    location: e.location ?? "",
    memo: e.description ?? "",
    locked: e.recurring,
  };
}

export async function listTeam(call: Call, from: string, to: string): Promise<TeamEvent[]> {
  if (!isValidYmd(from) || !isValidYmd(to) || to < from || addDays(from, MAX_RANGE_DAYS) < to) {
    throw new BridgeError("bad_request", "조회 기간이 올바르지 않아요.");
  }
  const id = await calendarId(call);
  const { events } = await call<{ events: BridgeEvent[] }>("listEvents", {
    calendarId: id,
    from: seoulDayRange(from).start.toISOString(),
    to: seoulDayRange(to).end.toISOString(),
  });
  return events.map(toTeamEvent);
}

export async function writeTeam(call: Call, body: Record<string, unknown>): Promise<TeamEvent | null> {
  const key = { icalUid: body.uid, instanceStart: body.at, expectedLastUpdated: body.rev };
  if (body.action === "delete") {
    await call("deleteEvent", { calendarId: await calendarId(call), ...key });
    return null;
  }
  if (body.action !== "create" && body.action !== "update") throw new BridgeError("bad_request", "지원하지 않는 요청이에요.");
  // 입력값에 캘린더가 섞여 와도 버리고, 검사용 이름만 넣는다
  const parsed = validateEventInput({ ...(body.event as object), calendarId: TEAM_CALENDAR });
  if (!parsed.ok) throw new BridgeError("bad_request", parsed.error);
  const id = await calendarId(call);
  const input = { ...parsed.value, calendarId: id };
  if (body.action === "create") return toTeamEvent(await call<BridgeEvent>("createEvent", input));

  if (body.wasAllDay !== input.allDay) {
    // 종일 ↔ 시간 지정은 한 일정 안에서 바꿀 수 없어, 새로 만든 뒤 예전 것을 지운다. 못 지우면 새것을 되돌린다
    const made = await call<BridgeEvent>("createEvent", input);
    try {
      await call("deleteEvent", { calendarId: id, ...key });
    } catch (error) {
      await call("deleteEvent", { calendarId: id, icalUid: made.icalUid, instanceStart: made.instanceStart, expectedLastUpdated: made.lastUpdated }).catch(() => undefined);
      throw error;
    }
    return toTeamEvent(made);
  }
  const patch = {
    title: input.title,
    location: input.location ?? "",
    description: input.description ?? "",
    ...(input.allDay ? { startDate: input.startDate, endDate: input.endDate } : { start: input.start, end: input.end }),
  };
  return toTeamEvent(await call<BridgeEvent>("updateEvent", { calendarId: id, ...key, patch }));
}
