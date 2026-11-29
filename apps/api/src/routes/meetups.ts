import { didMeetSchema, isCheckinOpen, meetupOutcomeSchema, meetupProposalSchema, meetupRepeatSchema, meetupResponseSchema, requiredYesCount, type ConversationKind, type MeetupSummary } from "@babillard/shared";
import { requestLanguage, venueNames } from "../lib/language";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { getDb, schema, type Db } from "../db";
import { withoutBlocksWith } from "../lib/blocks";
import { jobOffsets } from "../lib/config";
import { fail, parseJson } from "../lib/http";
import { memberIds, settleMeetup, type Backout } from "../lib/meetupState";
import { sendPush } from "../lib/push";
import { newId, randomToken } from "../lib/tokens";
import { requireAuth, requireOnboarded } from "../middleware";
import type { AppEnv } from "../types";
import { requireMember, requireOpenMatch } from "./conversations";

type MeetupRow = typeof schema.meetups.$inferSelect;

const MAX_DURATION_MS = 24 * 60 * 60 * 1000;
const START_GRACE_MS = 60 * 1000;

export async function meetupSummaries(env: Env, db: Db, conversationId: string, kind: ConversationKind, userId: string, only?: string): Promise<MeetupSummary[]> {
  const rows = await db
    .select()
    .from(schema.meetups)
    .where(only ? eq(schema.meetups.id, only) : eq(schema.meetups.conversationId, conversationId))
    .orderBy(desc(schema.meetups.createdAt))
    .limit(10);
  if (rows.length === 0) return [];

  const ids = rows.map((row) => row.id);
  const [responses, members, outcomes] = await Promise.all([
    db.select().from(schema.meetupResponses).where(inArray(schema.meetupResponses.meetupId, ids)),
    memberIds(db, conversationId),
    db.select().from(schema.meetupOutcomes).where(and(inArray(schema.meetupOutcomes.meetupId, ids), eq(schema.meetupOutcomes.userId, userId))),
  ]);
  return rows.map((row) => toSummary(env, row, responses, outcomes, kind, members, userId));
}

type OutcomeRow = typeof schema.meetupOutcomes.$inferSelect;

function toSummary(env: Env, row: MeetupRow, responses: (typeof schema.meetupResponses.$inferSelect)[], outcomes: OutcomeRow[], kind: ConversationKind, members: string[], userId: string): MeetupSummary {
  const own = responses.filter((response) => response.meetupId === row.id);
  // A yes from someone who has since left the chat doesn't count, the same as when the server decides whether the meetup is on.
  const present = new Set(members);
  const mine = own.find((response) => response.userId === userId);
  const outcome = outcomes.find((entry) => entry.meetupId === row.id);
  return {
    id: row.id,
    conversationId: row.conversationId,
    proposedBy: row.proposedBy,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    venueKind: row.venueKind,
    venueNote: row.venueNote,
    state: row.state,
    yesCount: own.filter((response) => response.response === "yes" && present.has(response.userId)).length,
    requiredYes: requiredYesCount(kind, members.length),
    myResponse: mine?.response ?? null,
    myDidMeet: mine?.didMeet ?? null,
    myOutcome: outcome ? { mindChanged: outcome.mindChanged, endedUp: outcome.endedUp, meetAgain: outcome.meetAgain, takeaway: outcome.takeaway ?? "" } : null,
    shareUrl: `${env.PUBLIC_ORIGIN}/m/${row.shareToken}`,
    checkinOpen: isCheckinOpen(row, Date.now(), jobOffsets(env)),
    repeat: row.repeat,
    inviteOpen: inviteOpen(row, kind),
  };
}

/** Members can invite a guest to an upcoming group meetup when its proposer welcomed guests. */
function inviteOpen(row: MeetupRow, kind: ConversationKind): boolean {
  return kind === "group" && row.guestsWelcome && (row.state === "proposed" || row.state === "confirmed") && row.startsAt > Date.now();
}

/** Messages name the place only. The server doesn't know the reader's time zone, so the app's meetup card shows the time. */
function venueName(meetup: Pick<MeetupRow, "venueKind" | "venueNote">) {
  return venueNames(meetup);
}

async function loadMeetup(db: Db, id: string, userId: string) {
  const [meetup] = await db.select().from(schema.meetups).where(eq(schema.meetups.id, id));
  if (!meetup) throw fail(404, "meetup_not_found");
  const { conversation } = await requireMember(db, meetup.conversationId, userId).catch(() => {
    throw fail(404, "meetup_not_found");
  });
  return { meetup, conversation };
}

async function summaryFor(env: Env, db: Db, meetup: MeetupRow, kind: ConversationKind, userId: string): Promise<MeetupSummary> {
  const [summary] = await meetupSummaries(env, db, meetup.conversationId, kind, userId, meetup.id);
  return summary!;
}

const meetups = new Hono<AppEnv>();
meetups.use("*", requireAuth, requireOnboarded);

meetups.post("/", async (c) => {
  const user = c.get("user");
  const input = await parseJson(c, meetupProposalSchema);
  const conversationId = c.req.query("conversationId");
  if (!conversationId) throw fail(400, "conversation_required");

  const db = getDb(c.env);
  const { conversation } = await requireMember(db, conversationId, user.id);
  // A one-on-one chat closes with its match, and the chat screen can't be reached after that either.
  await requireOpenMatch(db, conversationId);
  const now = Date.now();
  if (input.startsAt < now - START_GRACE_MS) throw fail(400, "starts_in_the_past");
  if (input.endsAt - input.startsAt > MAX_DURATION_MS) throw fail(400, "too_long");

  const meetup: MeetupRow = {
    id: newId(),
    conversationId,
    proposedBy: user.id,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    venueKind: input.venueKind,
    venueNote: input.venueNote,
    state: "proposed",
    shareToken: randomToken(18),
    reminderSentAt: null,
    checkinSentAt: null,
    guestsWelcome: conversation.kind === "group" && input.guestsWelcome,
    repeat: input.repeat,
    nextMeetupId: null,
    announcedState: null,
    announcedAt: null,
    confirmedAt: null,
    createdAt: now,
  };
  await db.batch([
    db.insert(schema.meetups).values(meetup),
    db.insert(schema.meetupResponses).values({ meetupId: meetup.id, userId: user.id, response: "yes", respondedAt: now }),
    // Proposing a meetup is engagement, so a match with one on the table is no longer silent.
    db.update(schema.conversations).set({ lastUserMessageAt: now }).where(eq(schema.conversations.id, conversationId)),
  ]);

  const [profile] = await db.select({ name: schema.profiles.displayName }).from(schema.profiles).where(eq(schema.profiles.userId, user.id));
  const name = profile?.name ?? "Someone";
  await c.env.CHAT_ROOM.getByName(conversationId).postSystem(conversationId, `${name} proposed a meetup at ${venueName(meetup).en}.`, {
    fr: `${profile?.name ?? "Quelqu'un"} a proposé une rencontre: ${venueName(meetup).fr}.`,
    kind: "meetup",
    meetupId: meetup.id,
    actorId: user.id,
    unread: true,
    unreadExcept: [user.id],
  });
  const others = await withoutBlocksWith(db, user.id, (await memberIds(db, conversationId)).filter((id) => id !== user.id));
  c.executionCtx.waitUntil(
    sendPush(c.env, others, { title: `${name} wants to meet`, body: venueName(meetup).en, fr: { title: `${profile?.name ?? "Quelqu'un"} veut vous rencontrer`, body: venueName(meetup).fr }, data: { screen: "meetup", id: meetup.id } }),
  );
  return c.json(await summaryFor(c.env, db, meetup, conversation.kind, user.id), 201);
});

meetups.get("/:id", async (c) => {
  const user = c.get("user");
  const db = getDb(c.env);
  const { meetup, conversation } = await loadMeetup(db, c.req.param("id"), user.id);
  return c.json(await summaryFor(c.env, db, meetup, conversation.kind, user.id));
});

meetups.post("/:id/respond", async (c) => {
  const user = c.get("user");
  const { response } = await parseJson(c, meetupResponseSchema);
  const db = getDb(c.env);
  const { meetup, conversation } = await loadMeetup(db, c.req.param("id"), user.id);
  if (meetup.state === "cancelled" || meetup.state === "done") throw fail(409, "meetup_closed");

  const now = Date.now();
  const [previous] = await db
    .select({ response: schema.meetupResponses.response, respondedAt: schema.meetupResponses.respondedAt })
    .from(schema.meetupResponses)
    .where(and(eq(schema.meetupResponses.meetupId, meetup.id), eq(schema.meetupResponses.userId, user.id)));
  // Changing away from yes claims that yes, so a retried or double-tapped "can't make it" is announced once.
  const backedOut =
    response !== "yes" && previous?.response === "yes"
      ? await db
          .update(schema.meetupResponses)
          .set({ response, respondedAt: now })
          .where(
            and(
              eq(schema.meetupResponses.meetupId, meetup.id),
              eq(schema.meetupResponses.userId, user.id),
              eq(schema.meetupResponses.response, "yes"),
              eq(schema.meetupResponses.respondedAt, previous.respondedAt),
            ),
          )
          .returning({ userId: schema.meetupResponses.userId })
      : [];
  if (backedOut.length === 0) {
    await db
      .insert(schema.meetupResponses)
      .values({ meetupId: meetup.id, userId: user.id, response, respondedAt: now })
      .onConflictDoUpdate({ target: [schema.meetupResponses.meetupId, schema.meetupResponses.userId], set: { response, respondedAt: now } });
  }

  let backout: Backout | undefined;
  if (backedOut.length > 0 && response !== "yes" && previous) {
    const [profile] = await db.select({ name: schema.profiles.displayName }).from(schema.profiles).where(eq(schema.profiles.userId, user.id));
    backout = { userId: user.id, name: { en: profile?.name ?? "Someone", fr: profile?.name ?? "Quelqu'un" }, response, yesAt: previous.respondedAt };
  }
  await settleMeetup(c.env, db, meetup, conversation.kind, { now, backout, causedBy: user.id, waitUntil: (promise) => c.executionCtx.waitUntil(promise) });
  const stub = c.env.CHAT_ROOM.getByName(meetup.conversationId);
  await stub.notifyMeetupChanged(meetup.id);

  const [fresh] = await db.select().from(schema.meetups).where(eq(schema.meetups.id, meetup.id));
  return c.json(await summaryFor(c.env, db, fresh!, conversation.kind, user.id));
});

/** The north-star metric is recorded here: did these people actually meet? */
meetups.post("/:id/did-meet", async (c) => {
  const user = c.get("user");
  const { didMeet } = await parseJson(c, didMeetSchema);
  const db = getDb(c.env);
  const { meetup, conversation } = await loadMeetup(db, c.req.param("id"), user.id);
  if (!isCheckinOpen(meetup, Date.now(), jobOffsets(c.env))) throw fail(409, "checkin_not_open");

  const updated = await db
    .update(schema.meetupResponses)
    .set({ didMeet })
    .where(and(eq(schema.meetupResponses.meetupId, meetup.id), eq(schema.meetupResponses.userId, user.id)))
    .returning({ id: schema.meetupResponses.userId });
  if (updated.length === 0) throw fail(403, "no_response_recorded");
  console.log(JSON.stringify({ event: "did_meet", meetupId: meetup.id, didMeet }));
  return c.json(await summaryFor(c.env, db, meetup, conversation.kind, user.id));
});

/** The questions after "Yes, we met". Only people who said they met can answer, and they can change their answers later. */
meetups.post("/:id/outcome", async (c) => {
  const user = c.get("user");
  const input = await parseJson(c, meetupOutcomeSchema);
  const db = getDb(c.env);
  const { meetup, conversation } = await loadMeetup(db, c.req.param("id"), user.id);
  const [response] = await db
    .select({ didMeet: schema.meetupResponses.didMeet })
    .from(schema.meetupResponses)
    .where(and(eq(schema.meetupResponses.meetupId, meetup.id), eq(schema.meetupResponses.userId, user.id)));
  if (response?.didMeet !== true) throw fail(409, "did_not_meet");

  const [previous] = await db
    .select({ takeaway: schema.meetupOutcomes.takeaway, takeawayStatus: schema.meetupOutcomes.takeawayStatus, reviewedAt: schema.meetupOutcomes.reviewedAt })
    .from(schema.meetupOutcomes)
    .where(and(eq(schema.meetupOutcomes.meetupId, meetup.id), eq(schema.meetupOutcomes.userId, user.id)));
  const takeaway = input.takeaway || null;
  // An edited line goes back to moderators. An unchanged one keeps its decision.
  const unchanged = previous && previous.takeaway === takeaway;
  const review = unchanged
    ? { takeawayStatus: previous.takeawayStatus, reviewedAt: previous.reviewedAt }
    : { takeawayStatus: takeaway ? ("pending" as const) : null, reviewedAt: null };
  const answers = { mindChanged: input.mindChanged, endedUp: input.endedUp, meetAgain: input.meetAgain, takeaway, language: requestLanguage(c), ...review };
  await db
    .insert(schema.meetupOutcomes)
    .values({ meetupId: meetup.id, userId: user.id, createdAt: Date.now(), ...answers })
    .onConflictDoUpdate({ target: [schema.meetupOutcomes.meetupId, schema.meetupOutcomes.userId], set: answers });
  return c.json(await summaryFor(c.env, db, meetup, conversation.kind, user.id));
});

/**
 * Recorded when a member opens the share sheet to invite someone. The chat hears about it once per person,
 * as plain text, since the chat shows one card per meetup. Android doesn't report a cancelled share,
 * so the note says they're inviting someone, not that someone was invited.
 */
meetups.post("/:id/invite", async (c) => {
  const user = c.get("user");
  const db = getDb(c.env);
  const { meetup, conversation } = await loadMeetup(db, c.req.param("id"), user.id);
  if (!inviteOpen(meetup, conversation.kind)) throw fail(409, "guests_not_welcome");

  const added = await db.insert(schema.meetupInvites).values({ meetupId: meetup.id, userId: user.id, createdAt: Date.now() }).onConflictDoNothing().returning({ id: schema.meetupInvites.userId });
  if (added.length > 0) {
    const [profile] = await db.select({ name: schema.profiles.displayName }).from(schema.profiles).where(eq(schema.profiles.userId, user.id));
    await c.env.CHAT_ROOM.getByName(meetup.conversationId).postSystem(meetup.conversationId, `${profile?.name ?? "Someone"} is inviting a guest to the meetup.`, {
      fr: `${profile?.name ?? "Quelqu'un"} invite une personne à la rencontre.`,
      actorId: user.id,
    });
  }
  return c.json(await summaryFor(c.env, db, meetup, conversation.kind, user.id));
});

/** Any member can stop a series, so it doesn't depend on whoever proposed it still being around. */
meetups.post("/:id/repeat", async (c) => {
  const user = c.get("user");
  const { repeat } = await parseJson(c, meetupRepeatSchema);
  const db = getDb(c.env);
  const loaded = await loadMeetup(db, c.req.param("id"), user.id);
  const { conversation } = loaded;
  // The series lives on its latest date, so follow it forward from whichever date was opened.
  let meetup = loaded.meetup;
  for (let hops = 0; meetup.nextMeetupId && hops < 500; hops++) {
    const [next] = await db.select().from(schema.meetups).where(eq(schema.meetups.id, meetup.nextMeetupId));
    if (!next) break;
    meetup = next;
  }
  if (repeat !== "none" && meetup.proposedBy !== user.id) throw fail(403, "only_the_proposer_can_repeat");
  if (repeat === meetup.repeat) return c.json(await summaryFor(c.env, db, meetup, conversation.kind, user.id));

  await db.update(schema.meetups).set({ repeat }).where(eq(schema.meetups.id, meetup.id));
  if (repeat === "none") {
    const [profile] = await db.select({ name: schema.profiles.displayName }).from(schema.profiles).where(eq(schema.profiles.userId, user.id));
    await c.env.CHAT_ROOM.getByName(meetup.conversationId).postSystem(meetup.conversationId, `${profile?.name ?? "Someone"} stopped the meetup from repeating.`, {
      fr: `${profile?.name ?? "Quelqu'un"} a arrêté la répétition de la rencontre.`,
    });
  }
  const [fresh] = await db.select().from(schema.meetups).where(eq(schema.meetups.id, meetup.id));
  return c.json(await summaryFor(c.env, db, fresh!, conversation.kind, user.id));
});

meetups.post("/:id/cancel", async (c) => {
  const user = c.get("user");
  const db = getDb(c.env);
  const { meetup, conversation } = await loadMeetup(db, c.req.param("id"), user.id);
  if (meetup.proposedBy !== user.id) throw fail(403, "only_the_proposer_can_cancel");
  if (meetup.state === "cancelled" || meetup.state === "done") throw fail(409, "meetup_closed");

  await db.update(schema.meetups).set({ state: "cancelled" }).where(eq(schema.meetups.id, meetup.id));
  const stub = c.env.CHAT_ROOM.getByName(meetup.conversationId);
  await stub.postSystem(meetup.conversationId, "The meetup was cancelled.", { fr: "La rencontre a été annulée.", kind: "meetup", meetupId: meetup.id, unread: true, unreadExcept: [user.id] });
  await stub.notifyMeetupChanged(meetup.id);
  const [fresh] = await db.select().from(schema.meetups).where(eq(schema.meetups.id, meetup.id));
  return c.json(await summaryFor(c.env, db, fresh!, conversation.kind, user.id));
});

export default meetups;
