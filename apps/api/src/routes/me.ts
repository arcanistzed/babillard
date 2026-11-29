import { ageOn, deviceKeySchema, isAdult, LEGAL_VERSION, locationSchema, onboardingSchema, profileSaveSchema, pushTokenSchema, type Locality, type Me } from "@babillard/shared";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { getDb, schema } from "../db";
import { deleteAccount } from "../lib/accounts";
import { avatarUrl } from "../lib/config";
import { fail, parseJson } from "../lib/http";
import { newId } from "../lib/tokens";
import { requireAuth } from "../middleware";
import { continueCohortMove, MOVE_TOPICS_PER_REQUEST, startCohortMove } from "../lib/cohortMoves";
import type { AppEnv, UserRow } from "../types";

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

/** Confirms the city exists and the campus belongs to it. */
async function requireLocation(db: ReturnType<typeof getDb>, cityId: string, campusId: string | null) {
  const [city] = await db.select().from(schema.localities).where(and(eq(schema.localities.id, cityId), eq(schema.localities.kind, "city")));
  if (!city) throw fail(400, "unknown_city");
  if (campusId) {
    const [campus] = await db
      .select()
      .from(schema.localities)
      .where(and(eq(schema.localities.id, campusId), eq(schema.localities.kind, "campus"), eq(schema.localities.parentId, city.id)));
    if (!campus) throw fail(400, "unknown_campus");
  }
  return city;
}

export async function loadMe(env: Env, user: UserRow): Promise<Me> {
  const [profile] = await getDb(env).select().from(schema.profiles).where(eq(schema.profiles.userId, user.id));
  return {
    id: user.id,
    email: user.email,
    verifiedInstitution: user.verifiedInstitution,
    institutionDomain: user.institutionDomain,
    onboarded: user.onboardedAt !== null,
    termsAccepted: user.termsVersion === LEGAL_VERSION,
    cityId: user.cityId,
    campusId: user.campusId,
    age: user.dob ? ageOn(user.dob) : null,
    profile: profile
      ? {
          displayName: profile.displayName,
          bio: profile.bio,
          role: profile.role,
          fields: profile.fields,
          lookingFor: profile.lookingFor,
          avatarUrl: avatarUrl(env, profile.avatarKey),
          ageMin: profile.ageMin,
          ageMax: profile.ageMax,
          groupSize: profile.groupSize,
        }
      : null,
  };
}

function imageExtension(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  const text = String.fromCharCode(...bytes.slice(0, 12));
  if (text.startsWith("RIFF") && text.slice(8) === "WEBP") return "webp";
  return null;
}

const CONTENT_TYPES: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

const me = new Hono<AppEnv>();
me.use("*", requireAuth);

me.get("/", async (c) => c.json(await loadMe(c.env, c.get("user"))));

const MAX_DEVICES_PER_PERSON = 5;

/** Called by each phone with its public key. A new key means new phones can read new messages, not old ones. */
me.post("/device-key", async (c) => {
  const user = c.get("user");
  const { publicKey } = await parseJson(c, deviceKeySchema);
  const db = getDb(c.env);
  const [existing] = await db.select().from(schema.deviceKeys).where(eq(schema.deviceKeys.publicKey, publicKey));
  if (existing && existing.userId !== user.id) throw fail(409, "key_in_use");
  const now = Date.now();
  await db
    .insert(schema.deviceKeys)
    .values({ publicKey, userId: user.id, createdAt: now })
    .onConflictDoUpdate({ target: schema.deviceKeys.publicKey, set: { retiredAt: null, createdAt: now } });
  const active = await db
    .select({ publicKey: schema.deviceKeys.publicKey })
    .from(schema.deviceKeys)
    .where(and(eq(schema.deviceKeys.userId, user.id), isNull(schema.deviceKeys.retiredAt)))
    .orderBy(desc(schema.deviceKeys.createdAt));
  const surplus = active.slice(MAX_DEVICES_PER_PERSON).map((row) => row.publicKey);
  if (surplus.length) await db.update(schema.deviceKeys).set({ retiredAt: now }).where(inArray(schema.deviceKeys.publicKey, surplus));
  return c.json({ ok: true });
});

me.get("/localities", async (c) => {
  const rows: Locality[] = await getDb(c.env).select().from(schema.localities).orderBy(desc(schema.localities.population));
  return c.json(rows);
});

me.post("/accept-terms", async (c) => {
  const user = c.get("user");
  const accepted = { termsVersion: LEGAL_VERSION, termsAcceptedAt: Date.now() };
  await getDb(c.env).update(schema.users).set(accepted).where(eq(schema.users.id, user.id));
  return c.json(await loadMe(c.env, { ...user, ...accepted }));
});

me.put("/onboarding", async (c) => {
  const user = c.get("user");
  if (user.onboardedAt) throw fail(409, "already_onboarded");
  const input = await parseJson(c, onboardingSchema);
  // Nothing is stored for someone under the age limit.
  if (!isAdult(input.dob)) throw fail(403, "under_age");

  const db = getDb(c.env);
  const city = await requireLocation(db, input.cityId, input.campusId);

  const profile = { displayName: input.displayName, bio: input.bio, role: input.role, fields: input.fields, lookingFor: input.lookingFor };
  await db.batch([
    db.insert(schema.profiles).values({ userId: user.id, ...profile }).onConflictDoUpdate({ target: schema.profiles.userId, set: profile }),
    db.update(schema.users).set({ dob: input.dob, cityId: city.id, campusId: input.campusId, onboardedAt: Date.now(), termsVersion: LEGAL_VERSION, termsAcceptedAt: Date.now() }).where(eq(schema.users.id, user.id)),
  ]);
  const [updated] = await db.select().from(schema.users).where(eq(schema.users.id, user.id));
  return c.json(await loadMe(c.env, updated!));
});

/** Saves the edit-profile form in one transaction, so a failure can't leave it half saved. */
me.put("/profile", async (c) => {
  const user = c.get("user");
  if (!user.onboardedAt) throw fail(403, "onboarding_required");
  const { cityId, campusId, ...profile } = await parseJson(c, profileSaveSchema);
  const db = getDb(c.env);
  const location = cityId ? { cityId, campusId: campusId ?? null } : null;
  if (location) await requireLocation(db, location.cityId, location.campusId);
  const moved = location !== null && user.cityId !== location.cityId;
  await db.batch([
    db.update(schema.profiles).set(profile).where(eq(schema.profiles.userId, user.id)),
    db.update(schema.users).set(location ?? { cityId: user.cityId, campusId: user.campusId }).where(eq(schema.users.id, user.id)),
    ...(moved ? [(await startCohortMove(db, user.id, user.cityId, location.cityId, Date.now())).statement] : []),
  ]);
  if (moved) c.executionCtx.waitUntil(continueCohortMove(c.env, user.id, MOVE_TOPICS_PER_REQUEST));
  return c.json(await loadMe(c.env, { ...user, ...location }));
});

/** People move. Builds before the combined save above still call this, so it stays until those are gone. */
me.put("/location", async (c) => {
  const user = c.get("user");
  if (!user.onboardedAt) throw fail(403, "onboarding_required");
  const input = await parseJson(c, locationSchema);
  const db = getDb(c.env);
  await requireLocation(db, input.cityId, input.campusId);
  const moved = user.cityId !== input.cityId;
  const [[updated]] = await db.batch([
    db.update(schema.users).set({ cityId: input.cityId, campusId: input.campusId }).where(eq(schema.users.id, user.id)).returning(),
    ...(moved ? [(await startCohortMove(db, user.id, user.cityId, input.cityId, Date.now())).statement] : []),
  ]);
  if (moved) c.executionCtx.waitUntil(continueCohortMove(c.env, user.id, MOVE_TOPICS_PER_REQUEST));
  return c.json(await loadMe(c.env, updated!));
});

/** The app resizes before uploading, since Workers cannot resize images without an extra product. */
me.put("/avatar", async (c) => {
  const user = c.get("user");
  const declared = Number(c.req.header("content-length") ?? 0);
  if (declared > MAX_AVATAR_BYTES) throw fail(413, "too_large");
  const body = await c.req.arrayBuffer();
  if (body.byteLength === 0 || body.byteLength > MAX_AVATAR_BYTES) throw fail(413, "too_large");
  const extension = imageExtension(new Uint8Array(body.slice(0, 12)));
  if (!extension) throw fail(415, "unsupported_image");

  const db = getDb(c.env);
  const [existing] = await db.select({ key: schema.profiles.avatarKey }).from(schema.profiles).where(eq(schema.profiles.userId, user.id));
  if (!existing) throw fail(409, "create_profile_first");

  const key = `${newId()}.${extension}`;
  await c.env.AVATARS.put(key, body, { httpMetadata: { contentType: CONTENT_TYPES[extension]!, cacheControl: "public, max-age=31536000, immutable" } });
  await db.update(schema.profiles).set({ avatarKey: key }).where(eq(schema.profiles.userId, user.id));
  if (existing.key) await c.env.AVATARS.delete(existing.key);
  return c.json({ avatarUrl: avatarUrl(c.env, key) });
});

/**
 * A token belongs to a phone, not a person. When a phone signs into another account it registers the same
 * token again, so the token moves to that account: pushes go to whoever is signed in there now. Moving one
 * takes the token itself, which only the phone and the push service know. Signing out removes the token with
 * its session, so a signed-out phone stops getting the account's pushes even if the app couldn't say so.
 */
me.post("/push-token", async (c) => {
  const input = await parseJson(c, pushTokenSchema);
  const row = { token: input.token, platform: input.platform, userId: c.get("user").id, sessionId: c.get("sessionId") };
  await getDb(c.env).insert(schema.pushTokens).values(row).onConflictDoUpdate({ target: schema.pushTokens.token, set: row });
  return c.json({ ok: true });
});

me.delete("/push-token", async (c) => {
  const input = await parseJson(c, pushTokenSchema);
  await getDb(c.env)
    .delete(schema.pushTokens)
    .where(and(eq(schema.pushTokens.token, input.token), eq(schema.pushTokens.userId, c.get("user").id)));
  return c.json({ ok: true });
});

/** App Store and Play policy both require in-app account deletion. Reports are kept for moderation history. */
me.delete("/", async (c) => {
  await deleteAccount(c.env, c.get("user").id);
  return c.json({ ok: true });
});

export default me;
