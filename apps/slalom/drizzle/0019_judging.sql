CREATE TABLE "slalom"."judge_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"token" text NOT NULL,
	"made_by" text NOT NULL,
	"made_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "judge_links_event_id_unique" UNIQUE("event_id"),
	CONSTRAINT "judge_links_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "slalom"."judge_passes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"link_id" uuid NOT NULL,
	"person_id" uuid,
	"judge" text NOT NULL,
	"name" text NOT NULL,
	"pass_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "judge_passes_pass_hash_unique" UNIQUE("pass_hash")
);
--> statement-breakpoint
ALTER TABLE "slalom"."judge_links" ADD CONSTRAINT "judge_links_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "slalom"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."judge_passes" ADD CONSTRAINT "judge_passes_link_id_judge_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "slalom"."judge_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."judge_passes" ADD CONSTRAINT "judge_passes_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "slalom"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "judge_passes_link_idx" ON "slalom"."judge_passes" USING btree ("link_id");