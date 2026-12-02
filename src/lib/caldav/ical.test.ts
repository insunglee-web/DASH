import { describe, expect, it } from "vitest";
import { applyPatch, buildNewEvent, containsUid, expandCalendarObject, guardMutation } from "./ical";

const FROM = new Date("2026-11-01T00:00:00+09:00");
const TO = new Date("2027-01-01T00:00:00+09:00");

const SEOUL_TZ = [
  "BEGIN:VTIMEZONE",
  "TZID:Asia/Seoul",
  "BEGIN:STANDARD",
  "DTSTART:19700101T000000",
  "TZOFFSETFROM:+0900",
  "TZOFFSETTO:+0900",
  "TZNAME:KST",
  "END:STANDARD",
  "END:VTIMEZONE",
];

function cal(...lines: string[]) {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Naver//Calendar//KO", ...lines, "END:VCALENDAR"].join("\r\n");
}

describe("expandCalendarObject", () => {
  it("시간대가 있는 시간 지정 일정을 읽는다", () => {
    const [ev] = expandCalendarObject(
      cal(
        ...SEOUL_TZ,
        "BEGIN:VEVENT",
        "UID:a1",
        "DTSTAMP:20261120T000000Z",
        "LAST-MODIFIED:20261121T010203Z",
        "DTSTART;TZID=Asia/Seoul:20261202T100000",
        "DTEND;TZID=Asia/Seoul:20261202T113000",
        "SUMMARY:영업 미팅",
        "LOCATION:본사",
        "END:VEVENT",
      ),
      FROM,
      TO,
    );
    expect(ev).toMatchObject({
      icalUid: "a1",
      title: "영업 미팅",
      allDay: false,
      start: "2026-12-02T01:00:00.000Z",
      end: "2026-12-02T02:30:00.000Z",
      instanceStart: "2026-12-02T01:00:00.000Z",
      location: "본사",
      recurring: false,
      lastUpdated: "2026-11-21T01:02:03.000Z",
    });
  });

  it("시간대 정의가 없거나 시간대가 없는 시각은 서울 시각으로 본다", () => {
    const evs = expandCalendarObject(
      cal(
        "BEGIN:VEVENT",
        "UID:b1",
        "DTSTAMP:20261120T000000Z",
        "DTSTART;TZID=Asia/Seoul:20261203T090000",
        "DTEND;TZID=Asia/Seoul:20261203T100000",
        "SUMMARY:x",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:b2",
        "DTSTAMP:20261120T000000Z",
        "DTSTART:20261204T090000",
        "DURATION:PT30M",
        "SUMMARY:y",
        "END:VEVENT",
      ),
      FROM,
      TO,
    );
    expect(evs.map((e) => [e.icalUid, e.start, e.end])).toEqual([
      ["b1", "2026-12-03T00:00:00.000Z", "2026-12-03T01:00:00.000Z"],
      ["b2", "2026-12-04T00:00:00.000Z", "2026-12-04T00:30:00.000Z"],
    ]);
  });

  it("종일 일정은 YYYYMMDD, 종료일은 다음 날(배타적)로 준다", () => {
    const evs = expandCalendarObject(
      cal(
        "BEGIN:VEVENT",
        "UID:c1",
        "DTSTAMP:20261120T000000Z",
        "DTSTART;VALUE=DATE:20261210",
        "DTEND;VALUE=DATE:20261212",
        "SUMMARY:워크숍",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:c2",
        "DTSTAMP:20261120T000000Z",
        "DTSTART;VALUE=DATE:20261215",
        "SUMMARY:하루",
        "END:VEVENT",
      ),
      FROM,
      TO,
    );
    expect(evs.map((e) => [e.icalUid, e.allDay, e.startDate, e.endDate, e.instanceStart])).toEqual([
      ["c1", true, "20261210", "20261212", "2026-12-09T15:00:00.000Z"],
      ["c2", true, "20261215", "20261216", "2026-12-14T15:00:00.000Z"],
    ]);
  });

  it("반복 일정은 기간 안 회차로 펼치고 제외·변경 회차를 반영한다", () => {
    const evs = expandCalendarObject(
      cal(
        ...SEOUL_TZ,
        "BEGIN:VEVENT",
        "UID:r1",
        "DTSTAMP:20261101T000000Z",
        "DTSTART;TZID=Asia/Seoul:20261207T093000",
        "DTEND;TZID=Asia/Seoul:20261207T100000",
        "RRULE:FREQ=WEEKLY;COUNT=4",
        "EXDATE;TZID=Asia/Seoul:20261214T093000",
        "SUMMARY:주간 회의",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:r1",
        "DTSTAMP:20261101T000000Z",
        "RECURRENCE-ID;TZID=Asia/Seoul:20261221T093000",
        "DTSTART;TZID=Asia/Seoul:20261221T140000",
        "DTEND;TZID=Asia/Seoul:20261221T143000",
        "SUMMARY:주간 회의(변경)",
        "END:VEVENT",
      ),
      FROM,
      TO,
    );
    expect(evs.map((e) => [e.icalUid, e.title, e.start, e.recurring])).toEqual([
      ["r1", "주간 회의", "2026-12-07T00:30:00.000Z", true],
      ["r1", "주간 회의(변경)", "2026-12-21T05:00:00.000Z", true],
      ["r1", "주간 회의", "2026-12-28T00:30:00.000Z", true],
    ]);
  });

  it("기간 밖 일정은 뺀다", () => {
    const evs = expandCalendarObject(
      cal("BEGIN:VEVENT", "UID:o1", "DTSTAMP:20261120T000000Z", "DTSTART:20250101T000000Z", "DTEND:20250101T010000Z", "SUMMARY:old", "END:VEVENT"),
      FROM,
      TO,
    );
    expect(evs).toEqual([]);
  });
});

describe("buildNewEvent / applyPatch", () => {
  const now = new Date("2026-12-02T00:00:00Z");

  it("만든 시간 지정 일정을 다시 읽으면 같은 값이 나온다", () => {
    const ics = buildNewEvent(
      { calendarId: "c", title: "새 일정, 테스트; 쉼표", allDay: false, start: "2026-12-05T01:00:00.000Z", end: "2026-12-05T02:00:00.000Z", location: "서울" },
      "uid-1",
      now,
    );
    expect(containsUid(ics, "uid-1")).toBe(true);
    const [ev] = expandCalendarObject(ics, FROM, TO);
    expect(ev).toMatchObject({
      icalUid: "uid-1",
      title: "새 일정, 테스트; 쉼표",
      start: "2026-12-05T01:00:00.000Z",
      end: "2026-12-05T02:00:00.000Z",
      location: "서울",
      lastUpdated: now.toISOString(),
    });
  });

  it("종일 일정을 만들고 날짜를 고친다", () => {
    const ics = buildNewEvent({ calendarId: "c", title: "종일", allDay: true, startDate: "20261210" }, "uid-2", now);
    expect(ics).toContain("DTSTART;VALUE=DATE:20261210");
    expect(expandCalendarObject(ics, FROM, TO)[0]).toMatchObject({ startDate: "20261210", endDate: "20261211" });

    guardMutation(ics, "uid-2", now.toISOString());
    const later = new Date("2026-12-02T01:00:00Z");
    const patched = applyPatch(ics, "uid-2", { title: "종일2", startDate: "20261211", endDate: "20261213" }, later);
    const [ev] = expandCalendarObject(patched, FROM, TO);
    expect(ev).toMatchObject({ title: "종일2", startDate: "20261211", endDate: "20261213", lastUpdated: later.toISOString() });
    expect(patched).toContain("SEQUENCE:1");
  });

  it("시간 지정 일정의 시작만 바꾸면 종료는 그대로 둔다", () => {
    const ics = buildNewEvent(
      { calendarId: "c", title: "t", allDay: false, start: "2026-12-05T01:00:00.000Z", end: "2026-12-05T03:00:00.000Z" },
      "uid-3",
      now,
    );
    const [ev] = expandCalendarObject(applyPatch(ics, "uid-3", { start: "2026-12-05T02:00:00.000Z", location: "" }, now), FROM, TO);
    expect(ev).toMatchObject({ start: "2026-12-05T02:00:00.000Z", end: "2026-12-05T03:00:00.000Z", location: "" });
    expect(() => applyPatch(ics, "uid-3", { start: "2026-12-05T04:00:00.000Z" }, now)).toThrow(/늦어야/);
    expect(() => applyPatch(ics, "uid-3", { startDate: "20261205" }, now)).toThrow(/start\/end/);
  });

  it("다른 곳에서 바뀌었거나 반복 일정이면 막는다", () => {
    const ics = buildNewEvent({ calendarId: "c", title: "t", allDay: true, startDate: "20261210" }, "uid-4", now);
    expect(() => guardMutation(ics, "uid-4", "2026-12-01T00:00:00.000Z")).toThrow(/먼저 수정/);
    expect(() => guardMutation(ics, "nope", now.toISOString())).toThrow(/찾을 수 없/);
    const recurring = cal(
      "BEGIN:VEVENT",
      "UID:r2",
      "DTSTAMP:20261101T000000Z",
      "DTSTART:20261207T003000Z",
      "RRULE:FREQ=DAILY;COUNT=2",
      "SUMMARY:x",
      "END:VEVENT",
    );
    expect(() => guardMutation(recurring, "r2", "2026-11-01T00:00:00.000Z")).toThrow(/반복 일정/);
  });
});
