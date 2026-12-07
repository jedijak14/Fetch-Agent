import {
  bigint,
  boolean,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const jobs = pgTable("jobs", {
  id: uuid("id").defaultRandom().primaryKey(),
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
});

export type Job = typeof jobs.$inferSelect;
export type NewJob = typeof jobs.$inferInsert;
