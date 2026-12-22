CREATE TABLE "slalom"."cell_history" (
	"seq" bigserial PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"cell" text NOT NULL,
	"old" jsonb,
	"new" jsonb,
	"version" integer,
	"actor" text NOT NULL,
	"reason" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slalom"."classes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" double precision NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slalom"."events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"date" date,
	"time_zone" text,
	"live_set_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"live_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slalom"."gates" (
	"set_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"kind" text DEFAULT 'down' NOT NULL,
	CONSTRAINT "gates_set_id_number_pk" PRIMARY KEY("set_id","number")
);
--> statement-breakpoint
CREATE TABLE "slalom"."paddlers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid,
	"name" text NOT NULL,
	"club" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slalom"."runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"set_id" uuid NOT NULL,
	"position" double precision NOT NULL,
	"position_version" integer DEFAULT 1 NOT NULL,
	"bib" text NOT NULL,
	"bib_version" integer DEFAULT 1 NOT NULL,
	"paddler_id" uuid NOT NULL,
	"class_id" uuid,
	"class_version" integer DEFAULT 1 NOT NULL,
	"sched" text DEFAULT '' NOT NULL,
	"sched_version" integer DEFAULT 1 NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"label_version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT '' NOT NULL,
	"status_version" integer DEFAULT 1 NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"note_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slalom"."sections" (
	"set_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"first_gate" integer NOT NULL,
	"last_gate" integer NOT NULL,
	CONSTRAINT "sections_set_id_number_pk" PRIMARY KEY("set_id","number")
);
--> statement-breakpoint
CREATE TABLE "slalom"."sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" double precision NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"course_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slalom"."timing_points" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"name" text NOT NULL,
	"role" text NOT NULL,
	"channels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"position" double precision NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "slalom"."cell_history" ADD CONSTRAINT "cell_history_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "slalom"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."classes" ADD CONSTRAINT "classes_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "slalom"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."gates" ADD CONSTRAINT "gates_set_id_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "slalom"."sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."paddlers" ADD CONSTRAINT "paddlers_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "slalom"."events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."runs" ADD CONSTRAINT "runs_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "slalom"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."runs" ADD CONSTRAINT "runs_set_id_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "slalom"."sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."runs" ADD CONSTRAINT "runs_paddler_id_paddlers_id_fk" FOREIGN KEY ("paddler_id") REFERENCES "slalom"."paddlers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."runs" ADD CONSTRAINT "runs_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "slalom"."classes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."sections" ADD CONSTRAINT "sections_set_id_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "slalom"."sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."sets" ADD CONSTRAINT "sets_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "slalom"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."timing_points" ADD CONSTRAINT "timing_points_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "slalom"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cell_history_event_idx" ON "slalom"."cell_history" USING btree ("event_id","seq");--> statement-breakpoint
CREATE INDEX "cell_history_cell_idx" ON "slalom"."cell_history" USING btree ("cell","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "classes_event_name_idx" ON "slalom"."classes" USING btree ("event_id",lower("name"));--> statement-breakpoint
CREATE INDEX "paddlers_event_idx" ON "slalom"."paddlers" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "runs_set_idx" ON "slalom"."runs" USING btree ("set_id","position");--> statement-breakpoint
CREATE INDEX "runs_event_idx" ON "slalom"."runs" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "runs_paddler_idx" ON "slalom"."runs" USING btree ("paddler_id");--> statement-breakpoint
CREATE INDEX "sets_event_idx" ON "slalom"."sets" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "timing_points_event_idx" ON "slalom"."timing_points" USING btree ("event_id");--> statement-breakpoint
-- History is append-only: never changed (rows only go with their event).
CREATE FUNCTION "slalom"."cell_history_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'cell_history is append-only';
END $$;
--> statement-breakpoint
CREATE TRIGGER "cell_history_no_update" BEFORE UPDATE ON "slalom"."cell_history" FOR EACH ROW EXECUTE FUNCTION "slalom"."cell_history_append_only"();
