-- Sources are now called uploaders (one per device). Rename only: no data changes.
ALTER TABLE "ledger"."sources" RENAME TO "uploaders";--> statement-breakpoint
ALTER TABLE "ledger"."source_keys" RENAME TO "uploader_keys";--> statement-breakpoint
ALTER TABLE "ledger"."uploader_keys" RENAME COLUMN "source_id" TO "uploader_id";--> statement-breakpoint
ALTER TABLE "ledger"."impulses" RENAME COLUMN "source_id" TO "uploader_id";--> statement-breakpoint
ALTER TABLE "console"."events" RENAME COLUMN "source_ids" TO "uploader_ids";--> statement-breakpoint
ALTER INDEX "ledger"."impulses_source_seq_idx" RENAME TO "impulses_uploader_seq_idx";--> statement-breakpoint
ALTER TABLE "ledger"."uploader_keys" RENAME CONSTRAINT "source_keys_source_id_sources_id_fk" TO "uploader_keys_uploader_id_uploaders_id_fk";--> statement-breakpoint
ALTER TABLE "ledger"."impulses" RENAME CONSTRAINT "impulses_source_id_sources_id_fk" TO "impulses_uploader_id_uploaders_id_fk";--> statement-breakpoint
ALTER TABLE "ledger"."uploader_keys" RENAME CONSTRAINT "source_keys_prefix_unique" TO "uploader_keys_prefix_unique";--> statement-breakpoint
ALTER TABLE "ledger"."uploaders" RENAME CONSTRAINT "sources_pkey" TO "uploaders_pkey";--> statement-breakpoint
ALTER TABLE "ledger"."uploader_keys" RENAME CONSTRAINT "source_keys_pkey" TO "uploader_keys_pkey";
