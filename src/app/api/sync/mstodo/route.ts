import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth/current-user";
import { syncMsTodo } from "@/lib/mstodo/sync";

// 할 일 화면의 "To Do 지금 동기화" 버튼
export const maxDuration = 300;

export async function POST() {
  const user = await currentUser();
  if (!user.ok) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: user.reason === "db_error" ? 500 : 401 });
  return NextResponse.json(await syncMsTodo(user.userId, { budgetMs: 240_000 }));
}
