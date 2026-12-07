import {
  bigint,
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  displayName: text("display_name").notNull(),
  passwordHash: text("password_hash").notNull(),
  e2bApiKeyEnc: text("e2b_api_key_enc"),
  e2bApiKeyHint: text("e2b_api_key_hint"),
  gdriveTokenEnc: text("gdrive_token_enc"),
  hasGdriveToken: boolean("has_gdrive_token").notNull().default(false),
  defaultsJson: text("defaults_json"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)],
);

export const chats = pgTable(
  "chats",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    preview: text("preview"),
    activeJobId: uuid("active_job_id"),
    messageCount: integer("message_count").notNull().default(0),
    messagesJson: text("messages_json").notNull().default("[]"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [index("chats_user_updated_idx").on(t.userId, t.updatedAt)],
);

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id"),
    // queued | running | cycling | paused | ready | failed | uploading | delivered | cancelled | closed
    status: text("status").notNull().default("queued"),
    sourceType: text("source_type").notNull(), // rar | magnet | torrent
    sourceLabel: text("source_label").notNull(),
    pageUrl: text("page_url"),
    client: text("client"),
    sandboxId: text("sandbox_id"),
    resultPath: text("result_path"),
    resultName: text("result_name"),
    resultSize: bigint("result_size", { mode: "number" }),
    logs: text("logs").notNull().default(""),
    error: text("error"),
    deliveredTo: text("delivered_to"),
    expiresAt: timestamp("expires_at"),
    endlessMode: boolean("endless_mode").notNull().default(true),
    windowMinutes: integer("window_minutes").notNull().default(58),
    cycleCount: integer("cycle_count").notNull().default(1),
    cycleStartedAt: timestamp("cycle_started_at"),
    totalRuntimeSec: integer("total_runtime_sec").notNull().default(0),
    pausedAt: timestamp("paused_at"),
    deliveryMode: text("delivery_mode").notNull().default("sandbox"), // sandbox | relay
    manifestJson: text("manifest_json"),
    progressJson: text("progress_json"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [index("jobs_user_created_idx").on(t.userId, t.createdAt)],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type Chat = typeof chats.$inferSelect;
export type Job = typeof jobs.$inferSelect;
export type NewJob = typeof jobs.$inferInsert;
