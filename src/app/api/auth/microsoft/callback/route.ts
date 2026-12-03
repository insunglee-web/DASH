import { NextResponse, type NextRequest } from "next/server";
import { currentUser } from "@/lib/auth/current-user";
import { audit } from "@/lib/db/audit";
import { connectWithCode, MS_STATE_COOKIE } from "@/lib/mstodo/graph";
import { syncMsTodo } from "@/lib/mstodo/sync";
import { safeEqual } from "@/lib/security/compare";
import { describeError } from "@/lib/security/mask";

export const maxDuration = 300;

function done(request: NextRequest, result: string) {
  const response = NextResponse.redirect(new URL(`/todos?ms=${result}`, request.url));
  response.cookies.delete({ name: MS_STATE_COOKIE, path: "/api/auth/microsoft" });
  return response;
}

export async function GET(request: NextRequest) {
  const user = await currentUser();
  if (!user.ok) return NextResponse.redirect(new URL("/login", request.url));

  const params = request.nextUrl.searchParams;
  const code = params.get("code");
  const state = params.get("state");
  const expected = request.cookies.get(MS_STATE_COOKIE)?.value;
  if (params.get("error")) return done(request, "denied");
  if (!code || !state || !expected || !safeEqual(state, expected)) return done(request, "state");

  try {
    await connectWithCode(user.userId, request.nextUrl.origin, code);
    await audit(user.userId, "mstodo.connect", null, "success");
  } catch (error) {
    console.error("[mstodo] 연결 실패", describeError(error));
    await audit(user.userId, "mstodo.connect", null, "failure");
    return done(request, "failed");
  }
  // 첫 동기화까지 해 두고 돌아간다
  await syncMsTodo(user.userId, { budgetMs: 200_000 }).catch((error) => console.error("[mstodo] 첫 동기화 실패", describeError(error)));
  return done(request, "connected");
}
