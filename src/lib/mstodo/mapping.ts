// Microsoft To Do 작업 ↔ 대시보드 할 일 변환과 동기화 방향 판단. DB·네트워크를 쓰지 않아 단위 테스트한다.
import type { TodoPriority, TodoStatus } from "../todo/core";

/** Graph todoTask 중 쓰는 필드 */
export type MsTask = {
  id: string;
  title?: string | null;
  status?: string | null;
  importance?: string | null;
  dueDateTime?: { dateTime: string; timeZone: string } | null;
  body?: { content?: string | null; contentType?: string | null } | null;
  lastModifiedDateTime?: string | null;
  completedDateTime?: { dateTime: string; timeZone: string } | null;
};

export type LocalFields = {
  title: string;
  detail: string | null;
  status: TodoStatus;
  priority: TodoPriority;
  dueDate: string | null;
};

/** 동기화에 필요한 할 일 상태 */
export type LinkedTodo = {
  updatedAt: Date;
  msRemoteModified: Date | null;
  msSyncedAt: Date | null;
};

const SEOUL_OFFSET_MS = 9 * 3_600_000;

/** To Do 기한 → YYYYMMDD(서울 날짜). UTC로 오면 서울 시각으로 바꿔 날짜를 읽는다 */
export function dueFromRemote(due: MsTask["dueDateTime"]): string | null {
  if (!due?.dateTime) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(due.dateTime);
  if (!m) return null;
  const tz = (due.timeZone ?? "").toLowerCase();
  if (tz === "utc" || tz === "etc/utc" || tz === "") {
    const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) + SEOUL_OFFSET_MS;
    return new Date(ms).toISOString().slice(0, 10).replace(/-/g, "");
  }
  return `${m[1]}${m[2]}${m[3]}`;
}

/** YYYYMMDD → To Do 기한. To Do 앱과 같이 그날 0시 UTC로 보낸다(서울로 읽어도 같은 날짜) */
export function dueToRemote(dueDate: string | null): MsTask["dueDateTime"] {
  if (!dueDate || !/^\d{8}$/.test(dueDate)) return null;
  return { dateTime: `${dueDate.slice(0, 4)}-${dueDate.slice(4, 6)}-${dueDate.slice(6, 8)}T00:00:00.0000000`, timeZone: "UTC" };
}

function bodyText(body: MsTask["body"]): string | null {
  let text = body?.content ?? "";
  if ((body?.contentType ?? "").toLowerCase() === "html") {
    text = text
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&");
  }
  text = text.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return text ? text.slice(0, 2000) : null;
}

export function fromRemote(task: MsTask): LocalFields {
  const importance = task.importance === "high" ? "high" : task.importance === "low" ? "low" : "normal";
  return {
    title: (task.title ?? "").trim().slice(0, 200) || "(제목 없음)",
    detail: bodyText(task.body),
    status: task.status === "completed" ? "done" : "open",
    priority: importance,
    dueDate: dueFromRemote(task.dueDateTime),
  };
}

export function toRemote(todo: LocalFields) {
  return {
    title: todo.title,
    status: todo.status === "done" ? "completed" : "notStarted",
    importance: todo.priority,
    dueDateTime: dueToRemote(todo.dueDate),
    body: { content: todo.detail ?? "", contentType: "text" },
  };
}

/**
 * 연결된 할 일에서 무엇을 할지.
 * - 대시보드에서 고쳤으면(updatedAt > msSyncedAt) 대시보드 쪽을 To Do로 보낸다(양쪽 다 고쳤어도 대시보드 우선)
 * - To Do에서만 고쳤으면 가져온다
 */
export function decide(local: LinkedTodo, remoteModified: string | null | undefined): "push" | "pull" | "none" {
  const localChanged = !local.msSyncedAt || local.updatedAt.getTime() > local.msSyncedAt.getTime();
  if (localChanged) return "push";
  const remote = remoteModified ? Date.parse(remoteModified) : NaN;
  const known = local.msRemoteModified?.getTime();
  if (!Number.isNaN(remote) && remote !== known) return "pull";
  return "none";
}

/** 두 값이 같으면 To Do로 보낼 필요가 없다(불필요한 수정 시각 변경 방지) */
export function sameFields(a: LocalFields, b: LocalFields): boolean {
  return a.title === b.title && (a.detail ?? null) === (b.detail ?? null) && a.status === b.status && a.priority === b.priority && a.dueDate === b.dueDate;
}
