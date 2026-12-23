CREATE TABLE "slalom"."crossings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"point_id" uuid NOT NULL,
	"set_id" uuid,
	"seqs" bigint[] DEFAULT '{}'::bigint[] NOT NULL,
	"used_seq" bigint,
	"time" text NOT NULL,
	"at" bigint NOT NULL,
	"first_at" bigint NOT NULL,
	"kind" text NOT NULL,
	"typed" text,
	"keyed_by" text,
	"voided" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"unplaced" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slalom"."impulses" (
	"seq" bigint PRIMARY KEY NOT NULL,
	"uploader_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"device_time" text NOT NULL,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"received_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slalom"."markers" (
	"set_id" uuid NOT NULL,
	"point_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"next_run_id" uuid,
	"paused" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "markers_set_id_point_id_pk" PRIMARY KEY("set_id","point_id")
);
--> statement-breakpoint
CREATE TABLE "slalom"."run_times" (
	"run_id" uuid NOT NULL,
	"point_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"crossing_id" uuid,
	"time" text,
	"at" bigint,
	"kind" text,
	"how" text,
	"cleared" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"placer_version" integer,
	CONSTRAINT "run_times_run_id_point_id_pk" PRIMARY KEY("run_id","point_id")
);
--> statement-breakpoint
ALTER TABLE "slalom"."cell_history" ADD COLUMN "action" uuid;--> statement-breakpoint
ALTER TABLE "slalom"."cell_history" ADD COLUMN "undoes" uuid;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "clock_ref_tod" bigint;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "clock_ref_ms" bigint;--> statement-breakpoint
ALTER TABLE "slalom"."crossings" ADD CONSTRAINT "crossings_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "slalom"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."crossings" ADD CONSTRAINT "crossings_point_id_timing_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "slalom"."timing_points"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."crossings" ADD CONSTRAINT "crossings_set_id_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "slalom"."sets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."markers" ADD CONSTRAINT "markers_set_id_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "slalom"."sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."markers" ADD CONSTRAINT "markers_point_id_timing_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "slalom"."timing_points"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."markers" ADD CONSTRAINT "markers_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "slalom"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."markers" ADD CONSTRAINT "markers_next_run_id_runs_id_fk" FOREIGN KEY ("next_run_id") REFERENCES "slalom"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."run_times" ADD CONSTRAINT "run_times_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "slalom"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."run_times" ADD CONSTRAINT "run_times_point_id_timing_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "slalom"."timing_points"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."run_times" ADD CONSTRAINT "run_times_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "slalom"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."run_times" ADD CONSTRAINT "run_times_crossing_id_crossings_id_fk" FOREIGN KEY ("crossing_id") REFERENCES "slalom"."crossings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "crossings_point_idx" ON "slalom"."crossings" USING btree ("event_id","point_id","first_at");--> statement-breakpoint
CREATE INDEX "impulses_channel_idx" ON "slalom"."impulses" USING btree ("uploader_id","channel");--> statement-breakpoint
CREATE INDEX "run_times_crossing_idx" ON "slalom"."run_times" USING btree ("crossing_id");--> statement-breakpoint
CREATE INDEX "run_times_event_idx" ON "slalom"."run_times" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "cell_history_actor_idx" ON "slalom"."cell_history" USING btree ("event_id","actor","seq");--> statement-breakpoint
CREATE INDEX "cell_history_undoes_idx" ON "slalom"."cell_history" USING btree ("undoes");