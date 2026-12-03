import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { isProduction } from "@/lib/env";
import { MS_STATE_COOKIE, msAuthorizeUrl, msConfigured } from "@/lib/mstodo/graph";

// 할 일 화면의 "Microsoft To Do 연결" 링크. 로그인 세션이 있어야 들어온다(proxy.ts).
export async function GET(request: NextRequest) {
  if (!msConfigured()) return NextResponse.redirect(new URL("/todos?ms=config", request.url));
  const state = randomBytes(32).toString("base64url");
  let url: string;
  try {
    url = msAuthorizeUrl(request.nextUrl.origin, state);
  } catch {
    return NextResponse.redirect(new URL("/todos?ms=config", request.url));
  }
  const response = NextResponse.redirect(url);
  response.cookies.set(MS_STATE_COOKIE, state, {
    httpOnly: true,
    secure: isProduction(),
    sameSite: "lax",
    path: "/api/auth/microsoft",
    maxAge: 600,
  });
  return response;
}
