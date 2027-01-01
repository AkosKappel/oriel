ALTER TABLE "push_subscription" ADD COLUMN "session_id" text;--> statement-breakpoint
ALTER TABLE "push_subscription" ADD CONSTRAINT "push_subscription_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "push_subscription_session_id_index" ON "push_subscription" USING btree ("session_id");--> statement-breakpoint
-- Devices that already had notifications keep them: the user's latest session stands in until the
-- device names its own, the next time it is opened.
UPDATE "push_subscription" SET "session_id" = (
	SELECT "id" FROM "session"
	WHERE "session"."user_id" = "push_subscription"."user_id"
	ORDER BY "session"."updated_at" DESC LIMIT 1
);
