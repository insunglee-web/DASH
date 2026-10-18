import { describe, expect, it } from "vitest";
import { addMonths, daysInMonth, formatYmKo, isValidYm, monthGrid, resolveYm } from "./month";

describe("month", () => {
  it("월 더하기와 말일", () => {
    expect(addMonths("202610", 1)).toBe("202611");
    expect(addMonths("202612", 1)).toBe("202701");
    expect(addMonths("202601", -1)).toBe("202512");
    expect(daysInMonth("202602")).toBe(28);
    expect(daysInMonth("202802")).toBe(29);
    expect(formatYmKo("202610")).toBe("2026년 10월");
  });

  it("잘못된 값이면 이번 달", () => {
    expect(isValidYm("202613")).toBe(false);
    expect(resolveYm("202613", "20261018")).toBe("202610");
    expect(resolveYm("202511", "20261018")).toBe("202511");
    expect(resolveYm(undefined, "20261018")).toBe("202610");
  });

  it("일요일부터 시작하는 주로 나눈다", () => {
    // 20261001은 목요일, 20261031은 토요일
    const weeks = monthGrid("202610");
    expect(weeks).toHaveLength(5);
    expect(weeks[0][0]).toBe("20260927");
    expect(weeks[0][4]).toBe("20261001");
    expect(weeks[4][6]).toBe("20261031");
    expect(weeks.every((w) => w.length === 7)).toBe(true);
  });

  it("1일이 일요일이면 앞 달 칸이 없다", () => {
    // 20261101은 일요일
    expect(monthGrid("202611")[0][0]).toBe("20261101");
  });
});
