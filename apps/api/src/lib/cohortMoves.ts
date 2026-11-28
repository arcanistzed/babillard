import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { getDb, schema, type Db } from "../db";
import { cohortName, joinCohort } from "../routes/deck";

/**
 * Topics moved by the request that changed the city. Each takes a call to leave each old cohort and one to join the
 * new one, so this stays well inside a request's subrequest limit. The sweep moves the rest.
 */
export const MOVE_TOPICS_PER_REQUEST = 8;
/** Topics moved per sweep, across everyone still moving. */
const MOVE_TOPICS_PER_SWEEP = 30;
/** Someone moving again before the last move finished still has to leave the earlier cities. A few is plenty. */
const MAX_CITIES_LEFT = 3;

/**
 * The statement that records a city change as a move to finish, for the caller to batch with the change itself.
 * Someone's picks follow them, so they count toward groups in the new city, and stop waiting in the old one.
 */
export async function startCohortMove(db: Db, userId: string, oldCityId: string | null, newCityId: string, now: number) {
  const [unfinished] = await db.select({ fromCityIds: schema.cohortMoves.fromCityIds }).from(schema.cohortMoves).where(eq(schema.cohortMoves.userId, userId));
  const fromCityIds = [...new Set([...(oldCityId ? [oldCityId] : []), ...(unfinished?.fromCityIds ?? [])])].filter((id) => id !== newCityId).slice(0, MAX_CITIES_LEFT);
  const values = { fromCityIds, afterTopicId: "", startedAt: now, updatedAt: now };
  // Wrapped, because returning a query from an async function would run it.
  return { statement: db.insert(schema.cohortMoves).values({ userId, ...values }).onConflictDoUpdate({ target: schema.cohortMoves.userId, set: values }) };
}

/**
 * Moves up to `limit` more of someone's topics to their current city, then records how far it got, or removes the move
 * once every topic is done. Safe to run twice at once: leaving and joining a cohort twice changes nothing, and only the
 * run that still sees the progress it started from records it. Returns how many topics it moved.
 */
export async function continueCohortMove(env: Env, userId: string, limit: number): Promise<number> {
  const db = getDb(env);
  const moves = schema.cohortMoves;
  const [move] = await db.select().from(moves).where(eq(moves.userId, userId));
  if (!move) return 0;
  const unchanged = and(eq(moves.userId, userId), eq(moves.startedAt, move.startedAt), eq(moves.afterTopicId, move.afterTopicId));

  const [user] = await db
    .select({ cityId: schema.users.cityId, status: schema.users.status, cityName: schema.localities.name })
    .from(schema.users)
    .leftJoin(schema.localities, eq(schema.localities.id, schema.users.cityId))
    .where(eq(schema.users.id, userId));
  if (!user?.cityId || user.status !== "active") {
    // Deleted or banned since. A cohort's own daily check removes deleted accounts.
    await db.delete(moves).where(unchanged);
    return 0;
  }
  const cityId = user.cityId;
  const leaving = move.fromCityIds.filter((id) => id !== cityId);

  const picks = await db
    .select({ topic: schema.topics, stance: schema.topicSwipes.stance })
    .from(schema.topicSwipes)
    .innerJoin(schema.topics, eq(schema.topics.id, schema.topicSwipes.topicId))
    .where(
      and(
        eq(schema.topicSwipes.userId, userId),
        eq(schema.topicSwipes.direction, "right"),
        inArray(schema.topics.status, ["seeded", "approved"]),
        gt(schema.topicSwipes.topicId, move.afterTopicId),
      ),
    )
    .orderBy(asc(schema.topicSwipes.topicId))
    .limit(limit);

  for (const { topic, stance } of picks) {
    try {
      // Only waiting is undone there. A group they're in stays theirs.
      for (const oldCityId of leaving) await env.COHORT.getByName(cohortName(topic.id, oldCityId)).leave(userId);
      await joinCohort(env, { userId, cityId, cityName: user.cityName ?? undefined, topic, stance });
    } catch (error) {
      console.error(JSON.stringify({ event: "cohort_rejoin_failed", topicId: topic.id, error: String(error) }));
    }
  }

  const last = picks[picks.length - 1];
  if (picks.length < limit || !last) await db.delete(moves).where(unchanged);
  else await db.update(moves).set({ afterTopicId: last.topic.id, updatedAt: Date.now() }).where(unchanged);
  return picks.length;
}

/** Finishes moves the requests that started them didn't, oldest progress first. */
export async function continueCohortMoves(env: Env, db: Db): Promise<number> {
  const pending = await db
    .select({ userId: schema.cohortMoves.userId })
    .from(schema.cohortMoves)
    .orderBy(asc(schema.cohortMoves.updatedAt))
    .limit(MOVE_TOPICS_PER_SWEEP);
  let moved = 0;
  for (const { userId } of pending) {
    if (moved >= MOVE_TOPICS_PER_SWEEP) break;
    moved += await continueCohortMove(env, userId, Math.min(MOVE_TOPICS_PER_REQUEST, MOVE_TOPICS_PER_SWEEP - moved));
  }
  return moved;
}
