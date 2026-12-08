ALTER TABLE "devices" ADD COLUMN "public_key" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "companion_disabled" boolean DEFAULT false NOT NULL;