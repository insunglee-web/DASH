import ICAL from "ical.js";
import { addDays, isValidYmd } from "../date";
import { BridgeError, type BridgeEvent } from "../gas/client";
import type { EventInput } from "../calendar/mapping";

// 네이버 캘린더(CalDAV)의 iCalendar 문서 ↔ 대시보드 일정 형식(BridgeEvent) 변환.
// 네트워크를 쓰지 않아 단위 테스트로 검증한다. 시간대가 없거나 모르는 시각은 서울 시각으로 본다.

const SEOUL_OFFSET_MS = 9 * 60 * 60 * 1000;
const MAX_OCCURRENCES = 2000;

function parseComponent(ics: string): ICAL.Component {
  let comp: ICAL.Component;
  try {
    comp = new ICAL.Component(ICAL.parse(ics));
  } catch {
    throw new BridgeError("bad_response", "캘린더 일정을 해석하지 못했습니다.");
  }
  for (const tz of comp.getAllSubcomponents("vtimezone")) {
    try {
      ICAL.TimezoneService.register(tz);
    } catch {
      /* 잘못된 시간대 정의는 건너뛰고 서울 시각으로 본다 */
    }
  }
  return comp;
}

function isZoned(t: ICAL.Time): boolean {
  const zone = t.zone;
  if (!zone || zone === ICAL.Timezone.localTimezone) return false;
  if (zone === ICAL.Timezone.utcTimezone) return true;
  return Boolean(zone.tzid && zone.tzid !== "floating" && ICAL.TimezoneService.has(zone.tzid));
}

/** iCal 시각 → Date. 시간대를 모르면 서울 시각으로 본다 */
export function toDate(t: ICAL.Time): Date {
  if (!t.isDate && isZoned(t)) return t.toJSDate();
  return new Date(Date.UTC(t.year, t.month - 1, t.day, t.isDate ? 0 : t.hour, t.isDate ? 0 : t.minute, t.isDate ? 0 : t.second) - SEOUL_OFFSET_MS);
}

function ymdOf(t: ICAL.Time): string {
  return `${t.year}${String(t.month).padStart(2, "0")}${String(t.day).padStart(2, "0")}`;
}

function dateTime(ymd: string): ICAL.Time {
  return ICAL.Time.fromDateString(`${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`);
}

function utcTime(iso: string, field: string): ICAL.Time {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new BridgeError("bad_request", `${field} 시각 형식이 올바르지 않습니다.`);
  return ICAL.Time.fromJSDate(new Date(ms), true);
}

function lastUpdatedOf(vevent: ICAL.Component): string {
  const t = (vevent.getFirstPropertyValue("last-modified") ?? vevent.getFirstPropertyValue("dtstamp")) as ICAL.Time | null;
  return t ? toDate(t).toISOString() : new Date(0).toISOString();
}

function text(vevent: ICAL.Component, name: string): string {
  const v = vevent.getFirstPropertyValue(name);
  return typeof v === "string" ? v : "";
}

function hasRecurrence(vevent: ICAL.Component): boolean {
  return vevent.hasProperty("rrule") || vevent.hasProperty("rdate");
}

function toBridgeEvent(item: ICAL.Component, start: ICAL.Time, end: ICAL.Time | null, recurring: boolean, lastUpdated: string): BridgeEvent {
  const uid = text(item, "uid");
  if (start.isDate) {
    const startDate = ymdOf(start);
    const endDate = end && end.isDate && ymdOf(end) > startDate ? ymdOf(end) : addDays(startDate, 1);
    return {
      icalUid: uid,
      title: text(item, "summary"),
      allDay: true,
      start: null,
      end: null,
      startDate,
      endDate,
      instanceStart: toDate(start).toISOString(),
      location: text(item, "location"),
      description: text(item, "description"),
      recurring,
      lastUpdated,
    };
  }
  const startAt = toDate(start);
  const endAt = end ? toDate(end) : startAt;
  return {
    icalUid: uid,
    title: text(item, "summary"),
    allDay: false,
    start: startAt.toISOString(),
    end: (endAt > startAt ? endAt : startAt).toISOString(),
    startDate: null,
    endDate: null,
    instanceStart: startAt.toISOString(),
    location: text(item, "location"),
    description: text(item, "description"),
    recurring,
    lastUpdated,
  };
}

function overlaps(ev: BridgeEvent, from: Date, to: Date): boolean {
  const start = new Date(ev.instanceStart);
  const end = ev.allDay ? new Date(start.getTime() + (Number(dayCount(ev.startDate!, ev.endDate!)) * 86_400_000)) : new Date(ev.end!);
  if (end.getTime() === start.getTime()) return start >= from && start < to;
  return start < to && end > from;
}

function dayCount(startDate: string, endDate: string): number {
  const s = Date.UTC(+startDate.slice(0, 4), +startDate.slice(4, 6) - 1, +startDate.slice(6, 8));
  const e = Date.UTC(+endDate.slice(0, 4), +endDate.slice(4, 6) - 1, +endDate.slice(6, 8));
  return Math.max(1, Math.round((e - s) / 86_400_000));
}

/** CalDAV 일정 문서 하나를 [from, to) 기간의 일정(반복은 회차별)으로 펼친다 */
export function expandCalendarObject(ics: string, from: Date, to: Date): BridgeEvent[] {
  const comp = parseComponent(ics);
  const vevents = comp.getAllSubcomponents("vevent");
  const out: BridgeEvent[] = [];
  const masters = new Map<string, ICAL.Event>();
  const orphans: ICAL.Component[] = [];

  for (const v of vevents) {
    if (!v.hasProperty("recurrence-id")) masters.set(text(v, "uid"), new ICAL.Event(v));
  }
  for (const v of vevents) {
    if (!v.hasProperty("recurrence-id")) continue;
    const master = masters.get(text(v, "uid"));
    if (master) master.relateException(new ICAL.Event(v));
    else orphans.push(v);
  }

  for (const event of masters.values()) {
    const master = event.component;
    if (!master.getFirstPropertyValue("dtstart")) continue;
    if (!event.isRecurring()) {
      const ev = toBridgeEvent(master, event.startDate, event.endDate ?? null, event.exceptions.length > 0, lastUpdatedOf(master));
      if (overlaps(ev, from, to)) out.push(ev);
      continue;
    }
    const iterator = event.iterator();
    for (let i = 0, next = iterator.next(); next && i < MAX_OCCURRENCES; i++, next = iterator.next()) {
      const occ = event.getOccurrenceDetails(next);
      if (toDate(occ.startDate) >= to) break;
      const ev = toBridgeEvent(occ.item.component, occ.startDate, occ.endDate, true, lastUpdatedOf(occ.item.component));
      // 반복 일정 회차는 원본 UID로 묶는다
      ev.icalUid = text(master, "uid");
      if (overlaps(ev, from, to)) out.push(ev);
    }
  }

  for (const v of orphans) {
    const event = new ICAL.Event(v);
    const ev = toBridgeEvent(v, event.startDate, event.endDate ?? null, true, lastUpdatedOf(v));
    if (overlaps(ev, from, to)) out.push(ev);
  }
  return out;
}

function wrap(vevent: ICAL.Component): string {
  const cal = new ICAL.Component("vcalendar");
  cal.updatePropertyWithValue("version", "2.0");
  cal.updatePropertyWithValue("prodid", "-//personal-dashboard//KO");
  cal.addSubcomponent(vevent);
  return cal.toString();
}

function stamp(vevent: ICAL.Component, now: Date) {
  const t = ICAL.Time.fromJSDate(now, true);
  vevent.updatePropertyWithValue("dtstamp", t);
  vevent.updatePropertyWithValue("last-modified", t);
}

function setOptionalText(vevent: ICAL.Component, name: string, value: string | undefined) {
  if (value === undefined) return;
  if (value) vevent.updatePropertyWithValue(name, value);
  else vevent.removeAllProperties(name);
}

/** 새 일정 iCalendar 문서를 만든다 */
export function buildNewEvent(input: EventInput, uid: string, now: Date = new Date()): string {
  const vevent = new ICAL.Component("vevent");
  vevent.updatePropertyWithValue("uid", uid);
  vevent.updatePropertyWithValue("created", ICAL.Time.fromJSDate(now, true));
  stamp(vevent, now);
  vevent.updatePropertyWithValue("summary", input.title);
  setOptionalText(vevent, "location", input.location);
  setOptionalText(vevent, "description", input.description);
  const event = new ICAL.Event(vevent);
  if (input.allDay) {
    if (!isValidYmd(input.startDate)) throw new BridgeError("bad_request", "startDate 형식이 올바르지 않습니다.");
    const endDate = input.endDate ?? addDays(input.startDate, 1);
    if (!isValidYmd(endDate) || endDate <= input.startDate) throw new BridgeError("bad_request", "endDate는 startDate보다 늦어야 합니다.");
    event.startDate = dateTime(input.startDate);
    event.endDate = dateTime(endDate);
  } else {
    const start = utcTime(input.start, "start");
    const end = utcTime(input.end, "end");
    if (end.compare(start) <= 0) throw new BridgeError("bad_request", "end는 start보다 늦어야 합니다.");
    event.startDate = start;
    event.endDate = end;
  }
  return wrap(vevent);
}

export type EventPatch = {
  title?: string;
  location?: string;
  description?: string;
  start?: string;
  end?: string;
  startDate?: string;
  endDate?: string;
};

/** 문서 안에서 UID가 같은 원본 일정(반복 예외 제외)을 찾는다 */
function findMaster(comp: ICAL.Component, uid: string): ICAL.Component | null {
  return comp.getAllSubcomponents("vevent").find((v) => text(v, "uid") === uid && !v.hasProperty("recurrence-id")) ?? null;
}

/** 수정·삭제 전에 확인: 반복 일정이 아니고, 그 사이 다른 곳에서 바뀌지 않았는지 */
export function guardMutation(ics: string, uid: string, expectedLastUpdated: string): void {
  const comp = parseComponent(ics);
  const master = findMaster(comp, uid);
  if (!master) throw new BridgeError("not_found", "일정을 찾을 수 없습니다.");
  const exceptions = comp.getAllSubcomponents("vevent").some((v) => v.hasProperty("recurrence-id"));
  if (hasRecurrence(master) || exceptions) {
    throw new BridgeError("recurring_readonly", "반복 일정은 대시보드에서 수정할 수 없습니다. 네이버 캘린더에서 수정해 주세요.");
  }
  if (Date.parse(lastUpdatedOf(master)) !== Date.parse(expectedLastUpdated)) {
    throw new BridgeError("conflict", "다른 곳에서 먼저 수정된 일정입니다. 새로고침 후 다시 시도해 주세요.");
  }
}

/** 일정 문서에 수정 내용을 반영한 새 문서를 돌려준다(guardMutation을 먼저 통과해야 한다) */
export function applyPatch(ics: string, uid: string, patch: EventPatch, now: Date = new Date()): string {
  const comp = parseComponent(ics);
  const vevent = findMaster(comp, uid);
  if (!vevent) throw new BridgeError("not_found", "일정을 찾을 수 없습니다.");
  const event = new ICAL.Event(vevent);

  if (patch.title !== undefined) {
    const title = String(patch.title).trim();
    if (!title) throw new BridgeError("bad_request", "제목을 입력해 주세요.");
    vevent.updatePropertyWithValue("summary", title.slice(0, 200));
  }
  if (patch.location !== undefined) setOptionalText(vevent, "location", String(patch.location).slice(0, 500));
  if (patch.description !== undefined) setOptionalText(vevent, "description", String(patch.description).slice(0, 2000));

  if (event.startDate.isDate) {
    if (patch.start !== undefined || patch.end !== undefined) throw new BridgeError("bad_request", "종일 일정은 startDate/endDate로 수정합니다.");
    if (patch.startDate !== undefined) {
      if (!isValidYmd(patch.startDate)) throw new BridgeError("bad_request", "startDate 형식이 올바르지 않습니다.");
      const endDate = patch.endDate || addDays(patch.startDate, 1);
      if (!isValidYmd(endDate) || endDate <= patch.startDate) throw new BridgeError("bad_request", "endDate는 startDate보다 늦어야 합니다.");
      vevent.removeAllProperties("duration");
      event.startDate = dateTime(patch.startDate);
      event.endDate = dateTime(endDate);
    }
  } else {
    if (patch.startDate !== undefined || patch.endDate !== undefined) throw new BridgeError("bad_request", "시간 지정 일정은 start/end로 수정합니다.");
    if (patch.start !== undefined || patch.end !== undefined) {
      const start = patch.start !== undefined ? utcTime(patch.start, "start") : ICAL.Time.fromJSDate(toDate(event.startDate), true);
      const end =
        patch.end !== undefined
          ? utcTime(patch.end, "end")
          : ICAL.Time.fromJSDate(toDate(event.endDate ?? event.startDate), true);
      if (end.compare(start) <= 0) throw new BridgeError("bad_request", "end는 start보다 늦어야 합니다.");
      vevent.removeAllProperties("duration");
      event.startDate = start;
      event.endDate = end;
    }
  }

  const seq = Number(vevent.getFirstPropertyValue("sequence") ?? 0);
  vevent.updatePropertyWithValue("sequence", Number.isFinite(seq) ? seq + 1 : 1);
  stamp(vevent, now);
  return comp.toString();
}

/** 문서에 이 UID의 일정이 들어 있는지 */
export function containsUid(ics: string, uid: string): boolean {
  try {
    return findMaster(parseComponent(ics), uid) !== null;
  } catch {
    return false;
  }
}
