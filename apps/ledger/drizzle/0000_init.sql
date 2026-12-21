CREATE SCHEMA "ledger";
--> statement-breakpoint
CREATE TABLE "ledger"."impulses" (
	"seq" bigserial PRIMARY KEY NOT NULL,
	"id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"device_time" text NOT NULL,
	"time_micros" bigint NOT NULL,
	"decimals" smallint NOT NULL,
	"device_number" integer,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"raw" text,
	"device_received_at" timestamp with time zone,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"meta" jsonb,
	CONSTRAINT "impulses_id_unique" UNIQUE("id"),
	CONSTRAINT "impulses_time_micros_range" CHECK ("ledger"."impulses"."time_micros" >= 0 AND "ledger"."impulses"."time_micros" < 86400000000),
	CONSTRAINT "impulses_decimals_range" CHECK ("ledger"."impulses"."decimals" BETWEEN 0 AND 6)
);
--> statement-breakpoint
CREATE TABLE "ledger"."source_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"prefix" text NOT NULL,
	"hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "source_keys_prefix_unique" UNIQUE("prefix")
);
--> statement-breakpoint
CREATE TABLE "ledger"."sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ledger"."impulses" ADD CONSTRAINT "impulses_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "ledger"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger"."source_keys" ADD CONSTRAINT "source_keys_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "ledger"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "impulses_source_seq_idx" ON "ledger"."impulses" USING btree ("source_id","seq");