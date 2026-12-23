import { NextResponse } from "next/server";
import { callCaldav, caldavConfigured } from "@/lib/caldav/client";
import { listTeam, TEAM_ORIGINS, writeTeam, type TeamEvent } from "@/lib/calendar/team";
import { BridgeError, type BridgeAction } from "@/lib/gas/client";

// 숙박사업실 대시보드의 휴무·영업 일정 (로그인 없음, 「놀발_휴무및영업」 캘린더 하나만). proxy.ts에서 이 주소만 예외로 둔다.
export const maxDuration = 60;

const HEADERS = {
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "no-store",
  Vary: "Origin",
};
const call = <T,>(action: BridgeAction, params: object = {}) => callCaldav<T>(action, params);
const originOf = (request: Request) => TEAM_ORIGINS.find((o) => o === request.headers.get("origin")) ?? null;
const headersFor = (request: Request) => ({ ...HEADERS, "Access-Control-Allow-Origin": originOf(request) ?? TEAM_ORIGINS[0] });
const reply = (request: Request, body: object, status = 200) => NextResponse.json(body, { status, headers: headersFor(request) });

// 같은 달을 여러 명이 열어도 네이버를 매번 부르지 않게 잠깐 기억한다
const cache = new Map<string, { at: number; events: TeamEvent[] }>();
const CACHE_MS = 20_000;
// 잘못된 반복 호출 방지: 서버 하나당 1분에 쓰기 40번까지
let writes: number[] = [];

// 화면에 보여 줘도 되는 안내만 그대로 돌려주고, 나머지는 서버 기록에만 남긴다
const SHOWN = new Set(["no_calendar", "ambiguous", "bad_request", "conflict", "not_found", "recurring_readonly", "forbidden", "caldav_unreachable", "caldav_unauthorized"]);
function fail(request: Request, error: unknown) {
  const code = error instanceof BridgeError ? error.code : "error";
  if (!SHOWN.has(code)) console.error("team-calendar", code, (error as Error)?.message);
  const message = SHOWN.has(code) ? (error as Error).message : "네이버 캘린더 처리 중 오류가 났어요. 잠시 뒤 다시 시도해 주세요.";
  return reply(request, { ok: false, code, error: message }, code === "conflict" ? 409 : code === "bad_request" ? 400 : 502);
}

export function OPTIONS(request: Request) {
  return new NextResponse(null, { status: 204, headers: headersFor(request) });
}

export async function GET(request: Request) {
  if (!caldavConfigured()) return reply(request, { ok: false, code: "server_not_configured", error: "네이버 캘린더 연결 정보가 없어요." }, 503);
  const q = new URL(request.url).searchParams;
  const from = q.get("from") ?? "";
  const to = q.get("to") ?? "";
  const key = `${from}|${to}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS && q.get("fresh") !== "1") return reply(request, { ok: true, events: hit.events });
  try {
    const events = await listTeam(call, from, to);
    if (cache.size > 30) cache.clear();
    cache.set(key, { at: Date.now(), events });
    return reply(request, { ok: true, events });
  } catch (error) {
    return fail(request, error);
  }
}

export async function POST(request: Request) {
  if (!originOf(request)) return reply(request, { ok: false, code: "forbidden", error: "허용되지 않은 곳에서 온 요청이에요." }, 403);
  if (!caldavConfigured()) return reply(request, { ok: false, code: "server_not_configured", error: "네이버 캘린더 연결 정보가 없어요." }, 503);
  const now = Date.now();
  writes = writes.filter((t) => now - t < 60_000);
  if (writes.length >= 40) return reply(request, { ok: false, code: "busy", error: "잠깐 동안 요청이 많았어요. 1분 뒤 다시 시도해 주세요." }, 429);
  writes.push(now);
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return reply(request, { ok: false, code: "bad_request", error: "입력값이 올바르지 않아요." }, 400);
  try {
    const event = await writeTeam(call, body);
    return reply(request, { ok: true, event });
  } catch (error) {
    return fail(request, error);
  } finally {
    cache.clear();
  }
}
