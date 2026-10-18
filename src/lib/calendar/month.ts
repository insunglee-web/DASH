import { addDays, todayYmd, weekdayKo, WEEKDAYS_KO, type Ymd } from "../date";

// 월 달력 계산. 월은 "YYYYMM", 주는 일요일부터 시작한다.

export type Ym = string;

export function isValidYm(value: string): boolean {
  if (!/^\d{6}$/.test(value)) return false;
  const month = Number(value.slice(4));
  return month >= 1 && month <= 12;
}

export function ymOf(ymd: Ymd): Ym {
  return ymd.slice(0, 6);
}

export function addMonths(ym: Ym, months: number): Ym {
  const index = Number(ym.slice(0, 4)) * 12 + Number(ym.slice(4)) - 1 + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${year.toString().padStart(4, "0")}${month.toString().padStart(2, "0")}`;
}

export function daysInMonth(ym: Ym): number {
  return new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(4)), 0)).getUTCDate();
}

/** "2026년 10월" */
export function formatYmKo(ym: Ym): string {
  return `${Number(ym.slice(0, 4))}년 ${Number(ym.slice(4))}월`;
}

/** ?m=YYYYMM 값을 읽는다. 없거나 잘못되면 이번 달 */
export function resolveYm(value: string | string[] | undefined, today: Ymd = todayYmd()): Ym {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw && isValidYm(raw) ? raw : ymOf(today);
}

/** 달력 칸: 그 달 1일이 든 주의 일요일부터 말일이 든 주의 토요일까지, 7일씩 나눈 주 목록 */
export function monthGrid(ym: Ym): Ymd[][] {
  const first = `${ym}01`;
  const last = `${ym}${daysInMonth(ym).toString().padStart(2, "0")}`;
  const start = addDays(first, -WEEKDAYS_KO.indexOf(weekdayKo(first)));
  const end = addDays(last, 6 - WEEKDAYS_KO.indexOf(weekdayKo(last)));
  const weeks: Ymd[][] = [];
  for (let day = start; day <= end; day = addDays(day, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(day, i)));
  }
  return weeks;
}
