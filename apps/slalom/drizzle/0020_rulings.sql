ALTER TABLE "slalom"."judge_passes" ADD COLUMN "gates" integer[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "slalom"."judge_passes" ADD COLUMN "seen_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "slalom"."penalty_marks" ADD COLUMN "name" text DEFAULT '' NOT NULL;