CREATE TABLE "ledger"."uploader_admins" (
	"uploader_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uploader_admins_uploader_id_user_id_pk" PRIMARY KEY("uploader_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "console"."site_config_versions" (
	"config_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"name" text NOT NULL,
	"uploader_ids" text[] NOT NULL,
	"columns" jsonb NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_config_versions_config_id_version_pk" PRIMARY KEY("config_id","version")
);
--> statement-breakpoint
CREATE TABLE "console"."site_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "console"."site_uploaders" (
	"site_id" uuid NOT NULL,
	"uploader_id" uuid NOT NULL,
	"added_by" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_uploaders_site_id_uploader_id_pk" PRIMARY KEY("site_id","uploader_id")
);
--> statement-breakpoint
CREATE TABLE "console"."sites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"location" text,
	"time_zone" text,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ledger"."impulses" ADD COLUMN "identifier" text;--> statement-breakpoint
ALTER TABLE "ledger"."uploaders" ADD COLUMN "device" text;--> statement-breakpoint
ALTER TABLE "ledger"."uploaders" ADD COLUMN "cloned_from" uuid;--> statement-breakpoint
ALTER TABLE "console"."events" ADD COLUMN "site_id" uuid;--> statement-breakpoint
ALTER TABLE "console"."events" ADD COLUMN "config_id" uuid;--> statement-breakpoint
ALTER TABLE "console"."events" ADD COLUMN "config_version" integer;--> statement-breakpoint
ALTER TABLE "ledger"."uploader_admins" ADD CONSTRAINT "uploader_admins_uploader_id_uploaders_id_fk" FOREIGN KEY ("uploader_id") REFERENCES "ledger"."uploaders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger"."uploader_admins" ADD CONSTRAINT "uploader_admins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "console"."site_config_versions" ADD CONSTRAINT "site_config_versions_config_id_site_configs_id_fk" FOREIGN KEY ("config_id") REFERENCES "console"."site_configs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "console"."site_config_versions" ADD CONSTRAINT "site_config_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "console"."site_configs" ADD CONSTRAINT "site_configs_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "console"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "console"."site_uploaders" ADD CONSTRAINT "site_uploaders_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "console"."sites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "console"."site_uploaders" ADD CONSTRAINT "site_uploaders_uploader_id_uploaders_id_fk" FOREIGN KEY ("uploader_id") REFERENCES "ledger"."uploaders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "console"."site_uploaders" ADD CONSTRAINT "site_uploaders_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "console"."sites" ADD CONSTRAINT "sites_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "uploader_admins_user_idx" ON "ledger"."uploader_admins" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "site_configs_site_idx" ON "console"."site_configs" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX "site_uploaders_uploader_idx" ON "console"."site_uploaders" USING btree ("uploader_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sites_name_idx" ON "console"."sites" USING btree (lower("name"));--> statement-breakpoint
ALTER TABLE "console"."events" ADD CONSTRAINT "events_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "console"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "console"."events" ADD CONSTRAINT "events_config_id_site_configs_id_fk" FOREIGN KEY ("config_id") REFERENCES "console"."site_configs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Existing uploaders were made by site admins: make each current site admin an admin of them.
INSERT INTO "ledger"."uploader_admins" ("uploader_id", "user_id")
  SELECT u."id", a."id" FROM "ledger"."uploaders" u CROSS JOIN "auth"."users" a
  WHERE a."role" = 'admin' AND a."disabled_at" IS NULL AND u."kind" <> 'manual'
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- A configuration's versions are its history: never changed, only added to.
CREATE FUNCTION "console"."forbid_config_version_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'console.site_config_versions is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "site_config_versions_no_update_or_delete"
  BEFORE UPDATE OR DELETE ON "console"."site_config_versions"
  FOR EACH ROW EXECUTE FUNCTION "console"."forbid_config_version_change"();
