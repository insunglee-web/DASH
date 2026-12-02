import Link from "next/link";
import type { ReactNode } from "react";
import { DateNav, resolveYmd } from "@/components/date-nav";
import { EventForm } from "@/components/event-form";
import { EventItem } from "@/components/event-item";
import { MonthAgenda, MonthCalendar } from "@/components/month-calendar";
import { SyncButton } from "@/components/sync-button";
import { Card, EmptyState, PageHeader, StatusBadge } from "@/components/ui";
import { currentUser } from "@/lib/auth/current-user";
import { addMonths, formatYmKo, monthGrid, resolveYm, ymOf, type Ym } from "@/lib/calendar/month";
import { eventsBetween, eventsForWeek, filterDay, lastCalendarSync, writableCalendars } from "@/lib/calendar/queries";
import { calendarProvider } from "@/lib/calendar/provider";
import { WINDOW_FUTURE_DAYS, WINDOW_PAST_DAYS } from "@/lib/calendar/sync";
import { formatTimeKo, formatYmdWithWeekday, toYmd, todayYmd, type Ymd } from "@/lib/date";
import { todosDueBetween, type Todo } from "@/lib/todo/queries";

// 예전 Google 브리지(Apps Script)는 TEST_MODE 기본값이 true라 제목 안내를 보여준다. 네이버 캘린더는 테스트 모드가 없다.
const testModeHint = () => calendarProvider() === "google";
const sourceName = () => (calendarProvider() === "naver" ? "네이버 캘린더" : "Google Calendar");

const btn =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border bg-surface px-3 text-sm font-medium hover:bg-surface-muted";

function ViewTabs({ view, ymd }: { view: "month" | "week"; ymd: Ymd }) {
  const tab = (active: boolean) =>
    `inline-flex min-h-11 items-center px-4 text-sm font-medium ${active ? "bg-accent text-white" : "bg-surface text-muted hover:bg-surface-muted"}`;
  return (
    <div className="inline-flex overflow-hidden rounded-lg border border-border" role="tablist" aria-label="보기">
      <Link href={`/calendar?m=${ymOf(ymd)}`} className={tab(view === "month")} role="tab" aria-selected={view === "month"}>
        월간
      </Link>
      <Link href={`/calendar?view=week&d=${ymd}`} className={tab(view === "week")} role="tab" aria-selected={view === "week"}>
        주간
      </Link>
    </div>
  );
}

function MonthNav({ ym, today }: { ym: Ym; today: Ymd }) {
  return (
    <div className="flex items-center gap-2">
      <Link href={`/calendar?m=${addMonths(ym, -1)}`} className={btn} aria-label="이전 달">
        ‹
      </Link>
      <span className="tabular min-w-28 text-center text-[17px] font-semibold">{formatYmKo(ym)}</span>
      <Link href={`/calendar?m=${addMonths(ym, 1)}`} className={btn} aria-label="다음 달">
        ›
      </Link>
      {ym !== ymOf(today) ? (
        <Link href="/calendar" className={btn}>
          이번 달
        </Link>
      ) : null}
    </div>
  );
}

function DbError({ header }: { header: ReactNode }) {
  return (
    <>
      {header}
      <EmptyState title="DB에 연결하지 못했습니다" description="설정 화면에서 DB 연결 상태를 확인해 주세요." />
    </>
  );
}

export default async function CalendarPage({ searchParams }: PageProps<"/calendar">) {
  const params = await searchParams;
  // ?d=만 있는 예전 링크(오늘 화면 등)는 주간으로 연다
  const view = params.view === "week" || (params.d && params.view !== "month") ? "week" : "month";
  return view === "week" ? <WeekView ymd={resolveYmd(params.d)} /> : <MonthView ym={resolveYm(params.m)} />;
}

async function MonthView({ ym }: { ym: Ym }) {
  const today = todayYmd();
  const header = (
    <PageHeader
      title="일정"
      subtitle={`${sourceName()} 일정과 할 일 기한 · 날짜를 누르면 주간 보기`}
      actions={
        <>
          <ViewTabs view="month" ymd={ym === ymOf(today) ? today : `${ym}01`} />
          <MonthNav ym={ym} today={today} />
        </>
      }
    />
  );

  const user = await currentUser();
  if (!user.ok) return <DbError header={header} />;

  const weeks = monthGrid(ym);
  const from = weeks[0][0];
  const to = weeks[weeks.length - 1][6];
  const [rows, todos, lastSync] = await Promise.all([
    eventsBetween(user.userId, from, to),
    todosDueBetween(user.userId, from, to),
    lastCalendarSync(user.userId),
  ]);

  const days = weeks.flat();
  const eventsByDay = new Map(days.map((d) => [d, filterDay(rows, d)]));
  const todosByDay = new Map<Ymd, Todo[]>();
  for (const t of todos) todosByDay.set(t.dueDate!, [...(todosByDay.get(t.dueDate!) ?? []), t]);

  const eventCount = rows.length;
  const openTodoCount = todos.filter((t) => t.status === "open" && t.dueDate!.startsWith(ym)).length;

  return (
    <>
      {header}
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-muted">
        <StatusBadge tone={eventCount > 0 ? "ok" : "off"}>일정 {eventCount}건</StatusBadge>
        <StatusBadge tone={openTodoCount > 0 ? "warn" : "off"}>이 달 기한 할 일 {openTodoCount}건</StatusBadge>
        <span className="text-xs">
          캘린더는 오늘 기준 -{WINDOW_PAST_DAYS}일~+{WINDOW_FUTURE_DAYS}일만 가져옵니다
          {lastSync?.lastSuccessAt ? ` · 마지막 동기화 ${toYmd(lastSync.lastSuccessAt)} ${formatTimeKo(lastSync.lastSuccessAt)}` : ""}
        </span>
      </div>
      <MonthCalendar ym={ym} weeks={weeks} today={today} eventsByDay={eventsByDay} todosByDay={todosByDay} />
      <div className="mt-4 md:hidden">
        <Card title={`${formatYmKo(ym)} 목록`}>
          <MonthAgenda ym={ym} weeks={weeks} today={today} eventsByDay={eventsByDay} todosByDay={todosByDay} />
        </Card>
      </div>
      <div className="mt-4 max-w-md">
        <Card title="동기화">
          <SyncButton endpoint="/api/sync/calendar" label="캘린더 지금 동기화" />
        </Card>
      </div>
    </>
  );
}

async function WeekView({ ymd }: { ymd: Ymd }) {
  const header = (
    <PageHeader
      title="일정"
      subtitle={`${sourceName()} · 선택한 날부터 7일`}
      actions={
        <>
          <ViewTabs view="week" ymd={ymd} />
          <DateNav basePath="/calendar" ymd={ymd} />
        </>
      }
    />
  );

  const user = await currentUser();
  if (!user.ok) return <DbError header={header} />;

  const [week, writable, lastSync] = await Promise.all([
    eventsForWeek(user.userId, ymd),
    writableCalendars(user.userId),
    lastCalendarSync(user.userId),
  ]);
  const today = todayYmd();
  const total = week.reduce((n, d) => n + d.events.length, 0);

  return (
    <>
      {header}
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Card title="일정" badge={<StatusBadge tone={total > 0 ? "ok" : "off"}>{total}건</StatusBadge>}>
          {lastSync === null ? (
            <EmptyState title="아직 캘린더를 가져오지 않았습니다" description="오른쪽의 '캘린더 지금 동기화'를 눌러 주세요." />
          ) : (
            <div className="flex flex-col gap-4">
              {week.map(({ ymd: day, events }) => (
                <section key={day}>
                  <h3 className={`tabular mb-1 text-sm font-semibold ${day === today ? "text-accent" : "text-muted"}`}>
                    {formatYmdWithWeekday(day)}
                    {day === today ? " · 오늘" : ""}
                  </h3>
                  {events.length === 0 ? (
                    <p className="py-1 text-sm text-muted">일정 없음</p>
                  ) : (
                    <ul className="divide-y divide-border">
                      {events.map((event) => (
                        <EventItem key={`${day}-${event.id}`} event={event} editable testMode={testModeHint()} />
                      ))}
                    </ul>
                  )}
                </section>
              ))}
            </div>
          )}
        </Card>
        <div className="flex flex-col gap-4">
          <Card title="새 일정">
            {writable.length === 0 ? (
              <p className="text-sm text-muted">
                쓰기가 허용된 캘린더가 없습니다. 동기화를 먼저 실행해 주세요.
              </p>
            ) : (
              <EventForm
                calendars={writable}
                testMode={testModeHint()}
                initial={{
                  // 영업일정 캘린더가 있으면 기본으로 고른다
                  calendarId: (writable.find((c) => c.name.includes("영업")) ?? writable[0]).googleId,
                  title: testModeHint() ? "[테스트] " : "",
                  allDay: false,
                  date: ymd,
                  startTime: "10:00",
                  endTime: "11:00",
                }}
              />
            )}
          </Card>
          <Card title="동기화">
            <p className="mb-3 text-sm text-muted">
              마지막 동기화: {lastSync?.lastSuccessAt ? `${toYmd(lastSync.lastSuccessAt)} ${formatTimeKo(lastSync.lastSuccessAt)}` : "없음"}
              {lastSync && lastSync.failures > 0 ? ` · 연속 실패 ${lastSync.failures}회` : ""}
            </p>
            <SyncButton endpoint="/api/sync/calendar" label="캘린더 지금 동기화" />
          </Card>
        </div>
      </div>
    </>
  );
}
