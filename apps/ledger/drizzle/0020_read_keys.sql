CREATE TABLE "ledger"."read_key_uploaders" (
	"key_id" uuid NOT NULL,
	"uploader_id" uuid NOT NULL,
	CONSTRAINT "read_key_uploaders_key_id_uploader_id_pk" PRIMARY KEY("key_id","uploader_id")
);
--> statement-breakpoint
CREATE TABLE "ledger"."read_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"hash" text NOT NULL,
	"all_uploaders" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "read_keys_prefix_unique" UNIQUE("prefix")
);
--> statement-breakpoint
ALTER TABLE "ledger"."read_key_uploaders" ADD CONSTRAINT "read_key_uploaders_key_id_read_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "ledger"."read_keys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger"."read_key_uploaders" ADD CONSTRAINT "read_key_uploaders_uploader_id_uploaders_id_fk" FOREIGN KEY ("uploader_id") REFERENCES "ledger"."uploaders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger"."read_keys" ADD CONSTRAINT "read_keys_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "read_key_uploaders_uploader_idx" ON "ledger"."read_key_uploaders" USING btree ("uploader_id");