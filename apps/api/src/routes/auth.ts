import { authStartSchema, authVerifySchema, institutionDomain } from "@babillard/shared";
import { requestLanguage } from "../lib/language";
import { and, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { html } from "hono/html";
import { getDb, schema } from "../db";
import { inheritBlocks } from "../lib/blocks";
import { isDevMode } from "../lib/config";
import { page } from "../lib/page";
import { sendLoginEmail } from "../lib/email";
import { activityStatement, clientInfo, dayOf } from "../lib/metrics";
import { fail, parseJson } from "../lib/http";
import { hmacHex, newId, randomCode, randomToken, safeEqual, sha256Hex } from "../lib/tokens";
import { closeSessionSockets } from "../lib/sockets";
import { requireAuth } from "../middleware";
import type { AppEnv } from "../types";
import { loadMe } from "./me";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const LINK_TTL_MS = 15 * 60 * 1000;
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_LINKS_PER_WINDOW = 3;
const MAX_CODE_ATTEMPTS = 5;
/** Wrong codes for one address over a day, across all its links. After that only the emailed link signs in. */
const MAX_DAILY_CODE_FAILURES = 20;
/** Links one network can ask for in an hour, so it can't use up LOGIN_EMAIL_HOURLY_CAP for everyone. */
const MAX_LINKS_PER_NETWORK_HOUR = 20;

const auth = new Hono<AppEnv>();

function codeHash(secret: string, email: string, code: string): Promise<string> {
  return hmacHex(secret, `${email}:${code}`);
}

/** IPv6 gives one connection a whole /64, so the hourly cap counts that, not each address in it. */
function network(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).join(":")}::/64`;
}

/** Slows one network hammering sign-in. Dev mode and the seed script sign in many people at once. */
const limitByIp = (binding: "SIGN_IN_START_LIMIT" | "SIGN_IN_VERIFY_LIMIT") =>
  createMiddleware<AppEnv>(async (c, next) => {
    if (!isDevMode(c.env)) {
      const key = c.req.header("cf-connecting-ip") ?? "unknown";
      const { success } = await c.env[binding].limit({ key });
      if (!success) throw fail(429, "too_many_attempts");
    }
    await next();
  });

auth.post("/start", limitByIp("SIGN_IN_START_LIMIT"), async (c) => {
  const { email, verifierHash } = await parseJson(c, authStartSchema);
  const db = getDb(c.env);
  const now = Date.now();

  const [recent] = await db
    .select({ count: sql<number>`count(*)` })
    .from(schema.magicLinks)
    .where(and(eq(schema.magicLinks.email, email), gt(schema.magicLinks.createdAt, now - LINK_TTL_MS)));
  // Answering the same way keeps this from becoming a way to probe or flood an address.
  if (!isDevMode(c.env) && (recent?.count ?? 0) >= MAX_LINKS_PER_WINDOW) return c.json({ ok: true });

  // The rate limit above only covers a minute. This keeps one network from taking the whole hourly cap below.
  const ipHash = await hmacHex(c.env.AUTH_SECRET, `network:${network(c.req.header("cf-connecting-ip") ?? "unknown")}`);
  if (!isDevMode(c.env)) {
    const [fromNetwork] = await db
      .select({ count: sql<number>`count(*)` })
      .from(schema.magicLinks)
      .where(and(eq(schema.magicLinks.ipHash, ipHash), gt(schema.magicLinks.createdAt, now - HOUR)));
    if ((fromNetwork?.count ?? 0) >= MAX_LINKS_PER_NETWORK_HOUR) throw fail(429, "too_many_attempts");
  }

  // The last line of defence if someone spreads requests across many networks: it protects the bill and sender reputation.
  if (!isDevMode(c.env)) {
    const [hour] = await db.select({ count: sql<number>`count(*)` }).from(schema.magicLinks).where(gt(schema.magicLinks.createdAt, now - HOUR));
    if ((hour?.count ?? 0) >= Number(c.env.LOGIN_EMAIL_HOURLY_CAP)) {
      console.error(JSON.stringify({ event: "login_email_cap_reached", cap: c.env.LOGIN_EMAIL_HOURLY_CAP }));
      throw fail(503, "email_unavailable");
    }
  }

  const token = randomToken();
  const code = randomCode();
  await db.insert(schema.magicLinks).values({
    id: newId(),
    email,
    tokenHash: await sha256Hex(token),
    codeHash: await codeHash(c.env.AUTH_SECRET, email, code),
    expiresAt: now + LINK_TTL_MS,
    createdAt: now,
    ipHash,
    verifierHash: verifierHash ?? null,
  });

  if (isDevMode(c.env)) return c.json({ ok: true, devCode: code, devToken: token });

  try {
    await sendLoginEmail(c.env, email, code, `${c.env.PUBLIC_ORIGIN}/auth/link?token=${encodeURIComponent(token)}`, requestLanguage(c));
  } catch (error) {
    console.error(JSON.stringify({ event: "login_email_failed", error: String(error) }));
    throw fail(503, "email_unavailable");
  }
  return c.json({ ok: true });
});

auth.post("/verify", limitByIp("SIGN_IN_VERIFY_LIMIT"), async (c) => {
  const input = await parseJson(c, authVerifySchema);
  const db = getDb(c.env);
  const now = Date.now();
  const links = schema.magicLinks;

  let linkId: string | null = null;
  let email: string | null = null;

  if ("token" in input) {
    const [link] = await db
      .select()
      .from(links)
      .where(and(eq(links.tokenHash, await sha256Hex(input.token)), isNull(links.usedAt), gt(links.expiresAt, now)));
    if (link) {
      // A link asked for by a current app only works on the phone that asked, with its secret. That stops
      // someone sending their own link to another person's phone to sign it into their account. A secret
      // offered for a link without one means the link was asked for elsewhere, so that's refused too. Either
      // way the app asks for the emailed code instead, which only the address's owner has.
      const verified = link.verifierHash ? !!input.verifier && safeEqual(link.verifierHash, await sha256Hex(input.verifier)) : !input.verifier;
      if (!verified) throw fail(401, "use_code");
      [linkId, email] = [link.id, link.email];
    }
  } else {
    const [link] = await db
      .select({ id: links.id, codeHash: links.codeHash })
      .from(links)
      .where(and(eq(links.email, input.email), isNull(links.usedAt), gt(links.expiresAt, now)))
      .orderBy(desc(links.createdAt))
      .limit(1);
    if (link) {
      // Counts the guess before checking it, in one statement, so guesses sent at once can't slip past either limit.
      const counted = await db
        .update(links)
        .set({ attempts: sql`${links.attempts} + 1` })
        .where(
          and(
            eq(links.id, link.id),
            isNull(links.usedAt),
            lt(links.attempts, MAX_CODE_ATTEMPTS),
            sql`(SELECT coalesce(sum(m.attempts), 0) FROM magic_links m WHERE m.email = ${input.email} AND m.created_at > ${now - DAY}) < ${MAX_DAILY_CODE_FAILURES}`,
          ),
        )
        .returning({ id: links.id });
      if (counted.length === 0) {
        // Says so when it's the daily limit, so the person knows to tap the link instead of asking for codes that won't work.
        const [today] = await db
          .select({ failures: sql<number>`coalesce(sum(${links.attempts}), 0)` })
          .from(links)
          .where(and(eq(links.email, input.email), gt(links.createdAt, now - DAY)));
        if ((today?.failures ?? 0) >= MAX_DAILY_CODE_FAILURES) throw fail(401, "use_link");
      } else if (safeEqual(link.codeHash, await codeHash(c.env.AUTH_SECRET, input.email, input.code))) {
        [linkId, email] = [link.id, input.email];
      }
    }
  }
  if (!linkId || !email) throw fail(401, "invalid_or_expired");

  // A right code takes its guess back, so `attempts` only counts wrong ones.
  const claimed = await db
    .update(links)
    .set({ usedAt: now, ...("code" in input ? { attempts: sql`${links.attempts} - 1` } : {}) })
    .where(and(eq(links.id, linkId), isNull(links.usedAt)))
    .returning({ id: links.id });
  if (claimed.length === 0) throw fail(401, "invalid_or_expired");

  const domain = institutionDomain(email);
  await db
    .insert(schema.users)
    .values({ id: newId(), email, verifiedInstitution: domain !== null, institutionDomain: domain, createdAt: now, lastActiveAt: now })
    .onConflictDoNothing();
  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  if (!user) throw fail(500, "user_missing");
  if (user.status !== "active") throw fail(403, "account_unavailable");
  // Someone others blocked who deleted their account and came back stays blocked by them.
  // Checked on every sign-in, so a first attempt cut short still gets finished.
  await inheritBlocks(db, c.env.AUTH_SECRET, email, user.id);

  const token = randomToken();
  // Signing in counts as being active today. Sign-up sets lastActiveAt, so the auth middleware wouldn't count a new account's first day.
  await db.batch([
    db.insert(schema.sessions).values({ id: await sha256Hex(token), userId: user.id, expiresAt: now + SESSION_TTL_MS }),
    activityStatement(db, user.id, dayOf(now), clientInfo(c)),
  ]);
  return c.json({ token, me: await loadMe(c.env, user) });
});

/**
 * Ends this session, stops pushes to the phone that used it, and closes the chat sockets it opened.
 * The app removes its push token first too, but it may be offline, so the server does it as well.
 */
auth.post("/logout", requireAuth, async (c) => {
  const db = getDb(c.env);
  const sessionId = c.get("sessionId");
  await db.batch([db.delete(schema.sessions).where(eq(schema.sessions.id, sessionId)), db.delete(schema.pushTokens).where(eq(schema.pushTokens.sessionId, sessionId))]);
  c.executionCtx.waitUntil(closeSessionSockets(c.env, db, c.get("user").id, [sessionId]));
  return c.json({ ok: true });
});

/**
 * Where the emailed Universal Link lands if the app does not intercept it.
 * It only renders a page: signing in takes a POST from the app, so a mail
 * scanner that fetches this URL cannot use up the token.
 */
auth.get("/link", (c) => {
  const token = c.req.query("token") ?? "";
  const fr = requestLanguage(c) === "fr";
  return c.html(
    page(
      fr ? "Connexion" : "Sign in",
      html`<h1>${fr ? "Ouvrir Babillard" : "Open Babillard"}</h1>
        <p><a class="button" href="babillard://auth/link?token=${encodeURIComponent(token)}">${fr ? "Ouvrir l'application" : "Open the app"}</a></p>
        <p class="muted">${fr ? "Vous lisez ceci sur un autre appareil? Entrez plutôt dans l'application le code à six chiffres reçu par courriel." : "Reading this on another device? Type the six-digit code from your email into the app instead."}</p>`,
      fr ? "fr" : "en",
      { hidden: true },
    ),
  );
});

export default auth;
