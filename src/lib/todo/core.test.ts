import { describe, expect, it } from "vitest";
import { analysisKey, bucketOf, cleanExtracted, compareTodos, daysBetween, dueLabel, groupTodos, parseTodoInput } from "./core";

const at = (iso: string) => new Date(iso);
const t = (dueDate: string | null, priority: "high" | "normal" | "low" = "normal", created = "2026-10-16T00:00:00Z") => ({
  dueDate,
  priority,
  createdAt: at(created),
});

describe("bucketOf", () => {
  const today = "20261018";
  it("기한으로 묶음을 정한다", () => {
    expect(bucketOf("20261017", today)).toBe("overdue");
    expect(bucketOf("20261018", today)).toBe("today");
    expect(bucketOf("20261025", today)).toBe("week");
    expect(bucketOf("20261026", today)).toBe("later");
    expect(bucketOf(null, today)).toBe("undated");
  });
});

describe("compareTodos / groupTodos", () => {
  it("기한 → 중요도 → 만든 순, 기한 없는 건 뒤로", () => {
    const list = [t(null, "high"), t("20261030", "low"), t("20261030", "high"), t("20261019")];
    expect([...list].sort(compareTodos).map((x) => `${x.dueDate}:${x.priority}`)).toEqual([
      "20261019:normal",
      "20261030:high",
      "20261030:low",
      "null:high",
    ]);
  });
  it("빈 묶음은 빼고 정해진 순서로 돌려준다", () => {
    const groups = groupTodos([t(null), t("20261001"), t("20261018")], "20261018");
    expect(groups.map((g) => g.bucket)).toEqual(["overdue", "today", "undated"]);
  });
});

describe("dueLabel", () => {
  it("D-day 표시", () => {
    expect(daysBetween("20261030", "20261102")).toBe(3);
    expect(dueLabel("20261016", "20261018")).toEqual({ text: "2일 지남", tone: "urgent" });
    expect(dueLabel("20261018", "20261018").text).toBe("오늘");
    expect(dueLabel("20261019", "20261018").text).toBe("내일");
    expect(dueLabel("20261030", "20261018")).toEqual({ text: "D-12", tone: "muted" });
  });
});

describe("parseTodoInput", () => {
  it("새 할 일은 제목이 필요하다", () => {
    expect(parseTodoInput({}, true)).toBe("할 일은 1~200자로 입력해 주세요.");
    expect(parseTodoInput({ title: "  보고서  ", dueDate: "", priority: "high" }, true)).toEqual({
      title: "보고서",
      dueDate: null,
      priority: "high",
    });
  });
  it("잘못된 값은 거절한다", () => {
    expect(parseTodoInput({ dueDate: "20261332" }, false)).toMatch(/YYYYMMDD/);
    expect(parseTodoInput({ priority: "urgent" }, false)).toMatch(/중요도/);
    expect(parseTodoInput({ status: "deleted" }, false)).toMatch(/상태/);
    expect(parseTodoInput(null, false)).toMatch(/입력값/);
  });
  it("수정은 보낸 필드만", () => {
    expect(parseTodoInput({ status: "done" }, false)).toEqual({ status: "done" });
  });
});

describe("analysis", () => {
  it("키는 공백·대소문자와 무관하다", () => {
    expect(analysisKey("20261016", "LMS 마케팅 요청")).toBe(analysisKey("20261016", "lms  마케팅요청"));
    expect(analysisKey("20261016", "a")).not.toBe(analysisKey("20261017", "a"));
  });
  it("이미 있는 제목·중복·빈 제목을 빼고 날짜를 검사한다", () => {
    const items = cleanExtracted(
      [
        { title: "보고하기", detail: null, due_date: "20261019", priority: "high", owner: null },
        { title: " 보고 하기 ", detail: "", due_date: null, priority: "low", owner: null },
        { title: "", detail: null, due_date: null, priority: "normal", owner: null },
        { title: "기존 일", detail: null, due_date: null, priority: "normal", owner: null },
        { title: "새 일", detail: " 메모 ", due_date: "2026-10-20", priority: "normal", owner: " 윤상 대리 " },
      ],
      ["기존일"],
    );
    expect(items).toEqual([
      { title: "보고하기", detail: null, due_date: "20261019", priority: "high", owner: null },
      { title: "새 일", detail: "메모", due_date: null, priority: "normal", owner: "윤상 대리" },
    ]);
  });
});
