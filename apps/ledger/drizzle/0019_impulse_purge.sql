CREATE TABLE "ledger"."purge_runs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"outcome" text NOT NULL,
	"dry_run" boolean DEFAULT false NOT NULL,
	"cutoff" timestamp with time zone NOT NULL,
	"events_archived" integer DEFAULT 0 NOT NULL,
	"impulses_deleted" integer DEFAULT 0 NOT NULL,
	"note" text
);
--> statement-breakpoint
CREATE INDEX "purge_runs_started_idx" ON "ledger"."purge_runs" USING btree ("started_at");--> statement-breakpoint
-- The impulse table stays append-only, except that the nightly purge may delete
-- impulses over 30 days old (IMPULSE_KEEP_DAYS, never less than 30) that no open
-- event can use. It says so by setting ledger.impulse_purge for its own
-- transaction. Updates and TRUNCATE are never allowed.
CREATE OR REPLACE FUNCTION "ledger"."forbid_impulse_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('ledger.impulse_purge', true) = 'on' AND OLD.received_at < now() - interval '30 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'ledger.impulses is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
