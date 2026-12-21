ALTER TABLE "console"."events" ADD COLUMN "time_zone" text;--> statement-breakpoint
-- Existing events take their site's time zone, if it has one.
UPDATE "console"."events" e SET "time_zone" = s."time_zone" FROM "console"."sites" s WHERE s."id" = e."site_id" AND s."time_zone" IS NOT NULL;
