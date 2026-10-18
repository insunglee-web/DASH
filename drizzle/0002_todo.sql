-- 할 일 테이블. 운영 DB에는 20261016에 같은 모양으로 먼저 만들어져 있어(회의록 첫 분석 28건) 모든 문장을 다시 실행해도 되게 쓴다.
CREATE TABLE IF NOT EXISTS "app"."todo" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"detail" text,
	"status" text DEFAULT 'open' NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"due_date" char(8),
	"owner" text,
	"source" text NOT NULL,
	"notion_page_id" uuid,
	"source_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "app"."notion_page" ADD COLUMN IF NOT EXISTS "todo_analyzed_edited_time" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "app"."todo" ADD CONSTRAINT "todo_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."app_user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "app"."todo" ADD CONSTRAINT "todo_notion_page_id_notion_page_id_fk" FOREIGN KEY ("notion_page_id") REFERENCES "app"."notion_page"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "todo_user_source_key_uq" ON "app"."todo" USING btree ("user_id","source_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "todo_user_status_due_idx" ON "app"."todo" USING btree ("user_id","status","due_date");--> statement-breakpoint
-- Data API(anon/authenticated) 차단 유지 (0001과 같은 원칙)
ALTER TABLE "app"."todo" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- 지금까지의 회의록은 20261016 첫 분석에서 이미 다뤘으므로 분석 완료로 표시한다. 이후 새로 쓰거나 고친 회의록만 분석한다.
UPDATE "app"."notion_page" SET "todo_analyzed_edited_time" = "content_synced_edited_time"
WHERE "todo_analyzed_edited_time" IS NULL AND "content_synced_edited_time" IS NOT NULL;
