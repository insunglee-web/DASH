-- Microsoft To Do 양방향 동기화용 열. 모두 비어 있어도 되는 열이라 기존 할 일에는 영향이 없다.
ALTER TABLE "app"."todo" ADD COLUMN IF NOT EXISTS "ms_task_id" text;--> statement-breakpoint
ALTER TABLE "app"."todo" ADD COLUMN IF NOT EXISTS "ms_remote_modified" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."todo" ADD COLUMN IF NOT EXISTS "ms_synced_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "todo_user_ms_task_uq" ON "app"."todo" USING btree ("user_id","ms_task_id");
