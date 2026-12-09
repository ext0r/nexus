CREATE TABLE "desktop_task_steps" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"detail" jsonb NOT NULL,
	"screenshot" "bytea",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "desktop_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"instruction" text NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"result" text,
	"question" text,
	"decision" text,
	"cancel_requested" boolean DEFAULT false NOT NULL,
	"steps" integer DEFAULT 0 NOT NULL,
	"cost_usd" numeric(10, 6) DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "desktop_task_steps" ADD CONSTRAINT "desktop_task_steps_task_id_desktop_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."desktop_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "desktop_tasks" ADD CONSTRAINT "desktop_tasks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "desktop_task_steps_task_idx" ON "desktop_task_steps" USING btree ("task_id","id");--> statement-breakpoint
CREATE INDEX "desktop_tasks_user_idx" ON "desktop_tasks" USING btree ("user_id","created_at");