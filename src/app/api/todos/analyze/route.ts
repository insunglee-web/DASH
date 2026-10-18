import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth/current-user";
import { analyzeNotes } from "@/lib/todo/analyze";
import { describeError } from "@/lib/security/mask";

// 할 일 화면의 "회의록에서 할 일 뽑기" 버튼
export const maxDuration = 300;

export async function POST() {
  const user = await currentUser();
  if (!user.ok) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
  try {
    return NextResponse.json(await analyzeNotes(user.userId, { budgetMs: 240_000 }));
  } catch (error) {
    console.error("[todo] 분석 실패", describeError(error));
    return NextResponse.json({ status: "failed", message: "DB에 연결하지 못했습니다." }, { status: 500 });
  }
}
