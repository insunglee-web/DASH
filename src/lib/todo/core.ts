import { createHash } from "node:crypto";
import { addDays, isValidYmd, parseYmd, type Ymd } from "../date";

// 할 일의 순수 로직: 묶음, 기한 표시, 입력 검사, 분석 결과 정리. DB를 쓰지 않아 단위 테스트한다.

export type TodoPriority = "high" | "normal" | "low";
export type TodoStatus = "open" | "done";

export type TodoLike = { dueDate: string | null; priority: TodoPriority; createdAt: Date };

export type TodoBucket = "overdue" | "today" | "week" | "later" | "undated";

export const BUCKET_LABEL: Record<TodoBucket, string> = {
  overdue: "기한 지남",
  today: "오늘",
  week: "7일 안",
  later: "그 뒤",
  undated: "기한 없음",
};

const PRIORITY_RANK: Record<TodoPriority, number> = { high: 0, normal: 1, low: 2 };

export function bucketOf(dueDate: string | null, today: Ymd): TodoBucket {
  if (!dueDate) return "undated";
  if (dueDate < today) return "overdue";
  if (dueDate === today) return "today";
  if (dueDate <= addDays(today, 7)) return "week";
  return "later";
}

/** 기한 빠른 순 → 중요도 → 만든 순 */
export function compareTodos(a: TodoLike, b: TodoLike): number {
  if (a.dueDate !== b.dueDate) {
    if (!a.dueDate) return 1;
    if (!b.dueDate) return -1;
    return a.dueDate < b.dueDate ? -1 : 1;
  }
  const p = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  return p !== 0 ? p : a.createdAt.getTime() - b.createdAt.getTime();
}

export function groupTodos<T extends TodoLike>(todos: T[], today: Ymd): { bucket: TodoBucket; items: T[] }[] {
  const order: TodoBucket[] = ["overdue", "today", "week", "later", "undated"];
  const map = new Map<TodoBucket, T[]>(order.map((b) => [b, []]));
  for (const t of todos) map.get(bucketOf(t.dueDate, today))!.push(t);
  return order
    .map((bucket) => ({ bucket, items: map.get(bucket)!.sort(compareTodos) }))
    .filter((g) => g.items.length > 0);
}

/** 두 YYYYMMDD 사이 날짜 수(b - a) */
export function daysBetween(a: Ymd, b: Ymd): number {
  const pa = parseYmd(a);
  const pb = parseYmd(b);
  if (!pa || !pb) return 0;
  return Math.round((Date.UTC(pb.year, pb.month - 1, pb.day) - Date.UTC(pa.year, pa.month - 1, pa.day)) / 86_400_000);
}

/** "오늘", "내일", "D-3", "2일 지남" */
export function dueLabel(dueDate: string, today: Ymd): { text: string; tone: "urgent" | "important" | "muted" } {
  const diff = daysBetween(today, dueDate);
  if (diff < 0) return { text: `${-diff}일 지남`, tone: "urgent" };
  if (diff === 0) return { text: "오늘", tone: "urgent" };
  if (diff === 1) return { text: "내일", tone: "important" };
  return { text: `D-${diff}`, tone: diff <= 7 ? "important" : "muted" };
}

// ── 입력 검사 ──────────────────────────────────────────

export type TodoInput = {
  title?: string;
  detail?: string | null;
  dueDate?: string | null;
  priority?: TodoPriority;
  status?: TodoStatus;
};

const PRIORITIES: readonly string[] = ["high", "normal", "low"];

/** API 요청 본문 검사. 문제가 있으면 안내 문구를 돌려준다. requireTitle은 새로 만들 때 */
export function parseTodoInput(body: unknown, requireTitle: boolean): TodoInput | string {
  if (typeof body !== "object" || body === null) return "입력값이 올바르지 않습니다.";
  const v = body as Record<string, unknown>;
  const input: TodoInput = {};
  if (v.title !== undefined || requireTitle) {
    const title = typeof v.title === "string" ? v.title.trim() : "";
    if (!title || title.length > 200) return "할 일은 1~200자로 입력해 주세요.";
    input.title = title;
  }
  if (v.detail !== undefined) {
    if (v.detail !== null && typeof v.detail !== "string") return "메모가 올바르지 않습니다.";
    const detail = typeof v.detail === "string" ? v.detail.trim().slice(0, 2000) : "";
    input.detail = detail || null;
  }
  if (v.dueDate !== undefined) {
    if (v.dueDate === null || v.dueDate === "") input.dueDate = null;
    else if (typeof v.dueDate === "string" && isValidYmd(v.dueDate)) input.dueDate = v.dueDate;
    else return "기한은 YYYYMMDD 형식으로 입력해 주세요.";
  }
  if (v.priority !== undefined) {
    if (typeof v.priority !== "string" || !PRIORITIES.includes(v.priority)) return "중요도가 올바르지 않습니다.";
    input.priority = v.priority as TodoPriority;
  }
  if (v.status !== undefined) {
    if (v.status !== "open" && v.status !== "done") return "상태가 올바르지 않습니다.";
    input.status = v.status;
  }
  return input;
}

// ── 회의록 분석 결과 정리 ──────────────────────────────

export type ExtractedItem = {
  title: string;
  detail: string | null;
  due_date: string | null;
  priority: TodoPriority;
  owner: string | null;
};

const normalize = (s: string) => s.replace(/\s+/g, "").toLowerCase();

/** 회의록 날짜 + 정규화한 제목으로 만든 중복 방지 키 */
export function analysisKey(meetingDate: string, title: string): string {
  const hash = createHash("sha256").update(normalize(title)).digest("hex").slice(0, 12);
  return `analysis:${meetingDate}:${hash}`;
}

/** 모델 출력에서 쓸 수 있는 항목만 남긴다: 빈 제목·이미 있는 제목·잘못된 날짜 정리 */
export function cleanExtracted(items: ExtractedItem[], existingTitles: string[]): ExtractedItem[] {
  const seen = new Set(existingTitles.map(normalize));
  const out: ExtractedItem[] = [];
  for (const item of items) {
    const title = item.title.trim().slice(0, 200);
    if (!title || seen.has(normalize(title))) continue;
    seen.add(normalize(title));
    out.push({
      title,
      detail: item.detail?.trim().slice(0, 2000) || null,
      due_date: item.due_date && isValidYmd(item.due_date) ? item.due_date : null,
      priority: PRIORITIES.includes(item.priority) ? item.priority : "normal",
      owner: item.owner?.trim().slice(0, 50) || null,
    });
  }
  return out;
}
