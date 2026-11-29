import { inArray } from "drizzle-orm";
import { schema, type Db } from "../db";
import { sendEmail } from "./email";
import { DAY_MS } from "./metrics";

const HOUR_MS = 60 * 60 * 1000;
/** Reports in the last hour that count as a spike. Low on purpose while few people use the app. */
export const CRASH_SPIKE = 20;
export const SERVER_ERROR_SPIKE = 10;
/** A spike is emailed at most once per window, however long it lasts. */
const SPIKE_WINDOW_MS = 6 * HOUR_MS;
/** How long a sent alert is remembered. Longer than error reports are kept, so a kind of error isn't "new" twice. */
export const ALERT_MEMORY_MS = 31 * DAY_MS;

interface Alert {
  key: string;
  text: string;
  path: string;
}

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const times = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * Emails the admin about kinds of crash or server error first seen in the last day, and about an hour with many of them.
 * Like report alerts it leaves out error messages, which can hold text from someone's screen; the links lead behind the admin sign-in.
 * Each alert is claimed before sending and released if the email fails, so it goes out once and isn't lost.
 */
export async function alertAdminOfErrors(env: Env, db: Db, now: number): Promise<number> {
  if (!env.ADMIN_EMAIL) return 0;
  const [crashKinds, serverKinds, lastHour] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      `SELECT fingerprint, count(*) AS count, max(fatal) AS fatal, group_concat(DISTINCT nullif(app_version, '')) AS versions
       FROM client_errors WHERE created_at >= ?1 GROUP BY fingerprint HAVING min(created_at) >= ?2 LIMIT 20`,
    ).bind(now - 30 * DAY_MS, now - DAY_MS),
    env.DB.prepare(
      `SELECT fingerprint, count(*) AS count, group_concat(DISTINCT method || ' ' || route) AS routes
       FROM server_errors WHERE created_at >= ?1 GROUP BY fingerprint HAVING min(created_at) >= ?2 LIMIT 20`,
    ).bind(now - 30 * DAY_MS, now - DAY_MS),
    env.DB.prepare("SELECT (SELECT count(*) FROM client_errors WHERE created_at >= ?1) AS crashes, (SELECT count(*) FROM server_errors WHERE created_at >= ?1) AS serverErrors").bind(
      now - HOUR_MS,
    ),
  ]);
  const window = Math.floor(now / SPIKE_WINDOW_MS);
  const counts = lastHour!.results[0] ?? {};
  const candidates: Alert[] = [
    ...crashKinds!.results.map((row) => ({
      key: `crash:${row.fingerprint}`,
      text: `New ${Number(row.fatal) ? "fatal crash" : "app error"}: ${times(Number(row.count), "report")}, version ${row.versions || "unknown"}`,
      path: `/admin/crashes/${row.fingerprint}`,
    })),
    ...serverKinds!.results.map((row) => ({
      key: `server:${row.fingerprint}`,
      text: `New server error: ${times(Number(row.count), "time")}, on ${row.routes}`,
      path: `/admin/server-errors/${row.fingerprint}`,
    })),
    ...(Number(counts.crashes) >= CRASH_SPIKE ? [{ key: `crash-spike:${window}`, text: `${counts.crashes} app crash reports in the last hour`, path: "/admin/crashes" }] : []),
    ...(Number(counts.serverErrors) >= SERVER_ERROR_SPIKE
      ? [{ key: `server-spike:${window}`, text: `${counts.serverErrors} server errors in the last hour`, path: "/admin/server-errors" }]
      : []),
  ];
  if (candidates.length === 0) return 0;

  const claimed = new Set(
    (
      await db
        .insert(schema.adminAlerts)
        .values(candidates.map((alert) => ({ key: alert.key, sentAt: now })))
        .onConflictDoNothing()
        .returning({ key: schema.adminAlerts.key })
    ).map((row) => row.key),
  );
  const alerts = candidates.filter((alert) => claimed.has(alert.key));
  if (alerts.length === 0) return 0;

  const link = (alert: Alert) => `${env.PUBLIC_ORIGIN}${alert.path}`;
  try {
    await sendEmail(env, {
      to: env.ADMIN_EMAIL,
      subject: `Babillard: ${alerts.length === 1 ? alerts[0]!.text.split(":")[0] : `${alerts.length} error alerts`}`,
      text: `${alerts.map((alert) => `${alert.text}\n${link(alert)}`).join("\n\n")}\n`,
      html: `<ul>${alerts.map((alert) => `<li><a href="${escape(link(alert))}">${escape(alert.text)}</a></li>`).join("")}</ul>`,
    });
  } catch (error) {
    await db.delete(schema.adminAlerts).where(inArray(schema.adminAlerts.key, [...claimed]));
    throw error;
  }
  return alerts.length;
}
