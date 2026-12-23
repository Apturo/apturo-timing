ALTER TABLE "slalom"."classes" ADD COLUMN "rule" jsonb;--> statement-breakpoint
ALTER TABLE "slalom"."classes" ADD COLUMN "entry_limit" integer;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "slug" text;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "end_date" date;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "venue" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "map_url" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "programme" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "fees" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "bring" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "contact" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "entries_close_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "hide_names" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "events_slug_idx" ON "slalom"."events" USING btree ("slug");