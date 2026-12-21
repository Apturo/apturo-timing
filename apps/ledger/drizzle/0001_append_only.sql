-- The impulse table is append-only. Corrections are made by the apps that
-- read the ledger (for example voiding a time on a race sheet), never here.
CREATE FUNCTION "ledger"."forbid_impulse_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger.impulses is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "impulses_no_update_or_delete"
  BEFORE UPDATE OR DELETE ON "ledger"."impulses"
  FOR EACH ROW EXECUTE FUNCTION "ledger"."forbid_impulse_change"();
--> statement-breakpoint
CREATE TRIGGER "impulses_no_truncate"
  BEFORE TRUNCATE ON "ledger"."impulses"
  FOR EACH STATEMENT EXECUTE FUNCTION "ledger"."forbid_impulse_change"();
--> statement-breakpoint
-- Wake live subscribers. The payload is only the seq; listeners read the rows.
CREATE FUNCTION "ledger"."notify_impulse"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('ledger_impulse', NEW.seq::text);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "impulses_notify"
  AFTER INSERT ON "ledger"."impulses"
  FOR EACH ROW EXECUTE FUNCTION "ledger"."notify_impulse"();
