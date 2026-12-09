CREATE TABLE "jarvis_input_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"capabilities" jsonb NOT NULL,
	"window" jsonb NOT NULL,
	"minutes" integer NOT NULL,
	"state" text DEFAULT 'approved' NOT NULL,
	"started_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"actions" integer DEFAULT 0 NOT NULL,
	"failed_actions" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jarvis_input_sessions_step_id_unique" UNIQUE("step_id")
);
--> statement-breakpoint
ALTER TABLE "jarvis_input_sessions" ADD CONSTRAINT "jarvis_input_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_input_sessions" ADD CONSTRAINT "jarvis_input_sessions_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_input_sessions" ADD CONSTRAINT "jarvis_input_sessions_job_id_jarvis_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jarvis_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_input_sessions" ADD CONSTRAINT "jarvis_input_sessions_step_id_jarvis_job_steps_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."jarvis_job_steps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jarvis_input_sessions_open_idx" ON "jarvis_input_sessions" USING btree ("user_id","state");