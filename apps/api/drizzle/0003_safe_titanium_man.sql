CREATE TABLE "pc_hosts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"hostname" text NOT NULL,
	"os_version" text NOT NULL,
	"cpu_model" text NOT NULL,
	"gpu_model" text NOT NULL,
	"ram_total_mb" integer NOT NULL,
	"motherboard" text NOT NULL,
	"status" text DEFAULT 'offline' NOT NULL,
	"last_heartbeat_at" timestamp with time zone,
	"boot_time_at" timestamp with time zone,
	"static_inventory" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pc_hosts_device_id_unique" UNIQUE("device_id")
);
--> statement-breakpoint
CREATE TABLE "pc_live_snapshots" (
	"host_id" uuid PRIMARY KEY NOT NULL,
	"processes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"network_connections" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"disks_health" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pc_metrics_raw" (
	"recorded_at" timestamp with time zone NOT NULL,
	"host_id" uuid NOT NULL,
	"cpu_pct" real NOT NULL,
	"cpu_temp_c" real,
	"gpu_pct" real,
	"gpu_temp_c" real,
	"gpu_vram_used_mb" integer,
	"gpu_vram_total_mb" integer,
	"ram_used_mb" integer NOT NULL,
	"ram_total_mb" integer NOT NULL,
	"disk_used_pct" real NOT NULL,
	"disk_read_kbps" real NOT NULL,
	"disk_write_kbps" real NOT NULL,
	"net_up_kbps" real NOT NULL,
	"net_down_kbps" real NOT NULL,
	"uptime_sec" bigint NOT NULL,
	CONSTRAINT "pc_metrics_raw_host_id_recorded_at_pk" PRIMARY KEY("host_id","recorded_at")
);
--> statement-breakpoint
CREATE TABLE "pc_process_samples" (
	"recorded_at" timestamp with time zone NOT NULL,
	"host_id" uuid NOT NULL,
	"pid" integer NOT NULL,
	"process_name" text NOT NULL,
	"exe_path" text,
	"cpu_pct" real NOT NULL,
	"ram_mb" real NOT NULL,
	"gpu_pct" real,
	"disk_kbps" real,
	"net_kbps" real,
	"started_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "pc_hosts" ADD CONSTRAINT "pc_hosts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pc_hosts" ADD CONSTRAINT "pc_hosts_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pc_live_snapshots" ADD CONSTRAINT "pc_live_snapshots_host_id_pc_hosts_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."pc_hosts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pc_metrics_raw" ADD CONSTRAINT "pc_metrics_raw_host_id_pc_hosts_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."pc_hosts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pc_process_samples" ADD CONSTRAINT "pc_process_samples_host_id_pc_hosts_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."pc_hosts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pc_hosts_user_idx" ON "pc_hosts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "pc_metrics_raw_recorded_idx" ON "pc_metrics_raw" USING btree ("recorded_at");--> statement-breakpoint
CREATE INDEX "pc_process_samples_host_time_idx" ON "pc_process_samples" USING btree ("host_id","recorded_at");