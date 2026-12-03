"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type Result = {
  status: string;
  pagesFound?: number;
  contentsFetched?: number;
  calendars?: number;
  events?: number;
  todosAdded?: number;
  pagesAnalyzed?: number;
  message?: string;
  analysisMessage?: string;
  pulled?: number;
  pushed?: number;
  created?: number;
  deleted?: number;
};

function summary(result: Result): string {
  if (result.pagesAnalyzed !== undefined) return ` · 회의록 ${result.pagesAnalyzed}건 분석, 할 일 ${result.todosAdded ?? 0}건 추가`;
  if (result.pagesFound !== undefined) {
    const todos = result.todosAdded !== undefined ? `, 새 할 일 ${result.todosAdded}건` : "";
    return ` · 페이지 ${result.pagesFound}개, 본문 ${result.contentsFetched ?? 0}건${todos}`;
  }
  if (result.pulled !== undefined) {
    return ` · 가져옴 ${result.pulled}, 보냄 ${(result.pushed ?? 0) + (result.created ?? 0)}, 삭제 ${result.deleted ?? 0}`;
  }
  if (result.calendars !== undefined) return ` · 캘린더 ${result.calendars}개, 일정 ${result.events ?? 0}건`;
  return "";
}

const STATUS_LABEL: Record<string, string> = {
  success: "완료",
  partial: "일부 완료",
  skipped: "건너뜀",
  deferred: "나중에 다시 시도",
  failed: "실패",
  not_configured: "설정 필요",
};

export function SyncButton({ endpoint, label, busyLabel }: { endpoint: string; label: string; busyLabel?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch(endpoint, { method: "POST" });
      setResult((await res.json()) as Result);
      router.refresh();
    } catch {
      setResult({ status: "failed", message: "서버에 연결하지 못했습니다." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={run}
        disabled={busy}
        className="min-h-11 rounded-lg bg-accent px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60"
      >
        {busy ? (busyLabel ?? "동기화 중… (최대 몇 분)") : label}
      </button>
      {result ? (
        <p role="status" className={`text-sm ${result.status === "failed" ? "text-urgent" : "text-muted"}`}>
          {STATUS_LABEL[result.status] ?? result.status}
          {summary(result)}
          {result.message ? ` · ${result.message}` : ""}
          {result.analysisMessage ? ` · ${result.analysisMessage}` : ""}
        </p>
      ) : null}
    </div>
  );
}
