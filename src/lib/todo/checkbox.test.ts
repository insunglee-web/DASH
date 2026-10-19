import { describe, expect, it } from "vitest";
import { checkboxKey, extractCheckboxes, extractDueDate } from "./checkbox";

describe("extractCheckboxes", () => {
  it("중첩된 체크박스까지 찾고 빈 체크박스는 뺀다", () => {
    const items = extractCheckboxes([
      { kind: "heading", level: 2, text: [{ text: "액션 아이템" }] },
      { kind: "todo", text: [{ text: "견적서 " }, { text: "회신", bold: true }], checked: false },
      {
        kind: "bulleted",
        text: [{ text: "마케팅" }],
        children: [{ kind: "todo", text: [{ text: "배너 시안 공유" }], checked: true }],
      },
      { kind: "todo", text: [{ text: "  " }], checked: false },
    ]);
    expect(items).toEqual([
      { text: "견적서 회신", checked: false },
      { text: "배너 시안 공유", checked: true },
    ]);
  });

  it("키는 공백 차이에 영향받지 않고 페이지마다 다르다", () => {
    expect(checkboxKey("p", "견적서  회신")).toBe(checkboxKey("p", " 견적서 회신 "));
    expect(checkboxKey("p", "a")).not.toBe(checkboxKey("q", "a"));
  });
});

describe("extractDueDate", () => {
  it("여러 날짜 표현을 YYYYMMDD로 읽는다", () => {
    expect(extractDueDate("20261020까지 제출", "20261016")).toBe("20261020");
    expect(extractDueDate("2026-10-21 마감", "20261016")).toBe("20261021");
    expect(extractDueDate("~10/25 회신", "20261016")).toBe("20261025");
    expect(extractDueDate("11월 3일까지 견적", "20261016")).toBe("20261103");
  });

  it("연말 회의의 연초 날짜는 다음 해로 본다", () => {
    expect(extractDueDate("1/10까지", "20261215")).toBe("20270110");
  });

  it("날짜가 없거나 잘못되면 null", () => {
    expect(extractDueDate("다음 회의 때 논의", "20261016")).toBeNull();
    expect(extractDueDate("13/40", "20261016")).toBeNull();
    expect(extractDueDate("10/20", null)).toBeNull();
  });
});
