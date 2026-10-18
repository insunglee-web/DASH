import "server-only";
import { and, asc, desc, eq, gte, isNotNull, lte } from "drizzle-orm";
import { getDb } from "@/db/client";
import { notionPage, todo } from "@/db/schema";
import { audit } from "../db/audit";
import type { TodoInput, TodoPriority, TodoStatus } from "./core";

export type Todo = {
  id: string;
  title: string;
  detail: string | null;
  status: TodoStatus;
  priority: TodoPriority;
  dueDate: string | null;
  owner: string | null;
  source: "analysis" | "manual";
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

export async function deleteTodo(userId: string, id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const rows = await getDb()
    .delete(todo)
    .where(and(eq(todo.userId, userId), eq(todo.id, id)))
    .returning({ id: todo.id });
  if (rows.length > 0) await audit(userId, "todo.delete", id, "success");
  return rows.length > 0;
}
