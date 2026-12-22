CREATE SCHEMA "slalom";
--> statement-breakpoint
CREATE TABLE "slalom"."ledger_cursors" (
	"ledger_url" text PRIMARY KEY NOT NULL,
	"last_seq" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
