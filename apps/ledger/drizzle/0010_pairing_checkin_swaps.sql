CREATE TABLE "ledger"."pairings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"key_prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"name" text,
	"device" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone,
	"claimed_by" uuid,
	"uploader_id" uuid,
	CONSTRAINT "pairings_code_unique" UNIQUE("code"),
	CONSTRAINT "pairings_key_prefix_unique" UNIQUE("key_prefix")
);
--> statement-breakpoint
CREATE TABLE "ledger"."uploader_status" (
	"uploader_id" uuid PRIMARY KEY NOT NULL,
	"checked_in_at" timestamp with time zone NOT NULL,
	"device_connected" boolean,
	"clock_offset_ms" double precision,
	"computer_offset_ms" double precision,
	"queued" integer,
	"software" text
);
--> statement-breakpoint
ALTER TABLE "console"."events" ADD COLUMN "swaps" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger"."pairings" ADD CONSTRAINT "pairings_claimed_by_users_id_fk" FOREIGN KEY ("claimed_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger"."pairings" ADD CONSTRAINT "pairings_uploader_id_uploaders_id_fk" FOREIGN KEY ("uploader_id") REFERENCES "ledger"."uploaders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger"."uploader_status" ADD CONSTRAINT "uploader_status_uploader_id_uploaders_id_fk" FOREIGN KEY ("uploader_id") REFERENCES "ledger"."uploaders"("id") ON DELETE cascade ON UPDATE no action;