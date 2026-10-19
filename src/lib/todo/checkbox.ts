import { createHash } from "node:crypto";
import { isValidYmd, type Ymd } from "../date";
import type { DocBlock, Segment } from "../notion/render";

// 회의록의 Notion 체크박스(to_do 블록)를 할 일로 옮기기 위한 순수 로직. DB를 쓰지 않아 단위 테스트한다.

export type CheckboxItem = { text: string; checked: boolean };

const segText = (s: Segment[]) => s.map((x) => x.text).join("").trim();

/** 본문(중첩 포함)에서 체크박스를 찾는다 */
export function extractCheckboxes(blocks: DocBlock[]): CheckboxItem[] {
  const out: CheckboxItem[] = [];
  const visit = (list: DocBlock[]) => {
    for (const b of list) {
      if (b.kind === "todo") {
        const text = segText(b.text);
        if (text) out.push({ text, checked: b.checked });
      }
      if ("children" in b && b.children) visit(b.children);
    }
  };
  visit(blocks);
  return out;
}

/** 페이지 + 체크박스 문장으로 만든 중복 방지 키(공백 차이는 무시) */
export function checkboxKey(notionPageId: string, text: string): string {
  const hash = createHash("sha256").update(text.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 16);
  return `notion:${notionPageId}:${hash}`;
}

/**
 * 문장 속 기한을 YYYYMMDD로 읽는다(YYYYMMDD, YYYY-MM-DD, M/D, M월 D일).
 * 연도가 없으면 회의 날짜의 연도를 쓰고, 회의 날짜보다 60일 넘게 이전이면 다음 해로 본다.
 */
export function extractDueDate(text: string, meetingDate: Ymd | null): Ymd | null {
  const full = /(20\d{2})[.\-/]?(\d{2})[.\-/]?(\d{2})/.exec(text);
  if (full) {
    const ymd = `${full[1]}${full[2]}${full[3]}`;
    if (isValidYmd(ymd)) return ymd;
  }
  const md = /(?:^|[^\d])(\d{1,2})\s*(?:\/|월\s*)(\d{1,2})\s*일?/.exec(text);
  if (!md || !meetingDate) return null;
  const month = Number(md[1]);
  const day = Number(md[2]);
  let year = Number(meetingDate.slice(0, 4));
  const pad = (n: number) => String(n).padStart(2, "0");
  let ymd = `${year}${pad(month)}${pad(day)}`;
  if (!isValidYmd(ymd)) return null;
  const meeting = Date.UTC(year, Number(meetingDate.slice(4, 6)) - 1, Number(meetingDate.slice(6, 8)));
  if (meeting - Date.UTC(year, month - 1, day) > 60 * 86_400_000) {
    year += 1;
    ymd = `${year}${pad(month)}${pad(day)}`;
    if (!isValidYmd(ymd)) return null;
  }
  return ymd;
}
