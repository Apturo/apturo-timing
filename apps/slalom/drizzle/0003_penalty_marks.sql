CREATE TABLE "slalom"."penalty_marks" (
	"run_id" uuid NOT NULL,
	"gate" integer NOT NULL,
	"judge" text NOT NULL,
	"event_id" uuid NOT NULL,
	"value" integer,
	"device" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "penalty_marks_run_id_gate_judge_pk" PRIMARY KEY("run_id","gate","judge")
);
--> statement-breakpoint
ALTER TABLE "slalom"."penalty_marks" ADD CONSTRAINT "penalty_marks_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "slalom"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slalom"."penalty_marks" ADD CONSTRAINT "penalty_marks_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "slalom"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "penalty_marks_event_idx" ON "slalom"."penalty_marks" USING btree ("event_id");