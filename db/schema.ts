import { pgTable, uuid, text, timestamp } from "drizzle-orm/pg-core";

/**
 * public.users — mirrors auth.users and exposes email for app-level queries.
 * Passwords are managed exclusively by Supabase Auth and are never stored here.
 * Rows are inserted automatically via the handle_new_user trigger in schema.sql.
 */
export const users = pgTable("users", {
  id: uuid("id").primaryKey(),
  email: text("email").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * public.profiles — extended user info (display name, role).
 */
export const profiles = pgTable("profiles", {
  id: uuid("id").primaryKey(),
  fullName: text("full_name").notNull(),
  role: text("role").notNull().default("operator"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
