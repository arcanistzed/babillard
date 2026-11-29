import type { Context } from "hono";
import { sql } from "drizzle-orm";
import { schema, type Db } from "../db";
import { URGENT_REASONS } from "./moderation";
import { newId, sha256Hex } from "./tokens";

/**
 * First-party usage numbers for the admin dashboard. Nothing here leaves our database: no third-party
 * analytics, no advertising IDs, no IP addresses, and never message contents.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
/** How long daily_activity rows are kept. The policy promises this number. */
export const ACTIVITY_RETENTION_DAYS = 400;

/** The UTC day of a timestamp, as YYYY-MM-DD. */
export function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(day: string, days: number): string {
  return dayOf(dayStart(day) + days * DAY_MS);
}

export function dayStart(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

// ---------------------------------------------------------------------------
// Writes made while the app is used

const PLATFORMS = new Set(["android", "ios", "web"]);
const VERSION = /^[0-9A-Za-z.+-]{1,20}$/;

/** What the app says about itself in its headers. Anything unexpected is dropped rather than stored. */
export function clientInfo(c: Context): { platform: string; appVersion: string } {
  const platform = c.req.header("x-platform")?.toLowerCase() ?? "";
  const appVersion = c.req.header("x-app-version") ?? "";
  return { platform: PLATFORMS.has(platform) ? platform : "", appVersion: VERSION.test(appVersion) ? appVersion : "" };
}

/** Marks someone active today. The caller runs it at most once a day per person, with the lastActiveAt update. */
export function activityStatement(db: Db, userId: string, day: string, info: { platform: string; appVersion: string }) {
  return db
    .insert(schema.dailyActivity)
    .values({ day, userId, ...info })
    .onConflictDoUpdate({ target: [schema.dailyActivity.day, schema.dailyActivity.userId], set: info });
}

export type CounterMetric = "messages" | "accounts_deleted";

/** Adds one to today's total, for things the database can't count afterwards. Goes in a batch that is already running. */
export function counterStatement(db: Db, metric: CounterMetric, now = Date.now()) {
  return db
    .insert(schema.dailyCounters)
    .values({ day: dayOf(now), metric, value: 1 })
    .onConflictDoUpdate({ target: [schema.dailyCounters.day, schema.dailyCounters.metric], set: { value: sql`${schema.dailyCounters.value} + 1` } });
}

// ---------------------------------------------------------------------------
// Errors

/** The first line of a stack trace that names code, without line and column numbers, which change with every build. */
function topFrame(stack: string): string {
  const frame = stack.split("\n").find((line) => /^\s*at\s/.test(line) || /@/.test(line)) ?? "";
  return frame
    .replace(/:\d+(:\d+)?/g, "")
    .replace(/\d+/g, "0")
    .trim();
}

/** Groups reports of the same error: numbers in the message (IDs, counts) don't split a group, and neither do new builds. */
export async function errorFingerprint(message: string, stack: string): Promise<string> {
  const normalized = message
    .replace(/0x[0-9a-f]+/gi, "0x")
    .replace(/\d+/g, "0")
    .slice(0, 300);
  return (await sha256Hex(`${normalized}\n${topFrame(stack)}`)).slice(0, 16);
}

/** A path with anything that looks like an ID replaced, for errors raised before a route matched. */
function maskPath(path: string): string {
  return path
    .split("/")
    .map((part) => (part.length >= 8 && /\d/.test(part) ? ":id" : part))
    .join("/")
    .slice(0, 200);
}

/** Records an unexpected API error. It never throws, since it runs while handling one. */
export async function recordServerError(db: Db, request: { method: string; routePath: string; path: string }, error: unknown): Promise<void> {
  try {
    const { message, stack } = error instanceof Error ? { message: error.message || error.name, stack: error.stack ?? "" } : { message: String(error), stack: "" };
    const route = request.routePath && request.routePath !== "/*" ? request.routePath : maskPath(request.path);
    await db.insert(schema.serverErrors).values({
      id: newId(),
      method: request.method.slice(0, 10),
      route: route.slice(0, 200),
      message: message.slice(0, 500),
      stack: stack.slice(0, 4000),
      fingerprint: await errorFingerprint(message, stack),
      createdAt: Date.now(),
    });
  } catch (failure) {
    console.error(JSON.stringify({ event: "server_error_not_recorded", error: String(failure) }));
  }
}

// ---------------------------------------------------------------------------
// Daily totals

/** Everything counted per day. Totals from daily_counters are added beside these. */
export const DAILY_METRICS = [
  "signups",
  "onboarded",
  "active",
  "topic_swipes",
  "topic_joins",
  "people_swipes",
  "people_likes",
  "matches",
  "groups",
  "meetups_proposed",
  "meetups_confirmed",
  "meetups_attended",
  "reports",
  "blocks",
  "crashes",
  "server_errors",
  "messages",
  "accounts_deleted",
] as const;
export type DailyMetric = (typeof DAILY_METRICS)[number];
export type DayTotals = Record<DailyMetric, number>;

const emptyDay = (): DayTotals => Object.fromEntries(DAILY_METRICS.map((metric) => [metric, 0])) as DayTotals;

/** Marks a day the sweep has rolled up, so the dashboard knows which days it must count live. */
const ROLLED = "_rolled";

const byDay = (column: string) => `strftime('%Y-%m-%d', ${column} / 1000, 'unixepoch')`;

/**
 * One grouped query per table, each bounded by an indexed timestamp range, all in a single round trip.
 * Meetups count on the day they start, since confirmation and attendance aren't timestamped.
 */
const DERIVED_QUERIES: string[] = [
  `SELECT ${byDay("created_at")} AS day, count(*) AS signups FROM users WHERE created_at >= ?1 AND created_at < ?2 GROUP BY day`,
  `SELECT ${byDay("onboarded_at")} AS day, count(*) AS onboarded FROM users WHERE onboarded_at >= ?1 AND onboarded_at < ?2 GROUP BY day`,
  `SELECT day, count(*) AS active FROM daily_activity WHERE day >= ?1 AND day < ?2 GROUP BY day`,
  `SELECT ${byDay("created_at")} AS day, count(*) AS topic_swipes, sum(direction = 'right') AS topic_joins FROM topic_swipes WHERE created_at >= ?1 AND created_at < ?2 GROUP BY day`,
  `SELECT ${byDay("created_at")} AS day, count(*) AS people_swipes, sum(direction = 'right') AS people_likes FROM people_swipes WHERE created_at >= ?1 AND created_at < ?2 GROUP BY day`,
  `SELECT ${byDay("created_at")} AS day, count(*) AS matches FROM matches WHERE created_at >= ?1 AND created_at < ?2 GROUP BY day`,
  `SELECT ${byDay("created_at")} AS day, count(*) AS groups FROM conversations WHERE kind = 'group' AND created_at >= ?1 AND created_at < ?2 GROUP BY day`,
  `SELECT ${byDay("created_at")} AS day, count(*) AS meetups_proposed FROM meetups WHERE created_at >= ?1 AND created_at < ?2 GROUP BY day`,
  `SELECT ${byDay("starts_at")} AS day, count(*) AS meetups_confirmed FROM meetups WHERE starts_at >= ?1 AND starts_at < ?2 AND state IN ('confirmed', 'done') GROUP BY day`,
  `SELECT ${byDay("m.starts_at")} AS day, count(DISTINCT m.id) AS meetups_attended FROM meetups m JOIN meetup_responses r ON r.meetup_id = m.id AND r.did_meet = 1 WHERE m.starts_at >= ?1 AND m.starts_at < ?2 GROUP BY day`,
  `SELECT ${byDay("created_at")} AS day, count(*) AS reports FROM reports WHERE created_at >= ?1 AND created_at < ?2 GROUP BY day`,
  `SELECT ${byDay("created_at")} AS day, count(*) AS blocks FROM blocks WHERE created_at >= ?1 AND created_at < ?2 GROUP BY day`,
  `SELECT ${byDay("created_at")} AS day, count(*) AS crashes FROM client_errors WHERE created_at >= ?1 AND created_at < ?2 GROUP BY day`,
  `SELECT ${byDay("created_at")} AS day, count(*) AS server_errors FROM server_errors WHERE created_at >= ?1 AND created_at < ?2 GROUP BY day`,
];

/** Counts every metric worked out from other tables, for the days from `from` up to but not including `to`. */
export async function countDerived(d1: D1Database, from: string, to: string): Promise<Map<string, Partial<DayTotals>>> {
  const results = await d1.batch<Record<string, string | number>>(DERIVED_QUERIES.map((query) => d1.prepare(query).bind(...(query.includes("FROM daily_activity") ? [from, to] : [dayStart(from), dayStart(to)]))));
  const days = new Map<string, Partial<DayTotals>>();
  for (const { results: rows } of results) {
    for (const { day, ...values } of rows) {
      const totals = days.get(String(day)) ?? {};
      for (const [metric, value] of Object.entries(values)) totals[metric as DailyMetric] = Number(value ?? 0);
      days.set(String(day), totals);
    }
  }
  return days;
}

/**
 * Rolls finished days up into daily_metrics. Runs on every sweep but does work once a day: it redoes the last
 * week each time, since people say whether a meetup happened a few days after it. A new database fills in
 * 120 days per sweep, back to the first signup or the retention limit.
 */
export async function rollUpDailyMetrics(env: Env, db: Db, now: number): Promise<number> {
  const today = dayOf(now);
  const yesterday = addDays(today, -1);
  const [latest] = await db
    .select({ day: sql<string | null>`max(${schema.dailyMetrics.day})` })
    .from(schema.dailyMetrics)
    .where(sql`${schema.dailyMetrics.metric} = ${ROLLED}`);
  if (latest?.day && latest.day >= yesterday) return 0;

  let from: string;
  if (latest?.day) {
    const nextDay = addDays(latest.day, 1);
    const lastWeek = addDays(today, -7);
    from = nextDay < lastWeek ? nextDay : lastWeek;
  } else {
    const [[firstSignup], [firstActive]] = await Promise.all([
      db.select({ at: sql<number | null>`min(${schema.users.createdAt})` }).from(schema.users),
      db.select({ day: sql<string | null>`min(${schema.dailyActivity.day})` }).from(schema.dailyActivity),
    ]);
    const signupDay = dayOf(firstSignup?.at ?? now);
    const earliest = firstActive?.day && firstActive.day < signupDay ? firstActive.day : signupDay;
    const limit = addDays(today, -ACTIVITY_RETENTION_DAYS);
    from = earliest > limit ? earliest : limit;
  }
  const chunkEnd = addDays(from, 120);
  const to = chunkEnd < today ? chunkEnd : today;
  if (from >= to) return 0;

  const derived = await countDerived(env.DB, from, to);
  const rows: { d: string; m: string; v: number }[] = [];
  for (let day = from; day < to; day = addDays(day, 1)) {
    rows.push({ d: day, m: ROLLED, v: 1 });
    for (const [metric, value] of Object.entries(derived.get(day) ?? {})) if (value) rows.push({ d: day, m: metric, v: value });
  }
  // One statement for all the rows, since D1 limits bound parameters per statement.
  await env.DB.batch([
    env.DB.prepare("DELETE FROM daily_metrics WHERE day >= ?1 AND day < ?2").bind(from, to),
    env.DB.prepare("INSERT INTO daily_metrics (day, metric, value) SELECT json_extract(value, '$.d'), json_extract(value, '$.m'), json_extract(value, '$.v') FROM json_each(?1)").bind(JSON.stringify(rows)),
  ]);
  return rows.length;
}

/** Every day from `from` through `to`, each with all its totals: rolled-up days from daily_metrics, the rest counted now. */
export async function dailySeries(env: Env, from: string, to: string): Promise<({ day: string } & DayTotals)[]> {
  const end = addDays(to, 1);
  const [rolled, counters] = await env.DB.batch<{ day: string; metric: string; value: number }>([
    env.DB.prepare("SELECT day, metric, value FROM daily_metrics WHERE day >= ?1 AND day < ?2").bind(from, end),
    env.DB.prepare("SELECT day, metric, value FROM daily_counters WHERE day >= ?1 AND day < ?2").bind(from, end),
  ]);
  const days = new Map<string, DayTotals>();
  const rolledDays = new Set<string>();
  for (let day = from; day < end; day = addDays(day, 1)) days.set(day, emptyDay());
  for (const row of rolled!.results) {
    if (row.metric === ROLLED) rolledDays.add(row.day);
    else if (days.has(row.day) && (DAILY_METRICS as readonly string[]).includes(row.metric)) days.get(row.day)![row.metric as DailyMetric] = row.value;
  }
  // Usually just today. More when the sweep hasn't caught up, such as right after this ships.
  let firstMissing: string | null = null;
  for (let day = from; day < end; day = addDays(day, 1)) {
    if (!rolledDays.has(day)) {
      firstMissing = day;
      break;
    }
  }
  if (firstMissing) {
    const live = await countDerived(env.DB, firstMissing, end);
    for (let day = firstMissing; day < end; day = addDays(day, 1)) days.set(day, { ...emptyDay(), ...live.get(day) });
  }
  for (const row of counters!.results) {
    if (days.has(row.day) && (row.metric === "messages" || row.metric === "accounts_deleted")) days.get(row.day)![row.metric] = row.value;
  }
  return [...days].map(([day, totals]) => ({ day, ...totals }));
}

// ---------------------------------------------------------------------------
// The overview

export const RANGES = [30, 90, 365] as const;
export type Range = (typeof RANGES)[number];

export function parseRange(value: string | undefined): Range {
  const days = Number(value);
  return (RANGES as readonly number[]).includes(days) ? (days as Range) : 30;
}

export interface Overview {
  generatedAt: string;
  range: { days: Range; from: string; to: string };
  users: {
    active: number;
    onboarded: number;
    dau: number;
    wau: number;
    mau: number;
    signups: { today: number; last7: number; last30: number };
    /** The same counts for the period just before, to compare with: days 8–14 and 31–60 back. */
    previous: { wau: number; mau: number; signups7: number; signups30: number };
    pushTokens: number;
    openReports: number;
  };
  /** Things a moderator should look at, all zero on a quiet day. */
  attention: { urgentReports: number; openReports: number; pendingTopics: number; newCrashes: number; serverErrors24h: number };
  /** Cities by people set up there, with how many of them used the app in the last 7 days. */
  cities: { name: string; people: number; active7: number }[];
  versions: { appVersion: string; people: number }[];
  platforms: { platform: string; people: number }[];
  daily: ({ day: string } & DayTotals)[];
  totals: DayTotals;
  /** Signup weeks, oldest first. `rates[k]` is the percentage active k weeks after the signup week, or null for weeks still to come. */
  retention: { week: string; size: number; rates: (number | null)[] }[];
  funnel: { step: string; people: number }[];
  topTopics: { id: string; title: string; joins: number }[];
  crashes: ErrorGroup[];
  serverErrors: ErrorGroup[];
}

export interface ErrorGroup {
  fingerprint: string;
  message: string;
  count: number;
  lastSeen: number;
  firstSeen: number;
  versions: string;
  fatal?: boolean;
  route?: string;
}

const RETENTION_WEEKS = 8;
const ERROR_WINDOW_MS = 30 * DAY_MS;

/** The Monday starting the UTC week of a day. */
function weekStart(day: string): string {
  const weekday = (new Date(dayStart(day)).getUTCDay() + 6) % 7;
  return addDays(day, -weekday);
}

const num = (value: unknown) => Number(value ?? 0);

/** The client_errors key for crashes reported before fingerprints existed. */
export const LEGACY_FINGERPRINT = "legacy";

export async function loadOverview(env: Env, range: Range, now = Date.now()): Promise<Overview> {
  const d1 = env.DB;
  const today = dayOf(now);
  const from = addDays(today, -(range - 1));
  const startOfToday = dayStart(today);
  const cohortStartDay = addDays(weekStart(today), -7 * (RETENTION_WEEKS - 1));
  const cohortStart = dayStart(cohortStartDay);
  const errorsSince = now - ERROR_WINDOW_MS;

  const statements = [
    d1.prepare("SELECT count(*) AS active, sum(onboarded_at IS NOT NULL) AS onboarded FROM users WHERE status = 'active'"),
    d1.prepare(
      `SELECT sum(day = ?1) AS dau, count(DISTINCT CASE WHEN day >= ?2 THEN user_id END) AS wau, count(DISTINCT CASE WHEN day >= ?3 THEN user_id END) AS mau,
         count(DISTINCT CASE WHEN day >= ?4 AND day < ?2 THEN user_id END) AS wauPrev, count(DISTINCT CASE WHEN day < ?3 THEN user_id END) AS mauPrev
       FROM daily_activity WHERE day >= ?5`,
    ).bind(today, addDays(today, -6), addDays(today, -29), addDays(today, -13), addDays(today, -59)),
    d1.prepare(
      `SELECT sum(created_at >= ?1) AS today, sum(created_at >= ?2) AS last7, sum(created_at >= ?3) AS last30,
         sum(created_at >= ?4 AND created_at < ?2) AS prev7, sum(created_at < ?3) AS prev30
       FROM users WHERE created_at >= ?5`,
    ).bind(startOfToday, startOfToday - 6 * DAY_MS, startOfToday - 29 * DAY_MS, startOfToday - 13 * DAY_MS, startOfToday - 59 * DAY_MS),
    d1.prepare(
      `SELECT (SELECT count(*) FROM push_tokens) AS pushTokens,
         (SELECT count(*) FROM reports WHERE resolved_at IS NULL) AS openReports,
         (SELECT count(*) FROM reports WHERE resolved_at IS NULL AND reason IN (${URGENT_REASONS.map((reason) => `'${reason}'`).join(", ")})) AS urgentReports,
         (SELECT count(*) FROM topics WHERE status = 'pending') AS pendingTopics,
         (SELECT count(*) FROM server_errors WHERE created_at >= ?1) AS serverErrors24h,
         (SELECT count(*) FROM (SELECT 1 FROM client_errors WHERE created_at >= ?2 GROUP BY fingerprint HAVING min(created_at) >= ?1)) AS newCrashes`,
    ).bind(now - DAY_MS, errorsSince),
    d1.prepare(
      `SELECT coalesce(l.name, 'Unknown') AS name, count(*) AS people,
         sum(EXISTS (SELECT 1 FROM daily_activity a WHERE a.user_id = u.id AND a.day >= ?1)) AS active7
       FROM users u LEFT JOIN localities l ON l.id = u.city_id WHERE u.status = 'active' AND u.onboarded_at IS NOT NULL GROUP BY u.city_id ORDER BY people DESC LIMIT 10`,
    ).bind(addDays(today, -6)),
    d1.prepare("SELECT app_version AS appVersion, count(DISTINCT user_id) AS people FROM daily_activity WHERE day >= ?1 GROUP BY app_version ORDER BY people DESC LIMIT 12").bind(
      addDays(today, -6),
    ),
    d1.prepare("SELECT platform, count(DISTINCT user_id) AS people FROM daily_activity WHERE day >= ?1 GROUP BY platform ORDER BY people DESC").bind(addDays(today, -6)),
    d1.prepare("SELECT CAST((created_at - ?1) / ?2 AS INTEGER) AS cohort, count(*) AS size FROM users WHERE created_at >= ?1 AND status != 'deleted' GROUP BY cohort").bind(cohortStart, WEEK_MS),
    d1.prepare(
      `SELECT CAST((u.created_at - ?1) / ?2 AS INTEGER) AS cohort, CAST(julianday(a.day) - julianday(?3) AS INTEGER) / 7 AS week, count(DISTINCT a.user_id) AS active
       FROM users u JOIN daily_activity a ON a.user_id = u.id AND a.day >= ?3
       WHERE u.created_at >= ?1 AND u.status != 'deleted' GROUP BY cohort, week`,
    ).bind(cohortStart, WEEK_MS, cohortStartDay),
    // Accounts deleted since have lost their swipes and chats, so they'd only drag every later step down.
    d1.prepare(
      `SELECT count(*) AS signedUp,
         sum(u.onboarded_at IS NOT NULL) AS onboarded,
         sum(EXISTS (SELECT 1 FROM topic_swipes s WHERE s.user_id = u.id AND s.direction = 'right')) AS joinedTopic,
         sum(EXISTS (SELECT 1 FROM conversation_members m WHERE m.user_id = u.id)) AS connected,
         sum(EXISTS (SELECT 1 FROM conversation_members m JOIN conversations c ON c.id = m.conversation_id WHERE m.user_id = u.id AND c.last_user_message_at IS NOT NULL)) AS chatted,
         sum(u.id IN (SELECT user_id FROM meetup_responses WHERE did_meet = 1)) AS met
       FROM users u WHERE u.created_at >= ?1 AND u.status != 'deleted'`,
    ).bind(dayStart(from)),
    d1.prepare(
      "SELECT s.topic_id AS id, t.title AS title, count(*) AS joins FROM topic_swipes s JOIN topics t ON t.id = s.topic_id WHERE s.created_at >= ?1 AND s.direction = 'right' GROUP BY s.topic_id ORDER BY joins DESC LIMIT 10",
    ).bind(dayStart(from)),
    d1.prepare(
      `SELECT CASE WHEN fingerprint = '' THEN '${LEGACY_FINGERPRINT}' ELSE fingerprint END AS fingerprint, max(message) AS message, count(*) AS count, max(created_at) AS lastSeen, min(created_at) AS firstSeen,
         group_concat(DISTINCT nullif(app_version, '')) AS versions, max(fatal) AS fatal
       FROM client_errors WHERE created_at >= ?1 GROUP BY 1 ORDER BY count DESC, lastSeen DESC LIMIT 10`,
    ).bind(errorsSince),
    d1.prepare(
      `SELECT fingerprint, max(message) AS message, count(*) AS count, max(created_at) AS lastSeen, min(created_at) AS firstSeen, group_concat(DISTINCT route) AS route, '' AS versions
       FROM server_errors WHERE created_at >= ?1 GROUP BY fingerprint ORDER BY count DESC, lastSeen DESC LIMIT 10`,
    ).bind(errorsSince),
  ];
  const [results, daily] = await Promise.all([d1.batch<Record<string, unknown>>(statements), dailySeries(env, from, today)]);
  const rows = results.map((result) => result.results);
  const [userRow] = rows[0]!;
  const [activityRow] = rows[1]!;
  const [signupRow] = rows[2]!;
  const [healthRow] = rows[3]!;
  const [funnelRow] = rows[9]!;

  const sizes = new Map(rows[7]!.map((row) => [num(row.cohort), num(row.size)]));
  const activeIn = new Map(rows[8]!.map((row) => [`${num(row.cohort)}:${num(row.week)}`, num(row.active)]));
  const currentWeek = RETENTION_WEEKS - 1;
  const retention = Array.from({ length: RETENTION_WEEKS }, (_, cohort) => {
    const size = sizes.get(cohort) ?? 0;
    return {
      week: addDays(cohortStartDay, cohort * 7),
      size,
      rates: Array.from({ length: RETENTION_WEEKS - cohort }, (_, later) =>
        cohort + later > currentWeek || size === 0 ? null : Math.round((100 * (activeIn.get(`${cohort}:${cohort + later}`) ?? 0)) / size),
      ),
    };
  });

  const totals = emptyDay();
  for (const day of daily) for (const metric of DAILY_METRICS) totals[metric] += day[metric];

  const errorGroup = (row: Record<string, unknown>): ErrorGroup => ({
    fingerprint: String(row.fingerprint),
    message: String(row.message ?? ""),
    count: num(row.count),
    lastSeen: num(row.lastSeen),
    firstSeen: num(row.firstSeen),
    versions: String(row.versions ?? ""),
    ...(row.fatal !== undefined ? { fatal: num(row.fatal) === 1 } : {}),
    ...(row.route !== undefined ? { route: String(row.route ?? "") } : {}),
  });

  return {
    generatedAt: new Date(now).toISOString(),
    range: { days: range, from, to: today },
    users: {
      active: num(userRow?.active),
      onboarded: num(userRow?.onboarded),
      dau: num(activityRow?.dau),
      wau: num(activityRow?.wau),
      mau: num(activityRow?.mau),
      signups: { today: num(signupRow?.today), last7: num(signupRow?.last7), last30: num(signupRow?.last30) },
      previous: { wau: num(activityRow?.wauPrev), mau: num(activityRow?.mauPrev), signups7: num(signupRow?.prev7), signups30: num(signupRow?.prev30) },
      pushTokens: num(healthRow?.pushTokens),
      openReports: num(healthRow?.openReports),
    },
    attention: {
      urgentReports: num(healthRow?.urgentReports),
      openReports: num(healthRow?.openReports),
      pendingTopics: num(healthRow?.pendingTopics),
      newCrashes: num(healthRow?.newCrashes),
      serverErrors24h: num(healthRow?.serverErrors24h),
    },
    cities: rows[4]!.map((row) => ({ name: String(row.name), people: num(row.people), active7: num(row.active7) })),
    versions: rows[5]!.map((row) => ({ appVersion: String(row.appVersion ?? ""), people: num(row.people) })),
    platforms: rows[6]!.map((row) => ({ platform: String(row.platform ?? ""), people: num(row.people) })),
    daily,
    totals,
    retention,
    funnel: [
      { step: "Signed up", people: num(funnelRow?.signedUp) },
      { step: "Finished setting up", people: num(funnelRow?.onboarded) },
      { step: "Joined a topic", people: num(funnelRow?.joinedTopic) },
      { step: "In a match or group", people: num(funnelRow?.connected) },
      { step: "In a chat where people wrote", people: num(funnelRow?.chatted) },
      { step: "Met in person", people: num(funnelRow?.met) },
    ],
    topTopics: rows[10]!.map((row) => ({ id: String(row.id), title: String(row.title), joins: num(row.joins) })),
    crashes: rows[11]!.map(errorGroup),
    serverErrors: rows[12]!.map(errorGroup),
  };
}
