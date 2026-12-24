CREATE TABLE "slalom"."entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"class_id" uuid NOT NULL,
	"paddler_id" uuid NOT NULL,
	"partner_id" uuid,
	"late" boolean DEFAULT false NOT NULL,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"entered_by" text NOT NULL,
	"entered_by_id" uuid,
	"by_organiser" boolean DEFAULT false NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_by" text,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "slalom"."entries" ADD CONSTRAINT "entries_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "slalom"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."entries" ADD CONSTRAINT "entries_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "slalom"."classes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."entries" ADD CONSTRAINT "entries_paddler_id_paddlers_id_fk" FOREIGN KEY ("paddler_id") REFERENCES "slalom"."paddlers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."entries" ADD CONSTRAINT "entries_partner_id_paddlers_id_fk" FOREIGN KEY ("partner_id") REFERENCES "slalom"."paddlers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "entries_event_idx" ON "slalom"."entries" USING btree ("event_id","class_id");--> statement-breakpoint
CREATE INDEX "entries_paddler_idx" ON "slalom"."entries" USING btree ("paddler_id");--> statement-breakpoint
CREATE UNIQUE INDEX "entries_once_idx" ON "slalom"."entries" USING btree ("class_id","paddler_id") WHERE "slalom"."entries"."withdrawn_at" is null;