CREATE TABLE "slalom"."housekeeping" (
	"name" text PRIMARY KEY NOT NULL,
	"until" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "slalom"."paddlers" ADD COLUMN "person_id" uuid;--> statement-breakpoint
ALTER TABLE "slalom"."paddlers" ADD COLUMN "birth_date" date;--> statement-breakpoint
ALTER TABLE "slalom"."paddlers" ADD COLUMN "sex" text;--> statement-breakpoint
ALTER TABLE "slalom"."paddlers" ADD COLUMN "show_as" text DEFAULT 'full' NOT NULL;--> statement-breakpoint
ALTER TABLE "slalom"."paddlers" ADD COLUMN "is_self" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "slalom"."paddlers" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slalom"."paddlers" ADD COLUMN "transfer_hash" text;--> statement-breakpoint
ALTER TABLE "slalom"."paddlers" ADD COLUMN "transfer_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slalom"."paddlers" ADD COLUMN "registered_id" uuid;--> statement-breakpoint
ALTER TABLE "slalom"."paddlers" ADD CONSTRAINT "paddlers_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "slalom"."people"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "paddlers_person_idx" ON "slalom"."paddlers" USING btree ("person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "paddlers_self_idx" ON "slalom"."paddlers" USING btree ("person_id") WHERE "slalom"."paddlers"."is_self";--> statement-breakpoint
CREATE UNIQUE INDEX "paddlers_transfer_idx" ON "slalom"."paddlers" USING btree ("transfer_hash");