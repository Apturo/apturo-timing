ALTER TABLE "slalom"."entries" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "entries_set_id" uuid;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "start_list_published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "start_list_noticed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slalom"."entries" ADD CONSTRAINT "entries_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "slalom"."runs"("id") ON DELETE set null ON UPDATE no action;