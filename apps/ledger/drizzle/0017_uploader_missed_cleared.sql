ALTER TABLE "ledger"."uploader_status" ADD COLUMN "missed_cleared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ledger"."uploader_status" ADD COLUMN "missed_cleared_by" text;