CREATE TABLE "xcc_availability_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"node_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"details" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "xcc_node_metrics_raw" (
	"recorded_at" timestamp with time zone NOT NULL,
	"node_id" uuid NOT NULL,
	"cpu_pct" real NOT NULL,
	"ram_used_mb" integer NOT NULL,
	"ram_total_mb" integer NOT NULL,
	"swap_used_mb" integer NOT NULL,
	"swap_total_mb" integer NOT NULL,
	"disk_used_gb" real NOT NULL,
	"disk_total_gb" real NOT NULL,
	"load_1m" real NOT NULL,
	"load_5m" real NOT NULL,
	"load_15m" real NOT NULL,
	"net_up_kbps" real NOT NULL,
	"net_down_kbps" real NOT NULL,
	"uptime_sec" bigint NOT NULL,
	CONSTRAINT "xcc_node_metrics_raw_node_id_recorded_at_pk" PRIMARY KEY("node_id","recorded_at")
);
--> statement-breakpoint
CREATE TABLE "xcc_nodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"name" text NOT NULL,
	"hostname" text NOT NULL,
	"location" text,
	"os_info" text NOT NULL,
	"instance_type" text DEFAULT 'amazon_k2_ubuntu' NOT NULL,
	"cpu_cores" integer NOT NULL,
	"ram_total_mb" integer NOT NULL,
	"disk_total_gb" real NOT NULL,
	"status" text DEFAULT 'offline' NOT NULL,
	"last_heartbeat_at" timestamp with time zone,
	"alert_thresholds" jsonb DEFAULT '{"cpuPctWarn":80,"cpuPctCrit":95,"ramPctWarn":80,"ramPctCrit":92,"diskPctWarn":80,"diskPctCrit":90}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "xcc_nodes_device_id_unique" UNIQUE("device_id")
);
--> statement-breakpoint
CREATE TABLE "xcc_service_statuses" (
	"node_id" uuid NOT NULL,
	"unit_name" text NOT NULL,
	"active_state" text NOT NULL,
	"sub_state" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "xcc_service_statuses_node_id_unit_name_pk" PRIMARY KEY("node_id","unit_name")
);
--> statement-breakpoint
ALTER TABLE "xcc_availability_events" ADD CONSTRAINT "xcc_availability_events_node_id_xcc_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."xcc_nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xcc_node_metrics_raw" ADD CONSTRAINT "xcc_node_metrics_raw_node_id_xcc_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."xcc_nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xcc_nodes" ADD CONSTRAINT "xcc_nodes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xcc_nodes" ADD CONSTRAINT "xcc_nodes_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xcc_service_statuses" ADD CONSTRAINT "xcc_service_statuses_node_id_xcc_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."xcc_nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "xcc_availability_events_node_idx" ON "xcc_availability_events" USING btree ("node_id","created_at");--> statement-breakpoint
CREATE INDEX "xcc_node_metrics_raw_recorded_idx" ON "xcc_node_metrics_raw" USING btree ("recorded_at");--> statement-breakpoint
CREATE INDEX "xcc_nodes_user_idx" ON "xcc_nodes" USING btree ("user_id");