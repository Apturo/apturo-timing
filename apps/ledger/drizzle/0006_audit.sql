CREATE TABLE "auth"."audit" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"actor_id" uuid,
	"actor_name" text,
	"subject" text,
	"detail" jsonb,
	"ip" text,
	"user_agent" text
);
--> statement-breakpoint
CREATE INDEX "audit_at_idx" ON "auth"."audit" USING btree ("at");--> statement-breakpoint
-- The audit log is append-only: entries can't be changed or deleted.
CREATE FUNCTION "auth"."forbid_audit_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'auth.audit is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "audit_no_update_or_delete"
  BEFORE UPDATE OR DELETE ON "auth"."audit"
  FOR EACH ROW EXECUTE FUNCTION "auth"."forbid_audit_change"();
--> statement-breakpoint
CREATE TRIGGER "audit_no_truncate"
  BEFORE TRUNCATE ON "auth"."audit"
  FOR EACH STATEMENT EXECUTE FUNCTION "auth"."forbid_audit_change"();
