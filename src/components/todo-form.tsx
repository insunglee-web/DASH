"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { TodoPriority } from "@/lib/todo/core";
import { inputClass, PRIORITY_LABEL } from "./todo-item";

export function TodoForm() {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [priority, setPriority] = useState<TodoPriority>("normal");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/todos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, dueDate, priority }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) setError(json.error ?? "추가하지 못했습니다.");
      else {
        setTitle("");
        setDueDate("");
        setPriority("normal");
        router.refresh();
      }
    } catch {
      setError("서버에 연결하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <input className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="할 일" aria-label="할 일" />
      <div className="flex gap-2">
        <input
          className={`${inputClass} tabular`}
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value.replace(/\D/g, "").slice(0, 8))}
          placeholder="기한 YYYYMMDD(선택)"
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
      <button
        type="submit"
        disabled={busy || !title.trim()}
        className="min-h-11 rounded-lg bg-accent px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60"
      >
        {busy ? "추가 중…" : "할 일 추가"}
      </button>
      {error ? <p className="text-sm text-urgent">{error}</p> : null}
    </form>
  );
}
