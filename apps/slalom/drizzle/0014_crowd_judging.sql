ALTER TABLE "slalom"."events" ADD COLUMN "crowd_judging" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "slalom"."events" ADD COLUMN "crowd_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "slalom"."penalty_marks" ADD COLUMN "cleared" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "cell_history_action_idx" ON "slalom"."cell_history" USING btree ("action");--> statement-breakpoint
-- Until now the majority always decided. Races where people gave a gate different penalties keep
-- crowd judging, so no result changes; in every other race both ways give the same penalties.
UPDATE "slalom"."events" SET "crowd_judging" = true WHERE "id" IN (
  SELECT "event_id" FROM "slalom"."penalty_marks" WHERE "value" IS NOT NULL
  GROUP BY "event_id", "run_id", "gate" HAVING count(DISTINCT "value") > 1
);
