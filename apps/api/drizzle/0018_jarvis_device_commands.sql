CREATE TABLE "jarvis_device_commands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"input" jsonb NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"result" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jarvis_device_commands_step_id_unique" UNIQUE("step_id"),
	CONSTRAINT "jarvis_device_commands_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "jarvis_device_commands" ADD CONSTRAINT "jarvis_device_commands_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_device_commands" ADD CONSTRAINT "jarvis_device_commands_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_device_commands" ADD CONSTRAINT "jarvis_device_commands_job_id_jarvis_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jarvis_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_device_commands" ADD CONSTRAINT "jarvis_device_commands_step_id_jarvis_job_steps_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."jarvis_job_steps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jarvis_device_commands_device_idx" ON "jarvis_device_commands" USING btree ("device_id","state");--> statement-breakpoint
CREATE INDEX "jarvis_device_commands_state_idx" ON "jarvis_device_commands" USING btree ("state");