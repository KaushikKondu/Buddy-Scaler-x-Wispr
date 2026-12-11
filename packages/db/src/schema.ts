// Buddy's database. The first four tables are the shape the Better Auth library expects (user, session, account,
// verification). Everything else belongs to one user through user_id and is only ever queried filtered by it.
import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

const now = () => timestamp({ withTimezone: true }).notNull().defaultNow();

// ---------- accounts (Better Auth) ----------
export const user = pgTable("users", {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text(),
  username: text().unique(),
  displayUsername: text("display_username"),
  createdAt: now(),
  updatedAt: now(),
});

export const session = pgTable("sessions", {
  id: text().primaryKey(),
  token: text().notNull().unique(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: now(),
  updatedAt: now(),
}, (t) => [index("sessions_user_idx").on(t.userId)]);

export const account = pgTable("accounts", {
  id: text().primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  providerId: text("provider_id").notNull(), // "credential" (password) or "google"
  accountId: text("account_id").notNull(),
  password: text(), // Argon2id hash, only for "credential"
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
  scope: text(),
  createdAt: now(),
  updatedAt: now(),
}, (t) => [index("accounts_user_idx").on(t.userId)]);

export const verification = pgTable("verifications", {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: now(),
  updatedAt: now(),
});

// ---------- per-user data ----------
export const userSettings = pgTable("user_settings", {
  userId: text("user_id").primaryKey().references(() => user.id, { onDelete: "cascade" }),
  risk: jsonb(), // RiskSettings, null until the user sets limits
  prefs: jsonb().notNull().default(sql`'{}'::jsonb`), // TradingPrefs (order defaults)
  killSwitch: boolean("kill_switch").notNull().default(false),
  updatedAt: now(),
});

/** One row per broker login. Secrets and the broker session are encrypted (see @buddy/crypto); the rest is plain. */
export const brokerConnections = pgTable("broker_connections", {
  id: text().primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  broker: text().notNull(), // "kite"; more adapters later
  label: text().notNull().default("default"),
  status: text().notNull().default("credentials_saved"), // credentials_saved | connected | login_needed
  publicConfig: jsonb("public_config").notNull().default(sql`'{}'::jsonb`), // e.g. { apiKey, staticIps }
  secretCiphertext: text("secret_ciphertext"), // e.g. Kite API secret
  sessionCiphertext: text("session_ciphertext"), // e.g. today's access token (normally kept on the device only)
  sessionExpiresAt: timestamp("session_expires_at", { withTimezone: true }),
  keyVersion: integer("key_version").notNull().default(1),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  createdAt: now(),
  updatedAt: now(),
}, (t) => [uniqueIndex("broker_connections_user_broker_label").on(t.userId, t.broker, t.label)]);

export const paperOrders = pgTable("paper_orders", {
  id: text().primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  tag: text().notNull(),
  symbol: text().notNull(),
  exchange: text().notNull(),
  side: text().notNull(),
  quantity: integer().notNull(),
  orderType: text("order_type").notNull(),
  product: text().notNull(),
  price: numeric({ mode: "number" }),
  triggerPrice: numeric("trigger_price", { mode: "number" }),
  status: text().notNull(),
  filledQuantity: integer("filled_quantity").notNull().default(0),
  averagePrice: numeric("average_price", { mode: "number" }).notNull().default(0),
  createdAt: now(),
  updatedAt: now(),
}, (t) => [index("paper_orders_user_idx").on(t.userId, t.createdAt), uniqueIndex("paper_orders_user_tag").on(t.userId, t.tag)]);

export const paperPositions = pgTable("paper_positions", {
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  symbol: text().notNull(),
  exchange: text().notNull(),
  product: text().notNull(),
  quantity: integer().notNull(),
  averagePrice: numeric("average_price", { mode: "number" }).notNull(),
  realised: numeric({ mode: "number" }).notNull().default(0),
  /** For a position carried from an earlier day: yesterday's close, where today's P&L starts. */
  dayRef: numeric("day_ref", { mode: "number" }),
  /** Booked today against day_ref: today's realised P&L as shown. */
  dayRealised: numeric("day_realised", { mode: "number" }).notNull().default(0),
  updatedAt: now(),
}, (t) => [primaryKey({ columns: [t.userId, t.symbol, t.product] })]);

/** The paper account's running day: which trading day the book belongs to, and P&L booked on earlier days. */
export const paperAccounts = pgTable("paper_accounts", {
  userId: text("user_id").primaryKey().references(() => user.id, { onDelete: "cascade" }),
  day: text(), // trading day (YYYY-MM-DD, from 09:00 IST)
  carried: numeric({ mode: "number" }).notNull().default(0),
  updatedAt: now(),
});

export const auditEvents = pgTable("audit_events", {
  id: text().primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  event: text().notNull(),
  data: jsonb(),
  at: now(),
}, (t) => [index("audit_events_user_at").on(t.userId, t.at)]);

export const authSchema = { user, session, account, verification };
