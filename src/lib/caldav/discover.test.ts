import { describe, expect, it } from "vitest";
import { discoverCaldav, hrefInside, type Propfind } from "./discover";

const ms = (inner: string) =>
  `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:response><D:href>/x/</D:href><D:propstat><D:prop>${inner}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`;

describe("discoverCaldav", () => {
  it("접두어가 달라도 href를 꺼낸다", () => {
    expect(hrefInside(ms("<D:current-user-principal><D:href> /principals/users/me/ </D:href></D:current-user-principal>"), "current-user-principal")).toBe(
      "/principals/users/me/",
    );
    expect(hrefInside(ms("<D:current-user-principal><D:unauthenticated/></D:current-user-principal>"), "current-user-principal")).toBeUndefined();
  });

  it("루트에 principal이 없으면 사용자 경로 후보에서 찾는다", async () => {
    const seen: string[] = [];
    const propfind: Propfind = async (url) => {
      const path = new URL(url).pathname;
      seen.push(path);
      if (path === "/principals/users/me/") return { status: 207, text: ms("<C:calendar-home-set><D:href>/calendars/me/</D:href></C:calendar-home-set>") };
      if (path === "/") return { status: 207, text: ms("<D:resourcetype><D:collection/></D:resourcetype>") };
      return { status: 404, text: "" };
    };
    const found = await discoverCaldav("https://caldav.example.com", "me", propfind);
    expect(found.homeUrl).toBe("https://caldav.example.com/calendars/me/");
    expect(seen).toContain("/principals/users/me/");
  });

  it("못 찾으면 경로별 상태를 오류에 담는다", async () => {
    await expect(discoverCaldav("https://caldav.example.com", "me", async () => ({ status: 404, text: "" }))).rejects.toThrow(/\/principals\/:404/);
  });

  it("401이면 바로 멈춘다", async () => {
    await expect(discoverCaldav("https://caldav.example.com", "me", async () => ({ status: 401, text: "" }))).rejects.toMatchObject({ status: 401 });
  });
});
