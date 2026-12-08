CREATE TABLE "jarvis_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"job_id" uuid,
	"step_id" uuid,
	"tool_id" text,
	"event" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jarvis_job_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"tool_id" text NOT NULL,
	"tool_call_id" text NOT NULL,
	"input" jsonb NOT NULL,
	"input_digest" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"side_effect" boolean NOT NULL,
	"approval_expires_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"result" jsonb,
	"error" text,
	"verified" boolean,
	"verification" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jarvis_job_steps_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "jarvis_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"conversation_id" uuid,
	"objective" text NOT NULL,
	"state" text DEFAULT 'QUEUED' NOT NULL,
	"transcript" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"outcome" text,
	"model" text,
	"cancel_requested" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "jarvis_permissions" (
	"user_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"level" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jarvis_permissions_user_id_scope_pk" PRIMARY KEY("user_id","scope")
);
--> statement-breakpoint
ALTER TABLE "jarvis_audit" ADD CONSTRAINT "jarvis_audit_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_audit" ADD CONSTRAINT "jarvis_audit_job_id_jarvis_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jarvis_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_audit" ADD CONSTRAINT "jarvis_audit_step_id_jarvis_job_steps_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."jarvis_job_steps"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_job_steps" ADD CONSTRAINT "jarvis_job_steps_job_id_jarvis_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jarvis_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_job_steps" ADD CONSTRAINT "jarvis_job_steps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_jobs" ADD CONSTRAINT "jarvis_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_jobs" ADD CONSTRAINT "jarvis_jobs_conversation_id_jarvis_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."jarvis_conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_permissions" ADD CONSTRAINT "jarvis_permissions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jarvis_audit_user_idx" ON "jarvis_audit" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "jarvis_job_steps_job_idx" ON "jarvis_job_steps" USING btree ("job_id","seq");--> statement-breakpoint
CREATE INDEX "jarvis_jobs_user_idx" ON "jarvis_jobs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "jarvis_jobs_state_idx" ON "jarvis_jobs" USING btree ("state");