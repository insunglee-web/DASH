import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth/current-user";
import { scheduleMsTodoSync } from "@/lib/mstodo/sync";
import { parseTodoInput } from "@/lib/todo/core";
import { deleteTodo, updateTodo } from "@/lib/todo/queries";

export async function PATCH(request: Request, ctx: RouteContext<"/api/todos/[id]">) {
  const user = await currentUser();
  if (!user.ok) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
  const { id } = await ctx.params;
  const input = parseTodoInput(await request.json().catch(() => null), false);
  if (typeof input === "string") return NextResponse.json({ error: input }, { status: 400 });
  const ok = await updateTodo(user.userId, id, input);
  if (ok) scheduleMsTodoSync(user.userId);
  return ok ? NextResponse.json({ ok }) : NextResponse.json({ error: "할 일을 찾지 못했습니다." }, { status: 404 });
}

export async function DELETE(_request: Request, ctx: RouteContext<"/api/todos/[id]">) {
  const user = await currentUser();
  if (!user.ok) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
  const { id } = await ctx.params;
  const ok = await deleteTodo(user.userId, id);
  if (ok) scheduleMsTodoSync(user.userId);
  return ok ? NextResponse.json({ ok }) : NextResponse.json({ error: "할 일을 찾지 못했습니다." }, { status: 404 });
}
