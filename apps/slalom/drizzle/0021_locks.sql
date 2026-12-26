ALTER TABLE "slalom"."events" ADD COLUMN "locked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "locked_by" text;--> statement-breakpoint
ALTER TABLE "slalom"."sets" ADD COLUMN "locked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slalom"."sets" ADD COLUMN "locked_by" text;--> statement-breakpoint
-- A locked run (or race) can't be changed by anything: officials, judges' phones, undo, arriving
-- times, assistants. Enforced here so no way in is missed. SQLSTATE SL001 carries the words to show
-- in DETAIL (see refusal() in db.module.ts). Locking takes each lock_key exclusively, and a change
-- takes it shared, so a change is either in before the lock or refused after it.
CREATE FUNCTION slalom.lock_key(id uuid) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT hashtextextended('lock:' || id::text, 0) $$;
--> statement-breakpoint
CREATE FUNCTION slalom.refuse_locked_set(id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE n text;
BEGIN
  IF id IS NULL OR current_setting('slalom.deleting', true) = 'on' THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock_shared(slalom.lock_key(id));
  SELECT s.name INTO n FROM slalom.sets s WHERE s.id = refuse_locked_set.id AND s.locked_at IS NOT NULL;
  IF FOUND THEN RAISE EXCEPTION 'locked' USING ERRCODE = 'SL001', DETAIL = n || ' is locked, so it can''t be changed. One of the race''s leads can unlock it.'; END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION slalom.refuse_locked_event(id uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF id IS NULL OR current_setting('slalom.deleting', true) = 'on' THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock_shared(slalom.lock_key(id));
  IF EXISTS (SELECT 1 FROM slalom.events e WHERE e.id = refuse_locked_event.id AND e.locked_at IS NOT NULL) THEN
    RAISE EXCEPTION 'locked' USING ERRCODE = 'SL001', DETAIL = 'This race is locked, so it can''t be changed. One of its leads can unlock it.';
  END IF;
END $$;
--> statement-breakpoint
-- Rows that belong to a run (a set): its boats, gates, sections and markers.
CREATE FUNCTION slalom.set_row_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM slalom.refuse_locked_set(OLD.set_id); END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'INSERT' OR NEW.set_id IS DISTINCT FROM OLD.set_id THEN PERFORM slalom.refuse_locked_set(NEW.set_id); END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Rows that belong to a boat: its times and penalties.
CREATE FUNCTION slalom.run_row_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM slalom.refuse_locked_set((SELECT r.set_id FROM slalom.runs r WHERE r.id = OLD.run_id)); END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'INSERT' OR NEW.run_id IS DISTINCT FROM OLD.run_id THEN PERFORM slalom.refuse_locked_set((SELECT r.set_id FROM slalom.runs r WHERE r.id = NEW.run_id)); END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Rows that belong to the race: its timing points, classes and new entries.
CREATE FUNCTION slalom.event_row_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN PERFORM slalom.refuse_locked_event(OLD.event_id); RETURN OLD; END IF;
  PERFORM slalom.refuse_locked_event(NEW.event_id);
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE FUNCTION slalom.set_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN PERFORM slalom.refuse_locked_event(NEW.event_id); RETURN NEW; END IF;
  IF TG_OP = 'DELETE' THEN PERFORM slalom.refuse_locked_set(OLD.id); RETURN OLD; END IF;
  -- Locking and unlocking themselves.
  IF NEW.locked_at IS DISTINCT FROM OLD.locked_at THEN RETURN NEW; END IF;
  PERFORM slalom.refuse_locked_set(OLD.id);
  RETURN NEW;
END $$;
--> statement-breakpoint
-- The race itself: what its results depend on. Its event page can still be edited.
CREATE FUNCTION slalom.event_lock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n text;
BEGIN
  IF NEW.locked_at IS DISTINCT FROM OLD.locked_at THEN RETURN NEW; END IF;
  IF NEW.live_set_id IS DISTINCT FROM OLD.live_set_id THEN
    PERFORM slalom.refuse_locked_event(OLD.id);
    PERFORM slalom.refuse_locked_set(NEW.live_set_id);
  END IF;
  IF NEW.race_type IS DISTINCT FROM OLD.race_type THEN PERFORM slalom.refuse_locked_event(OLD.id); END IF;
  IF NEW.crowd_judging IS DISTINCT FROM OLD.crowd_judging THEN
    PERFORM slalom.refuse_locked_event(OLD.id);
    SELECT s.name INTO n FROM slalom.sets s WHERE s.event_id = OLD.id AND s.locked_at IS NOT NULL ORDER BY s.position LIMIT 1;
    IF FOUND THEN RAISE EXCEPTION 'locked' USING ERRCODE = 'SL001', DETAIL = n || ' is locked, and this would work its penalties out again. Unlock it first.'; END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- A timing point's role decides which times make a run: not while a locked run has a time there.
CREATE FUNCTION slalom.point_role_lock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n text;
BEGIN
  SELECT s.name INTO n FROM slalom.run_times t JOIN slalom.runs r ON r.id = t.run_id JOIN slalom.sets s ON s.id = r.set_id
    WHERE t.point_id = OLD.id AND t.time IS NOT NULL AND s.locked_at IS NOT NULL ORDER BY s.position LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION 'locked' USING ERRCODE = 'SL001', DETAIL = n || ' is locked and has times at ' || OLD.name || ', so what ' || OLD.name || ' is for can''t change.'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER runs_lock BEFORE INSERT OR UPDATE OR DELETE ON slalom.runs FOR EACH ROW EXECUTE FUNCTION slalom.set_row_lock();--> statement-breakpoint
CREATE TRIGGER gates_lock BEFORE INSERT OR UPDATE OR DELETE ON slalom.gates FOR EACH ROW EXECUTE FUNCTION slalom.set_row_lock();--> statement-breakpoint
CREATE TRIGGER sections_lock BEFORE INSERT OR UPDATE OR DELETE ON slalom.sections FOR EACH ROW EXECUTE FUNCTION slalom.set_row_lock();--> statement-breakpoint
CREATE TRIGGER markers_lock BEFORE INSERT OR UPDATE OR DELETE ON slalom.markers FOR EACH ROW EXECUTE FUNCTION slalom.set_row_lock();--> statement-breakpoint
CREATE TRIGGER run_times_lock BEFORE INSERT OR UPDATE OR DELETE ON slalom.run_times FOR EACH ROW EXECUTE FUNCTION slalom.run_row_lock();--> statement-breakpoint
CREATE TRIGGER penalty_marks_lock BEFORE INSERT OR UPDATE OR DELETE ON slalom.penalty_marks FOR EACH ROW EXECUTE FUNCTION slalom.run_row_lock();--> statement-breakpoint
CREATE TRIGGER sets_lock BEFORE INSERT OR UPDATE OR DELETE ON slalom.sets FOR EACH ROW EXECUTE FUNCTION slalom.set_lock();--> statement-breakpoint
CREATE TRIGGER events_lock BEFORE UPDATE ON slalom.events FOR EACH ROW EXECUTE FUNCTION slalom.event_lock();--> statement-breakpoint
CREATE TRIGGER timing_points_lock BEFORE INSERT OR UPDATE OR DELETE ON slalom.timing_points FOR EACH ROW EXECUTE FUNCTION slalom.event_row_lock();--> statement-breakpoint
CREATE TRIGGER timing_points_role_lock BEFORE UPDATE OF role ON slalom.timing_points FOR EACH ROW WHEN (NEW.role IS DISTINCT FROM OLD.role) EXECUTE FUNCTION slalom.point_role_lock();--> statement-breakpoint
CREATE TRIGGER classes_lock BEFORE INSERT OR UPDATE OR DELETE ON slalom.classes FOR EACH ROW EXECUTE FUNCTION slalom.event_row_lock();--> statement-breakpoint
CREATE TRIGGER entries_lock BEFORE INSERT ON slalom.entries FOR EACH ROW EXECUTE FUNCTION slalom.event_row_lock();
