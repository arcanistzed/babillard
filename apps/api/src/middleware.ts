import { and, eq, gt } from "drizzle-orm";
import { requestLanguage } from "./lib/language";
import { createMiddleware } from "hono/factory";
import { getDb, schema } from "./db";
import { fail } from "./lib/http";
import { activityStatement, clientInfo, dayOf } from "./lib/metrics";
import { sha256Hex } from "./lib/tokens";
import type { AppEnv } from "./types";

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const header = c.req.header("authorization");
  const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) throw fail(401, "unauthorized");

  const sessionId = await sha256Hex(token);
  const db = getDb(c.env);
  const [row] = await db
    .select({ user: schema.users })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.id, sessionId), gt(schema.sessions.expiresAt, Date.now())));
  if (!row || row.user.status !== "active") throw fail(401, "unauthorized");

  const now = Date.now();
  const language = requestLanguage(c);
  // The first request of each UTC day also counts this person as active that day, for the admin dashboard.
  const today = dayOf(now);
  const firstToday = row.user.lastActiveAt === null || dayOf(row.user.lastActiveAt) !== today;
  const updates = {
    ...(firstToday ? { lastActiveAt: now, inactivityWarnedAt: null } : {}),
    ...(c.req.header("accept-language") && language !== row.user.language ? { language } : {}),
  };
  if (Object.keys(updates).length > 0) {
    const update = db.update(schema.users).set(updates).where(eq(schema.users.id, row.user.id));
    c.executionCtx.waitUntil(firstToday ? db.batch([update, activityStatement(db, row.user.id, today, clientInfo(c))]) : update);
  }

  c.set("user", row.user);
  c.set("sessionId", sessionId);
  await next();
});

export const requireOnboarded = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.get("user").onboardedAt) throw fail(403, "onboarding_required");
  await next();
});
