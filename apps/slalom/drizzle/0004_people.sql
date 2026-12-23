CREATE TABLE "slalom"."event_links" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"made_by" text NOT NULL,
	"made_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_links_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "slalom"."event_people" (
	"event_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"role" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by" text,
	CONSTRAINT "event_people_event_id_person_id_pk" PRIMARY KEY("event_id","person_id")
);
--> statement-breakpoint
CREATE TABLE "slalom"."people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ledger_sub" text NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"operator" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_sign_in_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "people_ledger_sub_unique" UNIQUE("ledger_sub")
);
--> statement-breakpoint
CREATE TABLE "slalom"."sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "slalom"."sign_in_flows" (
	"state_hash" text PRIMARY KEY NOT NULL,
	"verifier" text NOT NULL,
	"nonce" text NOT NULL,
	"next" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "slalom"."cell_history_actor_idx";--> statement-breakpoint
ALTER TABLE "slalom"."cell_history" ADD COLUMN "actor_id" text;--> statement-breakpoint
ALTER TABLE "slalom"."event_links" ADD CONSTRAINT "event_links_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "slalom"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."event_people" ADD CONSTRAINT "event_people_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "slalom"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."event_people" ADD CONSTRAINT "event_people_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "slalom"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."sessions" ADD CONSTRAINT "sessions_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "slalom"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_people_person_idx" ON "slalom"."event_people" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "sessions_person_idx" ON "slalom"."sessions" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "cell_history_actor_idx" ON "slalom"."cell_history" USING btree ("event_id","actor_id","seq");--> statement-breakpoint
-- Earlier history (all of it from local mode) keeps its typed name as the actor. History is
-- append-only, so the trigger stands aside for just this backfill.
ALTER TABLE "slalom"."cell_history" DISABLE TRIGGER "cell_history_no_update";--> statement-breakpoint
UPDATE "slalom"."cell_history" SET "actor_id" = "actor" WHERE "actor_id" IS NULL;--> statement-breakpoint
ALTER TABLE "slalom"."cell_history" ENABLE TRIGGER "cell_history_no_update";
