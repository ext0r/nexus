ALTER TABLE "devices" ADD COLUMN "token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "previous_token_hash" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "previous_token_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "devices_previous_token_idx" ON "devices" USING btree ("previous_token_hash");