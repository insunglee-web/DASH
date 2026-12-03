import { SyncButton } from "@/components/sync-button";
import { TodoForm } from "@/components/todo-form";
import { TodoItem } from "@/components/todo-item";
import { Card, EmptyState, PageHeader, StatusBadge } from "@/components/ui";
import { currentUser } from "@/lib/auth/current-user";
import { todayYmd } from "@/lib/date";
import { msConfigured, msConnection } from "@/lib/mstodo/graph";
import { scheduleMsTodoSync } from "@/lib/mstodo/sync";
import { analysisConfigured, pendingAnalysisCount } from "@/lib/todo/analyze";
import { BUCKET_LABEL, groupTodos } from "@/lib/todo/core";
import { doneTodos, openTodos } from "@/lib/todo/queries";
import { toView } from "@/lib/todo/view";

const BUCKET_TONE = { overdue: "text-urgent", today: "text-urgent", week: "text-important", later: "text-muted", undated: "text-muted" };

const MS_NOTICE: Record<string, { tone: "ok" | "warn"; text: string }> = {
  connected: { tone: "ok", text: "Microsoft To Do를 연결했습니다." },
  denied: { tone: "warn", text: "Microsoft 로그인을 취소했습니다." },
  state: { tone: "warn", text: "연결 요청이 만료되었습니다. 다시 눌러 주세요." },
  failed: { tone: "warn", text: "Microsoft 연결에 실패했습니다. 잠시 뒤 다시 시도해 주세요." },
  config: { tone: "warn", text: "Vercel 환경 변수 MS_CLIENT_ID / MS_CLIENT_SECRET이 필요합니다." },
};

export default async function TodosPage({ searchParams }: { searchParams: Promise<{ ms?: string }> }) {
  const { ms } = await searchParams;
  const header = <PageHeader title="할 일" subtitle="회의록에서 뽑은 할 일과 직접 추가한 할 일 · 기한 순" />;
  const user = await currentUser();
  if (!user.ok) {
    return (
      <>
        {header}
        <EmptyState title="DB에 연결하지 못했습니다" description="설정 화면에서 DB 연결 상태를 확인해 주세요." />
      </>
    );
  }

  const today = todayYmd();
  const msReady = msConfigured();
  const [open, done, pending, msConn] = await Promise.all([
    openTodos(user.userId),
    doneTodos(user.userId),
    pendingAnalysisCount(user.userId),
    msReady ? msConnection(user.userId).catch(() => null) : Promise.resolve(null),
  ]);
  // 화면을 열 때 To Do 변경을 뒤에서 가져온다(1분에 한 번까지). 반영된 내용은 새로고침하면 보인다.
  if (msConn?.status === "active") scheduleMsTodoSync(user.userId, { throttle: true });
  const notice = ms ? MS_NOTICE[ms] : undefined;
  const groups = groupTodos(open, today);
  const configured = analysisConfigured();

  return (
    <>
      {header}
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <div className="flex flex-col gap-4">
          <Card title="앞으로 할 일" badge={<StatusBadge tone={open.length > 0 ? "ok" : "off"}>{open.length}건</StatusBadge>}>
            {groups.length === 0 ? (
              <EmptyState title="남은 할 일이 없습니다" description="회의록을 분석하거나 오른쪽에서 직접 추가해 보세요." />
            ) : (
              <div className="flex flex-col gap-5">
                {groups.map(({ bucket, items }) => (
                  <section key={bucket}>
                    <h3 className={`mb-1 text-sm font-semibold ${BUCKET_TONE[bucket]}`}>
                      {BUCKET_LABEL[bucket]} · {items.length}
                    </h3>
                    <ul className="divide-y divide-border">
                      {items.map((t) => (
                        <TodoItem key={t.id} todo={toView(t, today)} />
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </Card>
          {done.length > 0 ? (
            <Card title="끝낸 일" badge={<StatusBadge tone="off">최근 {done.length}건</StatusBadge>}>
              <details>
                <summary className="cursor-pointer text-sm text-muted">펼치기</summary>
                <ul className="mt-2 divide-y divide-border">
                  {done.map((t) => (
                    <TodoItem key={t.id} todo={toView(t, today)} />
                  ))}
                </ul>
              </details>
            </Card>
          ) : null}
        </div>
        <div className="flex flex-col gap-4">
          <Card title="새 할 일">
            <TodoForm />
          </Card>
          <Card
            title="Microsoft To Do"
            badge={
              !msReady ? (
                <StatusBadge tone="off">설정 필요</StatusBadge>
              ) : !msConn ? (
                <StatusBadge tone="off">연결 안 됨</StatusBadge>
              ) : msConn.status === "active" ? (
                <StatusBadge tone="ok">연결됨</StatusBadge>
              ) : (
                <StatusBadge tone="warn">{msConn.status === "reauth_required" ? "다시 연결 필요" : "오류"}</StatusBadge>
              )
            }
          >
            {notice ? (
              <p role="status" className={`mb-3 text-sm ${notice.tone === "ok" ? "text-muted" : "text-urgent"}`}>
                {notice.text}
              </p>
            ) : null}
            {!msReady ? (
              <p className="text-sm text-muted">
                Vercel 환경 변수에 <code className="rounded bg-surface-muted px-1">MS_CLIENT_ID</code>,{" "}
                <code className="rounded bg-surface-muted px-1">MS_CLIENT_SECRET</code>을 넣고 다시 배포하면 켜집니다.
              </p>
            ) : !msConn || msConn.status === "reauth_required" ? (
              <>
                <p className="mb-3 text-sm text-muted">
                  To Do와 할 일을 양쪽으로 맞춥니다. 어느 쪽에서 추가·완료·수정·삭제해도 다른 쪽에 반영됩니다.
                </p>
                <a
                  href="/api/auth/microsoft/start"
                  className="inline-flex min-h-11 items-center rounded-lg bg-accent px-4 text-sm font-medium text-white hover:opacity-90"
                >
                  {msConn ? "Microsoft 계정 다시 연결" : "Microsoft 계정 연결"}
                </a>
              </>
            ) : (
              <>
                <p className="mb-3 text-sm text-muted">
                  {msConn.account ? `${msConn.account} · ` : ""}이 화면을 열 때와 할 일을 고칠 때 자동으로 맞춥니다.
                  {msConn.lastError ? ` 최근 오류: ${msConn.lastError}` : ""}
                </p>
                <SyncButton endpoint="/api/sync/mstodo" label="To Do 지금 동기화" />
              </>
            )}
          </Card>
          <Card
            title="회의록 분석"
            badge={
              !configured ? (
                <StatusBadge tone="off">설정 필요</StatusBadge>
              ) : pending > 0 ? (
                <StatusBadge tone="warn">대기 {pending}건</StatusBadge>
              ) : (
                <StatusBadge tone="ok">최신</StatusBadge>
              )
            }
          >
            <p className="mb-3 text-sm text-muted">
              Notion 회의록에서 내가 해야 할 일을 Claude가 뽑아 여기에 넣습니다. 새로 쓰거나 고친 회의록만 읽고, 이미 있는 할
              일은 다시 넣지 않습니다. 설정 화면의 &lsquo;회의록 지금 동기화&rsquo; 뒤에도 자동으로 실행됩니다.
            </p>
            {configured ? (
              <SyncButton endpoint="/api/todos/analyze" label="회의록에서 할 일 뽑기" busyLabel="분석 중… (1~2분)" />
            ) : (
              <p className="text-sm text-muted">
                Vercel 환경 변수에 <code className="rounded bg-surface-muted px-1">ANTHROPIC_API_KEY</code>를 넣고 다시 배포하면
                켜집니다.
              </p>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
