CREATE TABLE "jarvis_quota_blocks" (
	"route" text PRIMARY KEY NOT NULL,
	"blocked_until" timestamp with time zone NOT NULL,
	"reason" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jarvis_quota_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"route" text NOT NULL,
	"day" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"tokens" integer NOT NULL,
	"priority" text NOT NULL,
	"outcome" text
);
--> statement-breakpoint
CREATE INDEX "jarvis_quota_events_route_at_idx" ON "jarvis_quota_events" USING btree ("route","at");--> statement-breakpoint
CREATE INDEX "jarvis_quota_events_route_day_idx" ON "jarvis_quota_events" USING btree ("route","day");