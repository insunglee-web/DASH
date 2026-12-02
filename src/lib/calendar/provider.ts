import "server-only";
import { callCaldav, caldavConfigured } from "../caldav/client";
import { callCalendarBridge, type BridgeAction } from "../gas/client";

// 일정 원본 선택: 네이버 캘린더(CalDAV) 환경 변수가 있으면 네이버, 없으면 예전 Apps Script(Google Calendar) 브리지
export function calendarProvider(): "naver" | "google" {
  return caldavConfigured() ? "naver" : "google";
}

export function callCalendar<T>(action: BridgeAction, params: object = {}, options: { deadline?: number } = {}): Promise<T> {
  return caldavConfigured() ? callCaldav<T>(action, params, options) : callCalendarBridge<T>(action, params, options);
}
