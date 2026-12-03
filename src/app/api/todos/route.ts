import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth/current-user";
import { scheduleMsTodoSync } from "@/lib/mstodo/sync";
import { parseTodoInput } from "@/lib/todo/core";
import { createTodo } from "@/lib/todo/queries";

export async function POST(request: Request) {
  const user = await currentUser();
  if (!user.ok) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
  const input = parseTodoInput(await request.json().catch(() => null), true);
  if (typeof input === "string") return NextResponse.json({ error: input }, { status: 400 });
  const row = await createTodo(user.userId, { ...input, title: input.title! });
  scheduleMsTodoSync(user.userId);
  return NextResponse.json({ ok: true, id: row.id });
}
