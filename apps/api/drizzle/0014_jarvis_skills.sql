CREATE TABLE "jarvis_skill_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"skill_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"instructions" text NOT NULL,
	"tools" jsonb NOT NULL,
	"inputs" jsonb NOT NULL,
	"uses" jsonb NOT NULL,
	"tests" jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"test_job_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"test_report" jsonb,
	"created_from" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "jarvis_skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"active_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jarvis_jobs" ADD COLUMN "skill_version_id" uuid;--> statement-breakpoint
ALTER TABLE "jarvis_jobs" ADD COLUMN "skill_inputs" jsonb;--> statement-breakpoint
ALTER TABLE "jarvis_jobs" ADD COLUMN "dry_run" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "jarvis_skill_versions" ADD CONSTRAINT "jarvis_skill_versions_skill_id_jarvis_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."jarvis_skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_skill_versions" ADD CONSTRAINT "jarvis_skill_versions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jarvis_skills" ADD CONSTRAINT "jarvis_skills_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "jarvis_skill_versions_unique" ON "jarvis_skill_versions" USING btree ("skill_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "jarvis_skills_user_name_unique" ON "jarvis_skills" USING btree ("user_id","name");