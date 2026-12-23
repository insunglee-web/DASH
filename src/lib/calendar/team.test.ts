import { describe, expect, it, vi } from "vitest";
import type { BridgeEvent } from "../gas/client";
import { listTeam, TEAM_CALENDAR, writeTeam } from "./team";

const TEAM = "https://caldav/team/";
const PRIVATE = "https://caldav/private/";
const ev = (over: Partial<BridgeEvent> = {}): BridgeEvent => ({
  icalUid: "u1", title: "[휴무] 홍길동 · 연차", allDay: true, start: null, end: null, startDate: "20270104", endDate: "20270106",
  instanceStart: "2027-01-03T15:00:00.000Z", location: "", description: "", recurring: false, lastUpdated: "2026-12-23T00:00:00.000Z", ...over,
});
function fake(calendars = [{ id: PRIVATE, name: "내 캘린더" }, { id: TEAM, name: TEAM_CALENDAR }], over: Record<string, () => unknown> = {}) {
  return vi.fn(async (action: string, ...rest: object[]) => {
    void rest;
    if (over[action]) return over[action]();
    if (action === "listCalendars") return calendars;
    if (action === "listEvents") return { events: [ev()] };
    return ev();
  });
}
const used = (f: ReturnType<typeof fake>) => f.mock.calls.filter((c) => c[0] !== "listCalendars").map((c) => (c[1] as { calendarId: string }).calendarId);
const event = { title: "[영업] 태호 · 미팅", allDay: true, startDate: "20270104", lastDate: "20270105" };

describe("team calendar", () => {
  it("정해진 캘린더만 읽고 마지막 날을 돌려준다", async () => {
    const f = fake();
    const [e] = await listTeam(f as never, "20270101", "20270131");
    expect(used(f)).toEqual([TEAM]);
    expect([e.firstDate, e.lastDate]).toEqual(["20270104", "20270105"]);
    expect(JSON.stringify(e)).not.toContain("caldav/");
  });
  it("다른 캘린더 ID를 보내도 무시한다", async () => {
    const f = fake();
    await writeTeam(f as never, { action: "create", calendarId: PRIVATE, event: { ...event, calendarId: PRIVATE } });
    await writeTeam(f as never, { action: "update", calendarId: PRIVATE, wasAllDay: true, uid: "u1", event: { ...event, calendarId: PRIVATE } });
    await writeTeam(f as never, { action: "delete", calendarId: PRIVATE, uid: "u1" });
    expect(used(f)).toEqual([TEAM, TEAM, TEAM]);
  });
  it("캘린더가 없으면 아무것도 건드리지 않는다", async () => {
    const f = fake([{ id: PRIVATE, name: "내 캘린더" }]);
    await expect(writeTeam(f as never, { action: "delete", uid: "u1" })).rejects.toMatchObject({ code: "no_calendar" });
    await expect(listTeam(f as never, "20270101", "20270131")).rejects.toMatchObject({ code: "no_calendar" });
    expect(used(f)).toEqual([]);
  });
  it("종일을 시간 지정으로 바꾸다 실패하면 새로 만든 것을 되돌린다", async () => {
    let n = 0;
    const f = fake(undefined, { deleteEvent: () => { if (n++ === 0) throw new Error("x"); return {}; } });
    await expect(writeTeam(f as never, { action: "update", wasAllDay: true, uid: "u1", event: { title: "a", allDay: false, start: "2027-01-04T01:00:00Z", end: "2027-01-04T02:00:00Z" } })).rejects.toThrow("x");
    expect(f.mock.calls.map((c) => c[0])).toEqual(["listCalendars", "createEvent", "deleteEvent", "deleteEvent"]);
  });
  it("너무 긴 기간과 모르는 동작은 거절한다", async () => {
    await expect(listTeam(fake() as never, "20270101", "20301231")).rejects.toMatchObject({ code: "bad_request" });
    await expect(writeTeam(fake() as never, { action: "listCalendars" })).rejects.toMatchObject({ code: "bad_request" });
  });
});
