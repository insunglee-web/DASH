// CalDAV 계정 경로(principal, calendar-home-set) 찾기.
// tsdav 기본 방식이 네이버 응답을 읽지 못할 때 쓰는 대체 경로. 여러 후보 주소에 직접 PROPFIND를 보내고,
// 끝내 못 찾으면 각 주소의 응답 상태를 모아 오류 메시지에 담는다(비밀번호 등은 담지 않는다).

export type Propfind = (url: string, body: string, depth: "0" | "1") => Promise<{ status: number; text: string; location?: string | null }>;

const PRINCIPAL_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:current-user-principal/><d:principal-URL/><c:calendar-home-set/><d:resourcetype/></d:prop>
</d:propfind>`;

/** 이름공간 접두어와 상관없이 요소 안의 첫 href를 꺼낸다 */
export function hrefInside(xml: string, element: string): string | undefined {
  const re = new RegExp(`<(?:[\\w-]+:)?${element}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${element}>`, "i");
  const block = re.exec(xml)?.[1];
  if (!block) return undefined;
  const href = /<(?:[\w-]+:)?href\b[^>]*>\s*([^<\s][^<]*?)\s*<\/(?:[\w-]+:)?href>/i.exec(block)?.[1];
  return href ? decodeEntities(href) : undefined;
}

function decodeEntities(s: string) {
  return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

export type Discovered = { rootUrl: string; principalUrl: string; homeUrl: string };

export async function discoverCaldav(serverUrl: string, username: string, propfind: Propfind): Promise<Discovered> {
  const base = new URL("/", serverUrl).href;
  const user = encodeURIComponent(username);
  const candidates = [
    serverUrl,
    new URL("/.well-known/caldav", base).href,
    base,
    new URL("/principals/", base).href,
    new URL(`/principals/users/${user}/`, base).href,
    new URL(`/principals/${user}/`, base).href,
    new URL(`/calendars/${user}/`, base).href,
    new URL(`/calendars/users/${user}/`, base).href,
    new URL(`/caldav/${user}/`, base).href,
  ].filter((u, i, all) => all.indexOf(u) === i);

  const notes: string[] = [];
  for (const url of candidates) {
    const path = new URL(url).pathname;
    let res;
    try {
      res = await propfind(url, PRINCIPAL_BODY, "0");
    } catch (error) {
      notes.push(`${path}:오류(${(error as Error).message})`);
      continue;
    }
    if (res.status === 401) throw Object.assign(new Error("unauthorized"), { status: 401 });
    if (res.status < 200 || res.status >= 300) {
      notes.push(`${path}:${res.status}${res.location ? `→${new URL(res.location, url).pathname}` : ""}`);
      continue;
    }
    const principalHref = hrefInside(res.text, "current-user-principal") ?? hrefInside(res.text, "principal-URL");
    const homeHref = hrefInside(res.text, "calendar-home-set");
    notes.push(`${path}:${res.status}${principalHref ? " principal" : ""}${homeHref ? " home" : ""}`);
    if (homeHref) {
      return { rootUrl: url, principalUrl: principalHref ? new URL(principalHref, url).href : url, homeUrl: new URL(homeHref, url).href };
    }
    if (principalHref) {
      const principalUrl = new URL(principalHref, url).href;
      try {
        const p = await propfind(principalUrl, PRINCIPAL_BODY, "0");
        const home = p.status >= 200 && p.status < 300 ? hrefInside(p.text, "calendar-home-set") : undefined;
        notes.push(`${new URL(principalUrl).pathname}:${p.status}${home ? " home" : ""}`);
        if (home) return { rootUrl: url, principalUrl, homeUrl: new URL(home, principalUrl).href };
      } catch (error) {
        notes.push(`${new URL(principalUrl).pathname}:오류(${(error as Error).message})`);
      }
    }
    // 이 주소 자체가 캘린더 모음일 수 있다
    if (/<(?:[\w-]+:)?collection\b/i.test(res.text) && path !== "/" && !path.startsWith("/.well-known")) {
      try {
        const list = await propfind(url, PRINCIPAL_BODY, "1");
        if (list.status >= 200 && list.status < 300 && /<(?:[\w-]+:)?calendar\b\s*\/?>/i.test(list.text)) {
          notes.push(`${path}:캘린더 목록`);
          return { rootUrl: url, principalUrl: url, homeUrl: url };
        }
      } catch {
        /* 다음 후보 */
      }
    }
  }
  throw new Error(`계정 경로를 찾지 못했습니다 [${notes.join(", ")}]`);
}
