CREATE TYPE "public"."account_status" AS ENUM('active', 'needs_reauth', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."location" AS ENUM('inbox', 'archive', 'sent', 'drafts', 'spam', 'trash');--> statement-breakpoint
CREATE TYPE "public"."provider" AS ENUM('fake');--> statement-breakpoint
CREATE TYPE "public"."tag_kind" AS ENUM('label', 'folder', 'category');--> statement-breakpoint
CREATE TABLE "account_tags" (
	"account_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	"provider_tag_id" text NOT NULL,
	"provider_kind" "tag_kind" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" "provider" NOT NULL,
	"address" text NOT NULL,
	"display_name" text,
	"status" "account_status" DEFAULT 'active' NOT NULL,
	"sealed_credentials" "bytea",
	"provider_cursor" jsonb,
	"last_synced_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "index_cards" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"sealed" "bytea" NOT NULL,
	"search_tokens" text[] DEFAULT '{}'::text[] NOT NULL,
	"generated_by" text,
	"version" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"provider_message_id" text NOT NULL,
	"provider_thread_id" text NOT NULL,
	"internet_message_id" text,
	"from_address" text NOT NULL,
	"from_name" text,
	"to" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cc" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"location" "location" NOT NULL,
	"tag_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"is_read" boolean DEFAULT false NOT NULL,
	"is_starred" boolean DEFAULT false NOT NULL,
	"hints" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"has_attachments" boolean DEFAULT false NOT NULL,
	"unsubscribe" jsonb,
	"version" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"sealed_data_key" "bytea" NOT NULL,
	"sync_version" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "account_tags" ADD CONSTRAINT "account_tags_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_tags" ADD CONSTRAINT "account_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "index_cards" ADD CONSTRAINT "index_cards_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "index_cards" ADD CONSTRAINT "index_cards_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_tags_account_tag" ON "account_tags" USING btree ("account_id","tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_tags_account_provider_tag" ON "account_tags" USING btree ("account_id","provider_tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_user_provider_address" ON "accounts" USING btree ("user_id","provider","address");--> statement-breakpoint
CREATE INDEX "accounts_user_version" ON "accounts" USING btree ("user_id","version");--> statement-breakpoint
CREATE INDEX "index_cards_user_version" ON "index_cards" USING btree ("user_id","version");--> statement-breakpoint
CREATE INDEX "index_cards_search_tokens" ON "index_cards" USING gin ("search_tokens");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_account_provider_message" ON "messages" USING btree ("account_id","provider_message_id");--> statement-breakpoint
CREATE INDEX "messages_user_version" ON "messages" USING btree ("user_id","version");--> statement-breakpoint
CREATE INDEX "messages_user_sent_at" ON "messages" USING btree ("user_id","sent_at");--> statement-breakpoint
CREATE INDEX "messages_user_from" ON "messages" USING btree ("user_id","from_address");--> statement-breakpoint
CREATE INDEX "messages_user_internet_id" ON "messages" USING btree ("user_id","internet_message_id");--> statement-breakpoint
CREATE INDEX "messages_account_thread" ON "messages" USING btree ("account_id","provider_thread_id");--> statement-breakpoint
CREATE INDEX "messages_tag_ids" ON "messages" USING gin ("tag_ids");--> statement-breakpoint
CREATE UNIQUE INDEX "tags_user_name" ON "tags" USING btree ("user_id","name");--> statement-breakpoint
CREATE INDEX "tags_user_version" ON "tags" USING btree ("user_id","version");