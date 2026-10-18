import { NextResponse } from "next/server";
import { currentSession } from "@/lib/auth/current";
import { ensureAppUser } from "@/lib/db/user";
import { syncNotion } from "@/lib/notion/sync";
import { describeError } from "@/lib/security/mask";
import { analysisConfigured, analyzeNotes } from "@/lib/todo/analyze";

// 설정 화면의 "지금 동기화" 버튼 (로그인 세션 + 같은 출처 POST만, proxy에서 검사)
// 동기화가 끝나면 남은 시간 안에서 바뀐 회의록의 할 일을 뽑는다.
export const maxDuration = 300;

const TOTAL_BUDGET_MS = 270_000;

export async function POST() {
  const session = await currentSession();
  if (!session) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
  const startedAt = Date.now();
  try {
    const userId = await ensureAppUser(session);
    const result = await syncNotion(userId, { budgetMs: 200_000 });
    const synced = result.status === "success" || result.status === "partial";
    if (!synced || !analysisConfigured()) return NextResponse.json(result);
    const analysis = await analyzeNotes(userId, { budgetMs: TOTAL_BUDGET_MS - (Date.now() - startedAt) });
    return NextResponse.json({ ...result, todosAdded: analysis.todosAdded, analysisMessage: analysis.message });
  } catch (error) {
    console.error("[sync] Notion 수동 동기화 실패", describeError(error));
    return NextResponse.json({ status: "failed", message: "DB에 연결하지 못했습니다." }, { status: 500 });
  }
}
