ALTER TABLE "slalom"."entries" ADD COLUMN "remote_id" text;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "download_hash" text;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "download_made_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "downloaded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "source_link" text;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "source_downloaded_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "entries_remote_idx" ON "slalom"."entries" USING btree ("event_id","remote_id") WHERE "slalom"."entries"."remote_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "events_download_idx" ON "slalom"."events" USING btree ("download_hash");