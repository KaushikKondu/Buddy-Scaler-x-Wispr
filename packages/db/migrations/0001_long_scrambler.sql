CREATE TABLE "paper_accounts" (
	"user_id" text PRIMARY KEY NOT NULL,
	"day" text,
	"carried" numeric DEFAULT 0 NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "paper_positions" ADD COLUMN "day_ref" numeric;--> statement-breakpoint
ALTER TABLE "paper_positions" ADD COLUMN "day_realised" numeric DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "paper_accounts" ADD CONSTRAINT "paper_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;