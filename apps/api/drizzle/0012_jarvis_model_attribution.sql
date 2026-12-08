ALTER TABLE "jarvis_model_calls" ADD COLUMN "error_kind" text;--> statement-breakpoint
ALTER TABLE "jarvis_model_calls" ADD COLUMN "http_status" integer;--> statement-breakpoint
ALTER TABLE "jarvis_model_calls" ADD COLUMN "returned_model" text;--> statement-breakpoint
ALTER TABLE "jarvis_model_calls" ADD COLUMN "upstream" text;--> statement-breakpoint
ALTER TABLE "jarvis_model_calls" ADD COLUMN "image_input" boolean DEFAULT false NOT NULL;