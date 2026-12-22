CREATE TABLE "console"."archived_rows" (
	"event_id" uuid NOT NULL,
	"set_id" text NOT NULL,
	"set_name" text NOT NULL,
	"set_position" integer NOT NULL,
	"row_id" text NOT NULL,
	"position" integer NOT NULL,
	"bib" text NOT NULL,
	"name" text NOT NULL,
	"run" text NOT NULL,
	"sched" text NOT NULL,
	"status" text NOT NULL,
	"start_time" text,
	"start_day" smallint,
	"start_kind" text,
	"finish_time" text,
	"finish_day" smallint,
	"finish_kind" text,
	"elapsed" text,
	"elapsed_micros" bigint,
	"note" text,
	CONSTRAINT "archived_rows_event_id_set_id_row_id_pk" PRIMARY KEY("event_id","set_id","row_id")
);
--> statement-breakpoint
ALTER TABLE "console"."events" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "console"."archived_rows" ADD CONSTRAINT "archived_rows_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "console"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- An archive is written once, when the event is archived, and never changed.
CREATE FUNCTION "console"."forbid_archive_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'console.archived_rows is write-once: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "archived_rows_no_update"
  BEFORE UPDATE ON "console"."archived_rows"
  FOR EACH ROW EXECUTE FUNCTION "console"."forbid_archive_change"();
--> statement-breakpoint
-- Once archived, always archived: its impulses may already be gone.
CREATE FUNCTION "console"."keep_archived"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.archived_at IS NOT NULL AND NEW.archived_at IS DISTINCT FROM OLD.archived_at THEN
    RAISE EXCEPTION 'an archived event stays archived'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "events_keep_archived"
  BEFORE UPDATE ON "console"."events"
  FOR EACH ROW EXECUTE FUNCTION "console"."keep_archived"();
