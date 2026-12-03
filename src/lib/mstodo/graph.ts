import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { connection, oauthToken } from "@/db/schema";
import { baseUrl } from "../auth/config";
import { isSet, requireEnv } from "../env";
import { decryptToken, encryptToken, keyringFromEnv } from "../security/token-cipher";
import type { MsTask } from "./mapping";

// Microsoft To Do(개인 Microsoft 계정) 연결: OAuth 로그인, 토큰 암호화 저장·갱신, Graph 호출.
// 필요 환경 변수: MS_CLIENT_ID, MS_CLIENT_SECRET. 선택: MS_TODO_LIST_NAME(비우면 기본 목록 '작업')

const AUTHORITY = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
const GRAPH = "https://graph.microsoft.com/v1.0";
export const MS_SCOPES = "offline_access Tasks.ReadWrite";
export const MS_CALLBACK_PATH = "/api/auth/microsoft/callback";
export const MS_STATE_COOKIE = "pd_ms_oauth_state";
const TIMEOUT_MS = 20_000;

export class MsTodoError extends Error {
  constructor(
    readonly code: "not_configured" | "not_connected" | "reauth_required" | "graph_error",
    message: string,
  ) {
    super(message);
  }
}

export function msConfigured(): boolean {
  return isSet("MS_CLIENT_ID") && isSet("MS_CLIENT_SECRET");
}

function redirectUri(origin: string) {
  return `${baseUrl(origin)}${MS_CALLBACK_PATH}`;
}

export function msAuthorizeUrl(origin: string, state: string): string {
  const url = new URL(`${AUTHORITY}/authorize`);
  url.searchParams.set("client_id", requireEnv("MS_CLIENT_ID"));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", redirectUri(origin));
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("scope", MS_SCOPES);
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "select_account");
  return url.href;
}

type TokenResponse = { access_token: string; refresh_token?: string; expires_in: number; scope?: string };

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(`${AUTHORITY}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: requireEnv("MS_CLIENT_ID"),
      client_secret: requireEnv("MS_CLIENT_SECRET"),
      scope: MS_SCOPES,
      ...params,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = (await res.json().catch(() => ({}))) as TokenResponse & { error?: string; error_description?: string };
  if (!res.ok || !data.access_token) {
    const reauth = data.error === "invalid_grant" || data.error === "interaction_required";
    throw new MsTodoError(reauth ? "reauth_required" : "graph_error", `Microsoft 토큰 요청 실패: ${data.error ?? res.status}`);
  }
  return data;
}

async function saveTokens(userId: string, tokens: TokenResponse, account?: string) {
  const db = getDb();
  const ring = keyringFromEnv();
  const [conn] = await db
    .insert(connection)
    .values({ userId, provider: "mstodo", externalAccount: account ?? null, scopes: MS_SCOPES.split(" "), status: "active" })
    .onConflictDoUpdate({
      target: [connection.userId, connection.provider],
      set: { status: "active", lastError: null, updatedAt: new Date(), ...(account ? { externalAccount: account } : {}) },
    })
    .returning({ id: connection.id });
  const access = encryptToken(tokens.access_token, conn.id, ring);
  const refresh = tokens.refresh_token ? encryptToken(tokens.refresh_token, conn.id, ring) : undefined;
  const accessExpiresAt = new Date(Date.now() + (tokens.expires_in - 120) * 1000);
  await db
    .insert(oauthToken)
    .values({ connectionId: conn.id, accessTokenEnc: access, refreshTokenEnc: refresh ?? null, encKeyVersion: ring.currentVersion, accessExpiresAt })
    .onConflictDoUpdate({
      target: oauthToken.connectionId,
      set: { accessTokenEnc: access, ...(refresh ? { refreshTokenEnc: refresh } : {}), encKeyVersion: ring.currentVersion, accessExpiresAt, updatedAt: new Date() },
    });
}

/** 로그인 콜백: 코드로 토큰을 받아 저장한다 */
export async function connectWithCode(userId: string, origin: string, code: string) {
  const tokens = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri(origin) });
  let account: string | undefined;
  try {
    const me = await fetch(`${GRAPH}/me?$select=userPrincipalName,mail,displayName`, {
      headers: { authorization: `Bearer ${tokens.access_token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (me.ok) {
      const d = (await me.json()) as { userPrincipalName?: string; mail?: string; displayName?: string };
      account = d.mail || d.userPrincipalName || d.displayName;
    }
  } catch {
    /* 계정 이름은 없어도 된다 */
  }
  await saveTokens(userId, tokens, account);
}

export async function msConnection(userId: string) {
  const [row] = await getDb()
    .select({ id: connection.id, status: connection.status, account: connection.externalAccount, lastError: connection.lastError })
    .from(connection)
    .where(and(eq(connection.userId, userId), eq(connection.provider, "mstodo")));
  return row ?? null;
}

export async function markConnection(userId: string, status: "active" | "reauth_required" | "error", lastError: string | null) {
  await getDb()
    .update(connection)
    .set({ status, lastError, updatedAt: new Date() })
    .where(and(eq(connection.userId, userId), eq(connection.provider, "mstodo")));
}

async function accessToken(userId: string): Promise<string> {
  if (!msConfigured()) throw new MsTodoError("not_configured", "MS_CLIENT_ID / MS_CLIENT_SECRET 환경 변수가 필요합니다.");
  const conn = await msConnection(userId);
  if (!conn) throw new MsTodoError("not_connected", "Microsoft To Do가 연결되지 않았습니다.");
  if (conn.status === "reauth_required") throw new MsTodoError("reauth_required", "Microsoft 계정을 다시 연결해 주세요.");
  const [tok] = await getDb().select().from(oauthToken).where(eq(oauthToken.connectionId, conn.id));
  if (!tok) throw new MsTodoError("not_connected", "Microsoft To Do 토큰이 없습니다. 다시 연결해 주세요.");
  const ring = keyringFromEnv();
  if (tok.accessExpiresAt && tok.accessExpiresAt.getTime() > Date.now()) return decryptToken(tok.accessTokenEnc, conn.id, ring);
  if (!tok.refreshTokenEnc) throw new MsTodoError("reauth_required", "Microsoft 계정을 다시 연결해 주세요.");
  try {
    const refreshed = await tokenRequest({ grant_type: "refresh_token", refresh_token: decryptToken(tok.refreshTokenEnc, conn.id, ring) });
    await saveTokens(userId, refreshed);
    return refreshed.access_token;
  } catch (error) {
    if (error instanceof MsTodoError && error.code === "reauth_required") {
      await markConnection(userId, "reauth_required", "토큰이 만료되었습니다. 다시 연결해 주세요.");
    }
    throw error;
  }
}

export type Graph = {
  get<T>(path: string): Promise<T>;
  send<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T | null>;
  calls: number;
};

export async function graphFor(userId: string): Promise<Graph> {
  const token = await accessToken(userId);
  const g: Graph = {
    calls: 0,
    async get<T>(path: string) {
      return (await g.send<T>("GET", path)) as T;
    },
    async send<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown) {
      g.calls++;
      const url = path.startsWith("https://") ? path : `${GRAPH}${path}`;
      if (!url.startsWith(GRAPH)) throw new MsTodoError("graph_error", "잘못된 Graph 주소입니다.");
      const res = await fetch(url, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 204) return null;
      if (method === "DELETE" && res.status === 404) return null;
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const code = (data as { error?: { code?: string } } | null)?.error?.code ?? res.status;
        if (res.status === 401) throw new MsTodoError("reauth_required", "Microsoft 계정을 다시 연결해 주세요.");
        throw Object.assign(new MsTodoError("graph_error", `To Do 요청 실패 (${method} ${res.status} ${code})`), { status: res.status });
      }
      return data as T;
    },
  };
  return g;
}

export type MsList = { id: string; displayName: string; wellknownListName?: string };

/** 동기화할 목록: MS_TODO_LIST_NAME이 있으면 그 이름(없으면 만든다), 아니면 기본 목록 */
export async function targetList(g: Graph): Promise<MsList> {
  const { value } = await g.get<{ value: MsList[] }>("/me/todo/lists");
  const name = process.env.MS_TODO_LIST_NAME?.trim();
  if (name) {
    const found = value.find((l) => l.displayName === name);
    if (found) return found;
    return (await g.send<MsList>("POST", "/me/todo/lists", { displayName: name }))!;
  }
  const def = value.find((l) => l.wellknownListName === "defaultList") ?? value[0];
  if (!def) throw new MsTodoError("graph_error", "To Do 목록을 찾지 못했습니다.");
  return def;
}

export async function allTasks(g: Graph, listId: string): Promise<MsTask[]> {
  const tasks: MsTask[] = [];
  let next: string | undefined = `/me/todo/lists/${encodeURIComponent(listId)}/tasks?$top=100`;
  for (let page = 0; next && page < 50; page++) {
    const data: { value: MsTask[]; "@odata.nextLink"?: string } = await g.get(next);
    tasks.push(...data.value);
    next = data["@odata.nextLink"];
  }
  if (next) throw new MsTodoError("graph_error", "To Do 작업이 너무 많아 다 읽지 못했습니다.");
  return tasks;
}
