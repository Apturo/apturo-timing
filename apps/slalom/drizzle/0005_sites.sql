ALTER TABLE "slalom"."events" ADD COLUMN "site_id" text;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "site_name" text;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "config_id" text;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "config_name" text;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "config_version" integer;