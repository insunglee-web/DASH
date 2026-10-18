"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { TodoPriority, TodoStatus } from "@/lib/todo/core";

export type TodoView = {
  id: string;
  title: string;
  detail: string | null;
  status: TodoStatus;
  priority: TodoPriority;
  dueDate: string | null;
  owner: string | null;
  noteId: string | null;
  noteDate: string | null;
  /** 서버에서 계산한 기한 표시("D-3", "2일 지남") */
  due: { text: string; tone: "urgent" | "important" | "muted" } | null;
};

const TONE_CLASS = { urgent: "text-urgent", important: "text-important", muted: "text-muted" } as const;
export const PRIORITY_LABEL: Record<TodoPriority, string> = { high: "중요", normal: "보통", low: "낮음" };

async function send(id: string, method: "PATCH" | "DELETE", body?: unknown): Promise<string | null> {
  try {
    const res = await fetch(`/api/todos/${id}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.ok) return null;
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    return json.error ?? "저장하지 못했습니다.";
  } catch {
    return "서버에 연결하지 못했습니다.";
  }
}

export function TodoItem({ todo, compact = false }: { todo: TodoView; compact?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = todo.status === "done";

  const run = async (method: "PATCH" | "DELETE", body?: unknown) => {
    setBusy(true);
    setError(null);
    const err = await send(todo.id, method, body);
    setBusy(false);
    if (err) setError(err);
    else {
      setEditing(false);
      router.refresh();
    }
  };

  return (
    <li className="flex gap-3 py-2.5">
      <input
        type="checkbox"
        checked={done}
        disabled={busy}
        onChange={() => run("PATCH", { status: done ? "open" : "done" })}
        aria-label={done ? "다시 열기" : "완료"}
        className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--accent)]"
      />
      <div className="min-w-0 flex-1">
        {editing ? (
          <TodoEditForm todo={todo} busy={busy} onSave={(body) => run("PATCH", body)} onCancel={() => setEditing(false)} />
        ) : (
          <>
            <p className={`break-words ${done ? "text-muted line-through" : "font-medium"}`}>
              {todo.priority === "high" && !done ? <span className="mr-1 text-urgent">●</span> : null}
              {todo.title}
            </p>
            <p className="tabular mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted">
              {todo.due && !done ? <span className={`font-medium ${TONE_CLASS[todo.due.tone]}`}>{todo.due.text}</span> : null}
              {todo.dueDate ? <span>{todo.dueDate}</span> : null}
              {todo.owner ? <span>담당 {todo.owner}</span> : null}
              {todo.noteId && todo.noteDate && !compact ? (
                <Link href={`/notes/${todo.noteId}`} className="text-accent hover:underline">
                  {todo.noteDate} 회의록
                </Link>
              ) : null}
            </p>
            {todo.detail && !compact ? <p className="mt-1 text-sm break-words text-muted">{todo.detail}</p> : null}
            {!compact ? (
              <div className="mt-1.5 flex gap-2">
                <button type="button" onClick={() => setEditing(true)} className="min-h-8 rounded-md border border-border px-2.5 text-xs">
                  수정
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => window.confirm(`'${todo.title}'을(를) 지울까요?`) && run("DELETE")}
                  className="min-h-8 rounded-md border border-urgent/40 px-2.5 text-xs text-urgent disabled:opacity-60"
                >
                  삭제
                </button>
              </div>
            ) : null}
          </>
        )}
        {error ? <p className="mt-1 text-xs text-urgent">{error}</p> : null}
      </div>
    </li>
  );
}

export const inputClass =
  "min-h-11 w-full rounded-lg border border-border bg-surface px-3 text-[15px] focus:border-accent focus:outline-none";

function TodoEditForm({
  todo,
  busy,
  onSave,
  onCancel,
}: {
  todo: TodoView;
  busy: boolean;
  onSave: (body: unknown) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(todo.title);
  const [dueDate, setDueDate] = useState(todo.dueDate ?? "");
  const [priority, setPriority] = useState<TodoPriority>(todo.priority);
  const [detail, setDetail] = useState(todo.detail ?? "");

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ title, dueDate, priority, detail });
      }}
    >
      <input className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} aria-label="할 일" />
      <div className="flex gap-2">
        <input
          className={`${inputClass} tabular`}
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value.replace(/\D/g, "").slice(0, 8))}
          placeholder="기한 YYYYMMDD"
          inputMode="numeric"
          aria-label="기한"
        />
        <select className={inputClass} value={priority} onChange={(e) => setPriority(e.target.value as TodoPriority)} aria-label="중요도">
          {(["high", "normal", "low"] as const).map((p) => (
            <option key={p} value={p}>
              {PRIORITY_LABEL[p]}
            </option>
          ))}
        </select>
      </div>
      <textarea
        className={`${inputClass} py-2`}
        rows={2}
        value={detail}
        onChange={(e) => setDetail(e.target.value)}
        placeholder="메모(선택)"
        aria-label="메모"
      />
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="min-h-10 rounded-lg bg-accent px-4 text-sm font-medium text-white disabled:opacity-60">
          {busy ? "저장 중…" : "저장"}
        </button>
        <button type="button" onClick={onCancel} className="min-h-10 rounded-lg border border-border px-4 text-sm">
          취소
        </button>
      </div>
    </form>
  );
}
