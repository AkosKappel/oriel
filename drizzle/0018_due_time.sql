ALTER TABLE "items" ADD COLUMN "due_time" text;--> statement-breakpoint
ALTER TABLE "push_subscription" ADD COLUMN "timed_since" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_due_time" CHECK ("items"."due_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');