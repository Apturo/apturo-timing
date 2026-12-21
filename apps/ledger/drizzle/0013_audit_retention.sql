-- The audit log stays append-only, except that the ledger's hourly clean-up
-- may delete entries older than AUDIT_KEEP_DAYS (never less than 30 days old),
-- so emails and sign-in addresses aren't kept forever. It says so by setting
-- auth.audit_prune for its own transaction. Updates are never allowed.
CREATE OR REPLACE FUNCTION "auth"."forbid_audit_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('auth.audit_prune', true) = 'on' AND OLD.at < now() - interval '30 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'auth.audit is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
