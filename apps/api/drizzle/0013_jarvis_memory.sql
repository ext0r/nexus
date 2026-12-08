CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "jarvis_memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"category" text NOT NULL,
	"content" text NOT NULL,
	"normalized" text NOT NULL,
	"status" text NOT NULL,
	"confidence" real NOT NULL,
	"entity" text,
	"source" jsonb NOT NULL,
	"embedding" vector(2048),
	"embedding_model" text,
	"superseded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_recalled_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "jarvis_memories" ADD CONSTRAINT "jarvis_memories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jarvis_memories_user_idx" ON "jarvis_memories" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "jarvis_memories_active_unique" ON "jarvis_memories" USING btree ("user_id","normalized") WHERE "jarvis_memories"."superseded_by" is null;--> statement-breakpoint
CREATE INDEX "jarvis_memories_fts_idx" ON "jarvis_memories" USING gin (to_tsvector('english', "content"));--> statement-breakpoint
CREATE INDEX "jarvis_messages_fts_idx" ON "jarvis_messages" USING gin (to_tsvector('english', "content"));