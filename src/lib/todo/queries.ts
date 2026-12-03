import "server-only";
import { and, asc, desc, eq, gte, isNotNull, lte, notInArray, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { notionPage, todo } from "@/db/schema";
import { audit } from "../db/audit";
import { rememberDeletedTasks } from "../mstodo/sync";
import type { DocBlock } from "../notion/render";
import { checkboxKey, extractCheckboxes, extractDueDate } from "./checkbox";
import type { TodoInput, TodoPriority, TodoStatus } from "./core";

export type Todo = {
  id: string;
  title: string;
  detail: string | null;
  status: TodoStatus;
  priority: TodoPriority;
  dueDate: string | null;
  owner: string | null;
  source: "analysis" | "manual" | "notion" | "mstodo";
  noteId: string | null;
  noteDate: string | null;
  createdAt: Date;
  completedAt: Date | null;
};

const columns = {
  id: todo.id,
  title: todo.title,
  detail: todo.detail,
  status: todo.status,
  priority: todo.priority,
  dueDate: todo.dueDate,
  owner: todo.owner,
  source: todo.source,
  noteId: todo.notionPageId,
  noteDate: notionPage.meetingDate,
  createdAt: todo.createdAt,
  completedAt: todo.completedAt,
};

function base() {
  return getDb().select(columns).from(todo).leftJoin(notionPage, eq(notionPage.id, todo.notionPageId)).$dynamic();
}

export async function openTodos(userId: string): Promise<Todo[]> {
  return base().where(and(eq(todo.userId, userId), eq(todo.status, "open")));
}

/** 최근에 끝낸 할 일 */
export async function doneTodos(userId: string, limit = 30): Promise<Todo[]> {
  return base()
    .where(and(eq(todo.userId, userId), eq(todo.status, "done")))
    .orderBy(desc(todo.completedAt))
    .limit(limit);
}

/** 달력용: 기한이 [from, to]인 할 일(끝낸 것 포함) */
export async function todosDueBetween(userId: string, from: string, to: string): Promise<Todo[]> {
  return base()
    .where(and(eq(todo.userId, userId), isNotNull(todo.dueDate), gte(todo.dueDate, from), lte(todo.dueDate, to)))
    .orderBy(asc(todo.dueDate), asc(todo.status));
}

export async function todosForNote(userId: string, noteId: string): Promise<Todo[]> {
  return base()
    .where(and(eq(todo.userId, userId), eq(todo.notionPageId, noteId)))
    .orderBy(asc(todo.createdAt));
}

// ── 쓰기 ──────────────────────────────────────────────

export async function createTodo(userId: string, input: TodoInput & { title: string }) {
  const [row] = await getDb()
    .insert(todo)
    .values({
      userId,
      title: input.title,
      detail: input.detail ?? null,
      dueDate: input.dueDate ?? null,
      priority: input.priority ?? "normal",
      source: "manual",
    })
    .returning({ id: todo.id });
  await audit(userId, "todo.create", row.id, "success");
  return row;
}

export async function updateTodo(userId: string, id: string, input: TodoInput): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const set: Partial<typeof todo.$inferInsert> = { updatedAt: new Date() };
  if (input.title !== undefined) set.title = input.title;
  if (input.detail !== undefined) set.detail = input.detail;
  if (input.dueDate !== undefined) set.dueDate = input.dueDate;
  if (input.priority !== undefined) set.priority = input.priority;
  if (input.status !== undefined) {
    set.status = input.status;
    set.completedAt = input.status === "done" ? new Date() : null;
  }
  const rows = await getDb()
    .update(todo)
    .set(set)
    .where(and(eq(todo.userId, userId), eq(todo.id, id)))
    .returning({ id: todo.id });
  if (rows.length > 0) await audit(userId, "todo.update", id, "success", { fields: Object.keys(input) });
  return rows.length > 0;
}

/**
 * 회의록 동기화 때 그 페이지의 Notion 체크박스를 할 일로 반영한다.
 * - 새 체크박스 → 할 일 추가(기한은 문장에서 읽음)
 * - Notion에서 체크/해제 → 완료/다시 열림
 * - 회의록에서 지운 체크박스는, 아직 열린 할 일이면 지운다(끝낸 것은 기록으로 남김)
 */
export async function syncCheckboxTodos(
  userId: string,
  page: { id: string; notionPageId: string; meetingDate: string | null },
  blocks: DocBlock[],
): Promise<number> {
  const db = getDb();
  const keys: string[] = [];
  for (const item of extractCheckboxes(blocks)) {
    const sourceKey = checkboxKey(page.notionPageId, item.text);
    if (keys.includes(sourceKey)) continue;
    keys.push(sourceKey);
    const status: TodoStatus = item.checked ? "done" : "open";
    await db
      .insert(todo)
      .values({
        userId,
        title: item.text.slice(0, 200),
        status,
        source: "notion",
        notionPageId: page.id,
        sourceKey,
        dueDate: extractDueDate(item.text, page.meetingDate),
        completedAt: item.checked ? new Date() : null,
      })
      .onConflictDoUpdate({
        target: [todo.userId, todo.sourceKey],
        set: {
          status,
          completedAt: item.checked ? sql`coalesce(${todo.completedAt}, now())` : null,
          updatedAt: new Date(),
        },
        // 체크 상태가 그대로면 건드리지 않는다(수정 시각이 바뀌면 To Do 쪽 변경을 덮어쓰게 된다)
        setWhere: sql`${todo.status} is distinct from excluded.status`,
      });
  }
  const removed = await db
    .delete(todo)
    .where(
      and(
        eq(todo.userId, userId),
        eq(todo.source, "notion"),
        eq(todo.notionPageId, page.id),
        eq(todo.status, "open"),
        ...(keys.length > 0 ? [notInArray(todo.sourceKey, keys)] : []),
      ),
    )
    .returning({ msTaskId: todo.msTaskId });
  await rememberDeletedTasks(userId, removed.map((r) => r.msTaskId));
  return keys.length;
}

export async function deleteTodo(userId: string, id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const rows = await getDb()
    .delete(todo)
    .where(and(eq(todo.userId, userId), eq(todo.id, id)))
    .returning({ id: todo.id, msTaskId: todo.msTaskId });
  if (rows.length > 0) {
    await rememberDeletedTasks(userId, rows.map((r) => r.msTaskId));
    await audit(userId, "todo.delete", id, "success");
  }
  return rows.length > 0;
}
