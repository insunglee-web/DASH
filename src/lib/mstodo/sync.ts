import "server-only";
import { after } from "next/server";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { syncRun, syncState, todo } from "@/db/schema";
import { describeError } from "../security/mask";
import { allTasks, graphFor, markConnection, msConfigured, msConnection, MsTodoError, targetList, type MsList } from "./graph";
import { decide, fromRemote, sameFields, toRemote, type LocalFields, type MsTask } from "./mapping";

// Microsoft To Do 양방향 동기화.
// - To Do에서 만든 작업 → 할 일로 가져온다(출처 mstodo)
// - 대시보드의 열린 할 일 중 아직 연결 안 된 것 → To Do에 만든다
// - 연결된 것은 고친 쪽을 반대편에 반영한다(양쪽 다 고쳤으면 대시보드 우선)
// - 한쪽에서 지우면 다른 쪽에서도 지운다(대시보드에서 지운 건 syncState.cursor.deleted에 모아 두었다가 지운다)

const LEASE_MS = 3 * 60 * 1000;
const AUTO_MIN_GAP_MS = 60 * 1000;

export type MsTodoSyncResult = {
  status: "success" | "partial" | "failed" | "skipped" | "not_configured";
  pulled: number;
  pushed: number;
  created: number;
  deleted: number;
  message?: string;
};

type Cursor = { listId?: string; deleted?: string[] };

const SYNC_COLUMNS = {
  id: todo.id,
  title: todo.title,
  detail: todo.detail,
  status: todo.status,
  priority: todo.priority,
  dueDate: todo.dueDate,
  msTaskId: todo.msTaskId,
  updatedAt: todo.updatedAt,
  msRemoteModified: todo.msRemoteModified,
  msSyncedAt: todo.msSyncedAt,
};

function fieldsOf(row: LocalFields): LocalFields {
  return { title: row.title, detail: row.detail, status: row.status, priority: row.priority, dueDate: row.dueDate };
}

function remoteDate(value: string | null | undefined): Date | null {
  const ms = value ? Date.parse(value.endsWith("Z") || /[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`) : NaN;
  return Number.isNaN(ms) ? null : new Date(ms);
}

function completedAtOf(task: MsTask): Date | null {
  if (task.status !== "completed") return null;
  return remoteDate(task.completedDateTime?.dateTime) ?? remoteDate(task.lastModifiedDateTime) ?? new Date();
}

/** 대시보드에서 지운 할 일의 To Do 작업 ID를 모아 둔다(다음 동기화 때 To Do에서도 지움) */
export async function rememberDeletedTasks(userId: string, taskIds: (string | null)[]) {
  const ids = taskIds.filter((x): x is string => typeof x === "string" && x.length > 0);
  if (ids.length === 0) return;
  const add = JSON.stringify(ids);
  await getDb()
    .insert(syncState)
    .values({ userId, source: "mstodo", cursor: { deleted: ids } })
    .onConflictDoUpdate({
      target: [syncState.userId, syncState.source],
      set: {
        cursor: sql`jsonb_set(coalesce(${syncState.cursor}, '{}'::jsonb), '{deleted}', coalesce(${syncState.cursor}->'deleted', '[]'::jsonb) || ${add}::jsonb)`,
      },
    });
}

/** 쓰기 요청 뒤나 화면을 열 때 응답을 막지 않고 뒤에서 동기화한다 */
export function scheduleMsTodoSync(userId: string, options: { throttle?: boolean } = {}) {
  if (!msConfigured()) return;
  after(async () => {
    try {
      if (!(await msConnection(userId))) return;
      if (options.throttle) {
        const [state] = await getDb()
          .select({ last: syncState.lastSuccessAt })
          .from(syncState)
          .where(and(eq(syncState.userId, userId), eq(syncState.source, "mstodo")));
        if (state?.last && Date.now() - state.last.getTime() < AUTO_MIN_GAP_MS) return;
      }
      await syncMsTodo(userId, { budgetMs: 50_000 });
    } catch (error) {
      console.error("[mstodo] 자동 동기화 실패", describeError(error));
    }
  });
}

export async function syncMsTodo(userId: string, options: { budgetMs?: number } = {}): Promise<MsTodoSyncResult> {
  const result: MsTodoSyncResult = { status: "success", pulled: 0, pushed: 0, created: 0, deleted: 0 };
  if (!msConfigured()) return { ...result, status: "not_configured", message: "MS_CLIENT_ID / MS_CLIENT_SECRET 환경 변수가 필요합니다." };

  const db = getDb();
  const startedAt = Date.now();
  const deadline = startedAt + (options.budgetMs ?? 240_000);
  const leaseUntil = new Date(startedAt + LEASE_MS);
  const [lease] = await db
    .insert(syncState)
    .values({ userId, source: "mstodo", leaseUntil })
    .onConflictDoUpdate({
      target: [syncState.userId, syncState.source],
      set: { leaseUntil },
      setWhere: sql`${syncState.leaseUntil} is null or ${syncState.leaseUntil} < now()`,
    })
    .returning({ cursor: syncState.cursor });
  if (!lease) return { ...result, status: "skipped", message: "이미 동기화가 진행 중입니다." };

  const [run] = await db.insert(syncRun).values({ userId, source: "mstodo" }).returning({ id: syncRun.id });
  let apiCalls = 0;
  const outOfTime = () => Date.now() > deadline;

  try {
    const g = await graphFor(userId);
    const list: MsList = await targetList(g);
    const cursor = (lease.cursor ?? {}) as Cursor;
    const listBase = `/me/todo/lists/${encodeURIComponent(list.id)}/tasks`;

    // 목록이 바뀌었으면(MS_TODO_LIST_NAME 변경) 예전 연결을 끊고 새 목록 기준으로 다시 맞춘다
    if (cursor.listId && cursor.listId !== list.id) {
      await db.update(todo).set({ msTaskId: null, msRemoteModified: null, msSyncedAt: null }).where(eq(todo.userId, userId));
    }

    // 1) 대시보드에서 지운 것 → To Do에서도 지운다
    const tombstones = [...new Set(cursor.deleted ?? [])];
    const doneTombstones: string[] = [];
    for (const id of tombstones) {
      if (outOfTime()) break;
      try {
        await g.send("DELETE", `${listBase}/${encodeURIComponent(id)}`);
        result.deleted++;
      } catch (error) {
        if ((error as { status?: number }).status !== 404) throw error;
      }
      doneTombstones.push(id);
    }

    const tasks = (await allTasks(g, list.id)).filter((t) => !doneTombstones.includes(t.id));
    const remoteIds = new Set(tasks.map((t) => t.id));
    const linked = await db.select(SYNC_COLUMNS).from(todo).where(and(eq(todo.userId, userId), isNotNull(todo.msTaskId)));
    const byTask = new Map(linked.map((r) => [r.msTaskId!, r]));

    // 2) To Do 쪽 작업 처리
    for (const task of tasks) {
      if (outOfTime()) {
        result.status = "partial";
        break;
      }
      const remote = fromRemote(task);
      const local = byTask.get(task.id);
      const now = new Date();
      if (!local) {
        await db
          .insert(todo)
          .values({
            userId,
            ...remote,
            source: "mstodo",
            msTaskId: task.id,
            msRemoteModified: remoteDate(task.lastModifiedDateTime),
            msSyncedAt: now,
            createdAt: now,
            updatedAt: now,
            completedAt: completedAtOf(task),
          })
          .onConflictDoNothing();
        result.pulled++;
        continue;
      }
      const action = decide(local, task.lastModifiedDateTime);
      if (action === "pull") {
        const changed = !sameFields(remote, fieldsOf(local));
        await db
          .update(todo)
          .set({
            ...(changed ? { ...remote, completedAt: remote.status === local.status ? undefined : completedAtOf(task) } : {}),
            msRemoteModified: remoteDate(task.lastModifiedDateTime),
            updatedAt: now,
            msSyncedAt: now,
          })
          .where(eq(todo.id, local.id));
        if (changed) result.pulled++;
      } else if (action === "push") {
        let modified = remoteDate(task.lastModifiedDateTime);
        if (!sameFields(remote, fieldsOf(local))) {
          const saved = await g.send<MsTask>("PATCH", `${listBase}/${encodeURIComponent(task.id)}`, toRemote(local));
          modified = remoteDate(saved?.lastModifiedDateTime) ?? modified;
          result.pushed++;
        }
        await db.update(todo).set({ msRemoteModified: modified, msSyncedAt: new Date() }).where(eq(todo.id, local.id));
      }
    }

    // 3) To Do에서 지운 것 → 대시보드에서도 지운다(전체 목록을 다 읽었을 때만)
    if (result.status === "success") {
      for (const row of linked) {
        if (!remoteIds.has(row.msTaskId!) && !doneTombstones.includes(row.msTaskId!)) {
          await db.delete(todo).where(eq(todo.id, row.id));
          result.deleted++;
        }
      }
    }

    // 4) 아직 연결 안 된 열린 할 일 → To Do에 만든다
    if (result.status === "success") {
      const fresh = await db
        .select(SYNC_COLUMNS)
        .from(todo)
        .where(and(eq(todo.userId, userId), isNull(todo.msTaskId), eq(todo.status, "open")));
      for (const row of fresh) {
        if (outOfTime()) {
          result.status = "partial";
          break;
        }
        const created = await g.send<MsTask>("POST", listBase, toRemote(fieldsOf(row)));
        if (!created?.id) continue;
        await db
          .update(todo)
          .set({ msTaskId: created.id, msRemoteModified: remoteDate(created.lastModifiedDateTime), msSyncedAt: new Date() })
          .where(eq(todo.id, row.id));
        result.created++;
      }
    }

    // 처리한 삭제 표시는 지우고(그 사이 새로 쌓인 건 남긴다) 목록 ID를 기억한다
    const doneJson = JSON.stringify(doneTombstones);
    await db
      .update(syncState)
      .set({
        cursor: sql`jsonb_build_object(
          'listId', ${list.id}::text,
          'deleted', coalesce((select jsonb_agg(x) from jsonb_array_elements_text(coalesce(${syncState.cursor}->'deleted', '[]'::jsonb)) as x where not (${doneJson}::jsonb ? x)), '[]'::jsonb)
        )`,
      })
      .where(and(eq(syncState.userId, userId), eq(syncState.source, "mstodo")));

    apiCalls = g.calls;
    if (result.status === "partial") result.message = "시간이 모자라 나머지는 다음 동기화에서 이어서 합니다.";
    await markConnection(userId, "active", null);
  } catch (error) {
    result.status = "failed";
    result.message =
      error instanceof MsTodoError ? error.message : `To Do 동기화 중 오류: ${describeError(error)}`;
    if (error instanceof MsTodoError && error.code === "reauth_required") {
      await markConnection(userId, "reauth_required", error.message).catch(() => undefined);
    } else if (!(error instanceof MsTodoError && (error.code === "not_connected" || error.code === "not_configured"))) {
      await markConnection(userId, "error", result.message.slice(0, 500)).catch(() => undefined);
    }
  } finally {
    const ok = result.status === "success" || result.status === "partial";
    await db
      .update(syncState)
      .set({
        leaseUntil: null,
        lastTickAt: new Date(),
        ...(ok ? { lastSuccessAt: new Date(), consecutiveFailures: 0 } : { consecutiveFailures: sql`${syncState.consecutiveFailures} + 1` }),
      })
      .where(and(eq(syncState.userId, userId), eq(syncState.source, "mstodo")));
    await db
      .update(syncRun)
      .set({
        finishedAt: new Date(),
        status: result.status === "not_configured" ? "skipped" : result.status,
        itemsFetched: result.pulled,
        itemsChanged: result.pulled + result.pushed + result.created + result.deleted,
        apiCalls,
        ...(result.message ? { errorMessage: result.message.slice(0, 500) } : {}),
      })
      .where(eq(syncRun.id, run.id));
  }
  return result;
}
