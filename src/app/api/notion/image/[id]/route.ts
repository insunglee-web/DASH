import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth/current-user";
import { NotionError, normalizeId, notionConfigFromEnv, notionGet } from "@/lib/notion/client";

// 회의록 이미지 프록시: Notion 이미지 주소는 1시간 뒤 만료되므로, 볼 때마다 블록을 다시 읽어 새 주소로 받아 그대로 전달한다.
// 주소는 요청값이 아니라 Notion이 돌려준 블록에서만 가져온다(임의 주소 요청 방지).

const MAX_BYTES = 20 * 1024 * 1024;

type ImageBlock = {
  type?: string;
  image?: { type?: string; file?: { url?: string }; external?: { url?: string } };
};

export async function GET(_request: Request, ctx: RouteContext<"/api/notion/image/[id]">) {
  const user = await currentUser();
  if (!user.ok) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
  const id = normalizeId((await ctx.params).id);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return NextResponse.json({ error: "잘못된 이미지입니다." }, { status: 400 });
  }

  let block: ImageBlock;
  try {
    block = await notionGet<ImageBlock>(notionConfigFromEnv(Date.now() + 15_000), `/blocks/${id}`);
  } catch (error) {
    const status = error instanceof NotionError && error.status === 404 ? 404 : 502;
    return NextResponse.json({ error: "이미지를 불러오지 못했습니다." }, { status });
  }
  const src = block.type === "image" ? (block.image?.file?.url ?? block.image?.external?.url) : undefined;
  let url: URL;
  try {
    url = new URL(src ?? "");
  } catch {
    return NextResponse.json({ error: "이미지가 아닙니다." }, { status: 404 });
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return NextResponse.json({ error: "이미지가 아닙니다." }, { status: 404 });
  }

  let upstream: Response;
  try {
    upstream = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "follow" });
  } catch {
    return NextResponse.json({ error: "이미지를 불러오지 못했습니다." }, { status: 502 });
  }
  const type = upstream.headers.get("content-type") ?? "";
  const length = Number(upstream.headers.get("content-length") ?? 0);
  if (!upstream.ok || !upstream.body || !type.startsWith("image/") || length > MAX_BYTES) {
    await upstream.body?.cancel().catch(() => undefined);
    return NextResponse.json({ error: "이미지를 불러오지 못했습니다." }, { status: 502 });
  }
  return new Response(upstream.body, {
    headers: {
      "Content-Type": type,
      ...(length ? { "Content-Length": String(length) } : {}),
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
      // SVG 안의 스크립트가 실행되지 않게 한다
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
}
