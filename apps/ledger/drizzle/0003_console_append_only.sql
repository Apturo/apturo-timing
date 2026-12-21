-- A race sheet's action log is its change history, so it is append-only too.
-- Mistakes are corrected with further actions (including undo).
CREATE FUNCTION "console"."forbid_action_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'console.event_actions is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "event_actions_no_update_or_delete"
  BEFORE UPDATE OR DELETE ON "console"."event_actions"
  FOR EACH ROW EXECUTE FUNCTION "console"."forbid_action_change"();
--> statement-breakpoint
CREATE TRIGGER "event_actions_no_truncate"
  BEFORE TRUNCATE ON "console"."event_actions"
  FOR EACH STATEMENT EXECUTE FUNCTION "console"."forbid_action_change"();
--> statement-breakpoint
-- Wake screens showing this event. The payload is the event id.
CREATE FUNCTION "console"."notify_action"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('console_action', NEW.event_id::text);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "event_actions_notify"
  AFTER INSERT ON "console"."event_actions"
  FOR EACH ROW EXECUTE FUNCTION "console"."notify_action"();
