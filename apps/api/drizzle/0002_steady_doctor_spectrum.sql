CREATE TABLE "package_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"package_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"description" text NOT NULL,
	"location" text,
	"raw_payload" jsonb
);
--> statement-breakpoint
CREATE TABLE "packages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"tracking_number" text NOT NULL,
	"carrier_code" text NOT NULL,
	"carrier_name" text NOT NULL,
	"custom_label" text,
	"tracking_source" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"estimated_delivery_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"source_email_id" uuid,
	"tracking_url" text,
	"is_archived" boolean DEFAULT false NOT NULL,
	"last_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "package_events" ADD CONSTRAINT "package_events_package_id_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "packages" ADD CONSTRAINT "packages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "packages" ADD CONSTRAINT "packages_source_email_id_email_messages_id_fk" FOREIGN KEY ("source_email_id") REFERENCES "public"."email_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "package_events_pkg_occ_desc_uidx" ON "package_events" USING btree ("package_id","occurred_at","description");--> statement-breakpoint
CREATE INDEX "package_events_pkg_occ_idx" ON "package_events" USING btree ("package_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "packages_user_tracking_uidx" ON "packages" USING btree ("user_id","tracking_number");--> statement-breakpoint
CREATE INDEX "packages_user_status_idx" ON "packages" USING btree ("user_id","status");