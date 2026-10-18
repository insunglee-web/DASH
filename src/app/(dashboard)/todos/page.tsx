import { SyncButton } from "@/components/sync-button";
import { TodoForm } from "@/components/todo-form";
import { TodoItem } from "@/components/todo-item";
import { Card, EmptyState, PageHeader, StatusBadge } from "@/components/ui";
import { currentUser } from "@/lib/auth/current-user";
import { todayYmd } from "@/lib/date";
import { analysisConfigured, pendingAnalysisCount } from "@/lib/todo/analyze";
import { BUCKET_LABEL, groupTodos } from "@/lib/todo/core";
import { doneTodos, openTodos } from "@/lib/todo/queries";
import { toView } from "@/lib/todo/view";

const BUCKET_TONE = { overdue: "text-urgent", today: "text-urgent", week: "text-important", later: "text-muted", undated: "text-muted" };

export default async function TodosPage() {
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
  const [open, done, pending] = await Promise.all([
    openTodos(user.userId),
    doneTodos(user.userId),
    pendingAnalysisCount(user.userId),
  ]);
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
