import Link from "next/link";
import { WEEKDAYS_KO, formatTimeKo, toYmd, type Ymd } from "@/lib/date";
import type { CalendarEvent } from "@/lib/calendar/queries";
import type { Todo } from "@/lib/todo/queries";

// 월 달력. 칸마다 일정과 기한인 할 일을 보여주고, 칸을 누르면 그날부터 7일 보기로 간다.
// 좁은 화면(iPad mini 세로)에서는 제목 대신 점으로 표시한다.

const MAX_ITEMS = 3;

type Entry =
  | { kind: "event"; key: string; label: string; time: string | null; color: string }
  | { kind: "todo"; key: string; label: string; done: boolean; high: boolean };

function entriesFor(day: Ymd, events: CalendarEvent[], todos: Todo[]): Entry[] {
  return [
    ...events.map(
      (e): Entry => ({
        kind: "event",
        key: `e-${e.id}`,
        label: e.summary || "(제목 없음)",
        time: !e.isAllDay && e.startAt && toYmd(e.startAt) === day ? formatTimeKo(e.startAt) : null,
        color: e.calendarColor ?? "var(--accent)",
      }),
    ),
    ...todos.map(
      (t): Entry => ({ kind: "todo", key: `t-${t.id}`, label: t.title, done: t.status === "done", high: t.priority === "high" }),
    ),
  ];
}

export function MonthCalendar({
  ym,
  weeks,
  today,
  eventsByDay,
  todosByDay,
}: {
  ym: string;
  weeks: Ymd[][];
  today: Ymd;
  eventsByDay: Map<Ymd, CalendarEvent[]>;
  todosByDay: Map<Ymd, Todo[]>;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="grid grid-cols-7 border-b border-border bg-surface-muted text-center text-xs font-semibold">
        {WEEKDAYS_KO.map((w, i) => (
          <div key={w} className={`py-2 ${i === 0 ? "text-urgent" : i === 6 ? "text-accent" : "text-muted"}`}>
            {w}
          </div>
        ))}
      </div>
      {weeks.map((week) => (
        <div key={week[0]} className="grid grid-cols-7 border-b border-border last:border-b-0">
          {week.map((day, i) => {
            const inMonth = day.startsWith(ym);
            const entries = entriesFor(day, eventsByDay.get(day) ?? [], todosByDay.get(day) ?? []);
            const isToday = day === today;
            const dayNum = Number(day.slice(6));
            return (
              <Link
                key={day}
                href={`/calendar?view=week&d=${day}`}
                aria-label={`${day} ${entries.length > 0 ? `일정·할 일 ${entries.length}건` : "비어 있음"}`}
                className={`flex min-h-16 min-w-0 flex-col gap-0.5 border-r border-border p-1 last:border-r-0 hover:bg-surface-muted md:min-h-28 md:p-1.5 ${
                  inMonth ? "" : "bg-background/60 opacity-50"
                }`}
              >
                <span
                  className={`tabular inline-flex h-6 w-6 items-center justify-center self-start rounded-full text-xs font-semibold ${
                    isToday ? "bg-accent text-white" : i === 0 ? "text-urgent" : i === 6 ? "text-accent" : ""
                  }`}
                >
                  {dayNum}
                </span>

                {/* 넓은 화면: 제목 */}
                <ul className="hidden min-w-0 flex-col gap-0.5 md:flex">
                  {entries.slice(0, MAX_ITEMS).map((entry) =>
                    entry.kind === "event" ? (
                      <li key={entry.key} className="flex min-w-0 items-center gap-1 text-[11px] leading-4">
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: entry.color }} aria-hidden="true" />
                        {entry.time ? <span className="tabular shrink-0 text-muted">{entry.time}</span> : null}
                        <span className="truncate">{entry.label}</span>
                      </li>
                    ) : (
                      <li
                        key={entry.key}
                        className={`flex min-w-0 items-center gap-1 rounded bg-accent-soft px-1 text-[11px] leading-4 ${
                          entry.done ? "text-muted line-through" : entry.high ? "font-semibold text-urgent" : ""
                        }`}
                      >
                        <span aria-hidden="true">{entry.done ? "☑" : "☐"}</span>
                        <span className="truncate">{entry.label}</span>
                      </li>
                    ),
                  )}
                  {entries.length > MAX_ITEMS ? (
                    <li className="text-[11px] text-muted">+{entries.length - MAX_ITEMS}건</li>
                  ) : null}
                </ul>

                {/* 좁은 화면: 점 */}
                {entries.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-0.5 md:hidden" aria-hidden="true">
                    {entries.slice(0, 4).map((entry) => (
                      <span
                        key={entry.key}
                        className={`h-1.5 w-1.5 rounded-full ${entry.kind === "todo" ? (entry.done ? "bg-muted" : "bg-important") : ""}`}
                        style={entry.kind === "event" ? { backgroundColor: entry.color } : undefined}
                      />
                    ))}
                    {entries.length > 4 ? <span className="text-[10px] text-muted">+{entries.length - 4}</span> : null}
                  </div>
                ) : null}
              </Link>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** 좁은 화면용: 그 달에 일정·할 일이 있는 날만 목록으로 */
export function MonthAgenda({
  ym,
  weeks,
  today,
  eventsByDay,
  todosByDay,
}: {
  ym: string;
  weeks: Ymd[][];
  today: Ymd;
  eventsByDay: Map<Ymd, CalendarEvent[]>;
  todosByDay: Map<Ymd, Todo[]>;
}) {
  const days = weeks
    .flat()
    .filter((d) => d.startsWith(ym))
    .map((day) => ({ day, entries: entriesFor(day, eventsByDay.get(day) ?? [], todosByDay.get(day) ?? []) }))
    .filter((d) => d.entries.length > 0);
  if (days.length === 0) return <p className="py-2 text-sm text-muted">이 달에는 일정과 기한인 할 일이 없습니다.</p>;
  return (
    <ul className="divide-y divide-border">
      {days.map(({ day, entries }) => (
        <li key={day} className="py-2">
          <Link href={`/calendar?view=week&d=${day}`} className="block">
            <p className={`tabular text-sm font-semibold ${day === today ? "text-accent" : "text-muted"}`}>
              {day.slice(4, 6)}/{day.slice(6)}
              {day === today ? " · 오늘" : ""}
            </p>
            <ul className="mt-0.5 flex flex-col gap-0.5">
              {entries.map((entry) => (
                <li key={entry.key} className="flex min-w-0 items-center gap-2 text-sm">
                  {entry.kind === "event" ? (
                    <>
                      <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: entry.color }} aria-hidden="true" />
                      {entry.time ? <span className="tabular shrink-0 text-muted">{entry.time}</span> : null}
                      <span className="truncate">{entry.label}</span>
                    </>
                  ) : (
                    <span className={`truncate ${entry.done ? "text-muted line-through" : entry.high ? "font-semibold text-urgent" : ""}`}>
                      {entry.done ? "☑" : "☐"} {entry.label}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </Link>
        </li>
      ))}
    </ul>
  );
}
