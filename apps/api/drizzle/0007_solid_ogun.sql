ALTER TABLE "pc_hosts" ADD COLUMN "alert_thresholds" jsonb;--> statement-breakpoint
ALTER TABLE "pc_hosts" ADD COLUMN "alert_level" text DEFAULT 'ok' NOT NULL;--> statement-breakpoint
ALTER TABLE "pc_hosts" ADD COLUMN "alert_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "pc_hosts" ADD COLUMN "alert_at" timestamp with time zone;