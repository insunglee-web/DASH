import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { and, desc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import { notionPage, notionPageContent, notionRoot, todo } from "@/db/schema";
import { formatYmdWithWeekday } from "../date";
import { describeError } from "../security/mask";
import { analysisKey, cleanExtracted, type ExtractedItem } from "./core";

// 회의록 → 할 일 분석 (Claude API)
// 본문이 바뀐 회의록만 읽고, 이미 뽑아 둔 할 일 목록을 함께 보내 새로 생긴 일만 받는다.
// 사용자가 끝내거나 고친 할 일은 건드리지 않는다(추가만 한다).

const MODEL = "claude-opus-5-5";
/** 한 번에 분석하는 회의록 수 상한(최근 날짜부터) */
const MAX_PAGES_PER_RUN = 12;
/** 회의록 하나를 더 분석하기 전에 남겨 둘 시간 */
const PAGE_RESERVE_MS = 45_000;

export type AnalyzeResult = {
  status: "success" | "partial" | "failed" | "not_configured";
  pagesAnalyzed: number;
  pagesPending: number;
  todosAdded: number;
  message?: string;
};

const ItemSchema = z.object({
  title: z.string().describe("할 일 한 줄. '~하기/~확인/~보고'처럼 동사로 끝낸다. 40자 안팎."),
  detail: z.string().nullable().describe("필요하면 조건·숫자·맥락 한두 문장. 없으면 null"),
  due_date: z.string().nullable().describe("기한 YYYYMMDD. 회의 날짜 기준으로 계산. 기한이 없으면 null"),
  priority: z.enum(["high", "normal", "low"]),
  owner: z.string().nullable().describe("다른 사람이 맡은 일이면 그 사람(예: '윤상 대리'). 내 일이면 null"),
});
const OutputSchema = z.object({ items: z.array(ItemSchema) });

const SYSTEM = `당신은 한 직장인의 업무 비서입니다. 사용자는 여가·숙박 플랫폼 '놀발' 사업실 직원이고, 아래 회의록은 사용자가 직접 쓴 업무일지·미팅 메모입니다.
회의록에서 사용자가 앞으로 해야 하거나 챙겨야 하는 일(액션 아이템)만 뽑아 주세요.

규칙:
- 사용자가 직접 할 일, 그리고 다른 사람이 맡았지만 사용자가 확인·후속 조치해야 하는 일만 뽑습니다. 후자는 owner에 그 사람을 적습니다.
- 이미 끝난 일('완료', '완', '드림', '전달함' 등), 단순 정보·실적 수치·발표 원고·감상은 뽑지 않습니다.
- 같은 주제의 하위 항목(예: 호텔 조건 1~4번)은 할 일 하나로 묶고 조건은 detail에 적습니다.
- 기한: '10/19 월요일 오전' → 그 날짜, '차주' → 회의 날짜 다음 주 월요일, '10월 내' → 그 달 말일, '12월 또는 1월'처럼 실행 시기만 있으면 null. 연도는 회의 날짜 기준입니다.
- priority: 상사 보고·외부 약속·기한 7일 이내는 high, 막연한 검토·아이디어는 low, 나머지는 normal.
- '이미 뽑은 할 일'과 같은 내용은 다시 넣지 않습니다. 새로 뽑을 일이 없으면 빈 배열을 돌려줍니다.
- 한국어로, 회의록의 고유명사를 그대로 씁니다.`;

let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic({ maxRetries: 2, timeout: 90_000 }));

export function analysisConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim());
}

async function extractItems(meeting: { date: string; title: string; text: string }, existing: string[]): Promise<ExtractedItem[]> {
  const user = [
    `회의 날짜: ${formatYmdWithWeekday(meeting.date)}`,
    `회의록 제목: ${meeting.title}`,
    `이미 뽑은 할 일:\n${existing.length > 0 ? existing.map((t) => `- ${t}`).join("\n") : "(없음)"}`,
    `<meeting_note>\n${meeting.text}\n</meeting_note>`,
  ].join("\n\n");

  const response = await getClient().beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM,
    output_config: { effort: "medium", format: betaZodOutputFormat(OutputSchema) },
    messages: [{ role: "user", content: user }],
  });
  if (response.stop_reason === "refusal") throw new Error("모델이 이 회의록 분석을 거절했습니다.");
  if (!response.parsed_output) throw new Error(`분석 결과를 읽지 못했습니다(${response.stop_reason}).`);
  return cleanExtracted(response.parsed_output.items, existing);
}

/** 분석이 필요한 회의록: 본문이 있고, 분석한 뒤로 본문이 바뀐 것 */
function needsAnalysis() {
  return and(
    eq(notionPage.archived, false),
    isNotNull(notionPage.meetingDate),
    isNotNull(notionPage.contentSyncedEditedTime),
    or(
      isNull(notionPage.todoAnalyzedEditedTime),
      ne(notionPage.todoAnalyzedEditedTime, notionPage.contentSyncedEditedTime),
    ),
  );
}

export async function pendingAnalysisCount(userId: string): Promise<number> {
  const [row] = await getDb()
    .select({ n: sql<number>`count(*)::int` })
    .from(notionPage)
    .innerJoin(notionRoot, eq(notionRoot.id, notionPage.rootId))
    .where(and(eq(notionRoot.userId, userId), needsAnalysis()));
  return row?.n ?? 0;
}

export async function analyzeNotes(userId: string, options: { budgetMs?: number } = {}): Promise<AnalyzeResult> {
  const result: AnalyzeResult = { status: "success", pagesAnalyzed: 0, pagesPending: 0, todosAdded: 0 };
  if (!analysisConfigured()) {
    return { ...result, status: "not_configured", message: "ANTHROPIC_API_KEY가 설정되지 않아 회의록을 분석하지 않았습니다." };
  }
  const deadline = Date.now() + (options.budgetMs ?? 240_000);
  const db = getDb();

  const pages = await db
    .select({
      id: notionPage.id,
      title: notionPage.title,
      meetingDate: notionPage.meetingDate,
      editedTime: notionPage.contentSyncedEditedTime,
      text: notionPageContent.plainText,
    })
    .from(notionPage)
    .innerJoin(notionRoot, eq(notionRoot.id, notionPage.rootId))
    .innerJoin(notionPageContent, eq(notionPageContent.pageId, notionPage.id))
    .where(and(eq(notionRoot.userId, userId), needsAnalysis()))
    .orderBy(desc(notionPage.meetingDate))
    .limit(MAX_PAGES_PER_RUN);

  for (const page of pages) {
    if (Date.now() > deadline - PAGE_RESERVE_MS) {
      result.status = "partial";
      break;
    }
    const markAnalyzed = () =>
      db.update(notionPage).set({ todoAnalyzedEditedTime: page.editedTime }).where(eq(notionPage.id, page.id));

    if (!page.text.trim()) {
      await markAnalyzed();
      result.pagesAnalyzed++;
      continue;
    }
    try {
      const existing = await db
        .select({ title: todo.title })
        .from(todo)
        .where(and(eq(todo.userId, userId), eq(todo.notionPageId, page.id)));
      const items = await extractItems(
        { date: page.meetingDate!, title: page.title, text: page.text },
        existing.map((t) => t.title),
      );
      if (items.length > 0) {
        const inserted = await db
          .insert(todo)
          .values(
            items.map((item) => ({
              userId,
              title: item.title,
              detail: item.detail,
              dueDate: item.due_date,
              priority: item.priority,
              owner: item.owner,
              source: "analysis" as const,
              notionPageId: page.id,
              sourceKey: analysisKey(page.meetingDate!, item.title),
            })),
          )
          .onConflictDoNothing({ target: [todo.userId, todo.sourceKey] })
          .returning({ id: todo.id });
        result.todosAdded += inserted.length;
      }
      await markAnalyzed();
      result.pagesAnalyzed++;
    } catch (error) {
      console.error("[todo] 회의록 분석 실패", page.meetingDate, describeError(error));
      result.status = result.pagesAnalyzed > 0 ? "partial" : "failed";
      result.message =
        error instanceof Anthropic.AuthenticationError
          ? "ANTHROPIC_API_KEY가 올바르지 않습니다."
          : error instanceof Anthropic.RateLimitError
            ? "Claude API 호출 한도에 걸렸습니다. 잠시 뒤 다시 시도해 주세요."
            : `${page.meetingDate} 회의록 분석 중 오류: ${describeError(error)}`;
      break;
    }
  }

  result.pagesPending = await pendingAnalysisCount(userId);
  if (result.status === "success" && result.pagesPending > 0) result.status = "partial";
  return result;
}
