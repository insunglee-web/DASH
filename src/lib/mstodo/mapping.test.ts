import { describe, expect, it } from "vitest";
import { decide, dueFromRemote, dueToRemote, fromRemote, sameFields, toRemote } from "./mapping";

describe("To Do 변환", () => {
  it("기한: To Do 앱 방식(0시 UTC)과 서울 0시(전날 15시 UTC) 모두 같은 날로 읽는다", () => {
    expect(dueFromRemote({ dateTime: "2026-12-05T00:00:00.0000000", timeZone: "UTC" })).toBe("20261205");
    expect(dueFromRemote({ dateTime: "2026-12-04T15:00:00.0000000", timeZone: "UTC" })).toBe("20261205");
    expect(dueFromRemote({ dateTime: "2026-12-05T00:00:00", timeZone: "Korea Standard Time" })).toBe("20261205");
    expect(dueFromRemote(null)).toBeNull();
    expect(dueFromRemote(dueToRemote("20261231"))).toBe("20261231");
    expect(dueToRemote(null)).toBeNull();
  });

  it("작업을 할 일로, 할 일을 작업으로 바꾼다", () => {
    const local = fromRemote({
      id: "t1",
      title: "  견적서 보내기 ",
      status: "completed",
      importance: "high",
      body: { content: "<p>A&amp;B</p><p>둘째 줄</p>", contentType: "html" },
      dueDateTime: { dateTime: "2026-12-10T00:00:00.0000000", timeZone: "UTC" },
    });
    expect(local).toEqual({ title: "견적서 보내기", detail: "A&B\n둘째 줄", status: "done", priority: "high", dueDate: "20261210" });
    expect(toRemote(local)).toMatchObject({ title: "견적서 보내기", status: "completed", importance: "high", body: { content: "A&B\n둘째 줄", contentType: "text" } });
    expect(fromRemote({ id: "t2", title: "", status: "inProgress" })).toMatchObject({ title: "(제목 없음)", status: "open", priority: "normal", detail: null });
    expect(sameFields(local, fromRemote({ ...toRemote(local), id: "x", body: { content: "A&B\n둘째 줄", contentType: "text" } }))).toBe(true);
  });
});

describe("동기화 방향", () => {
  const synced = new Date("2026-12-03T00:00:00Z");
  it("대시보드에서 고쳤으면 보낸다(양쪽 다 고쳐도)", () => {
    expect(decide({ updatedAt: new Date("2026-12-03T00:01:00Z"), msSyncedAt: synced, msRemoteModified: synced }, "2026-12-03T00:02:00Z")).toBe("push");
    expect(decide({ updatedAt: synced, msSyncedAt: null, msRemoteModified: null }, null)).toBe("push");
  });
  it("To Do에서만 고쳤으면 가져오고, 아무도 안 고쳤으면 그대로 둔다", () => {
    expect(decide({ updatedAt: synced, msSyncedAt: synced, msRemoteModified: synced }, "2026-12-03T00:05:00Z")).toBe("pull");
    expect(decide({ updatedAt: synced, msSyncedAt: synced, msRemoteModified: synced }, "2026-12-03T00:00:00Z")).toBe("none");
    expect(decide({ updatedAt: synced, msSyncedAt: synced, msRemoteModified: synced }, "2026-12-03T00:00:00.0000000Z")).toBe("none");
  });
});
