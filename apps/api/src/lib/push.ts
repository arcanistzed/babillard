import type { PushChannel, PushData } from "@babillard/shared";
import { eq, inArray, lt, lte } from "drizzle-orm";
import { getDb, schema } from "../db";

export interface PushMessage {
  title: string;
  body: string;
  /** Sent instead to people whose phone is in French. Falls back to English. */
  fr?: { title: string; body: string };
  /** Where tapping it leads. Without it, tapping just opens the app. */
  data?: PushData;
  /** The Android channel. Meetup pushes default to "meetups", and anything else to "groups", which covers groups and matches. */
  channel?: PushChannel;
}

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const EXPO_BATCH_SIZE = 100;

const EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";
/** Expo takes up to 1000 receipt IDs in one request. */
const RECEIPTS_PER_REQUEST = 1000;
/** Receipts are usually ready within 15 minutes of sending. */
const RECEIPT_DELAY_MS = 15 * 60 * 1000;
/** Expo keeps receipts for a day, so a ticket older than that can't be checked any more. */
const TICKET_RETENTION_MS = 24 * 60 * 60 * 1000;
// Three columns a row, under D1's 100 bound parameters a statement.
const TICKETS_PER_INSERT = 30;
const IDS_PER_STATEMENT = 90;

interface ExpoTicket {
  status: "ok" | "error";
  id?: string;
  details?: { error?: string };
}

interface ExpoReceipt {
  status: "ok" | "error";
  details?: { error?: string };
}

function chunks<T>(items: T[], size: number): T[][] {
  const parts: T[][] = [];
  for (let i = 0; i < items.length; i += size) parts.push(items.slice(i, i + size));
  return parts;
}

/**
 * Reads the receipts for up to 1000 tickets old enough to have one, removes tokens whose phone no longer has the app,
 * and drops the tickets it read, plus any too old to read. Running it twice does no harm. Returns how many tickets it read.
 */
export async function checkPushReceipts(env: Env, now = Date.now()): Promise<number> {
  const db = getDb(env);
  const tickets = schema.pushTickets;
  await db.delete(tickets).where(lt(tickets.createdAt, now - TICKET_RETENTION_MS));
  const due = await db
    .select({ id: tickets.id, token: tickets.token })
    .from(tickets)
    .where(lte(tickets.createdAt, now - RECEIPT_DELAY_MS))
    .orderBy(tickets.createdAt)
    .limit(RECEIPTS_PER_REQUEST);
  if (due.length === 0) return 0;

  const response = await fetch(EXPO_RECEIPTS_URL, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ ids: due.map((ticket) => ticket.id) }),
  });
  if (!response.ok) throw new Error(`Expo receipts returned ${response.status}`);
  const { data: receipts } = (await response.json()) as { data: Record<string, ExpoReceipt> };

  // A ticket with no receipt yet stays for the next sweep, until it is too old.
  const read = due.filter((ticket) => receipts[ticket.id]);
  const unregistered = [...new Set(read.filter((ticket) => receipts[ticket.id]?.details?.error === "DeviceNotRegistered").map((ticket) => ticket.token))];
  const statements = [
    ...chunks(unregistered, IDS_PER_STATEMENT).map((tokens) => db.delete(schema.pushTokens).where(inArray(schema.pushTokens.token, tokens))),
    ...chunks(read.map((ticket) => ticket.id), IDS_PER_STATEMENT).map((ids) => db.delete(tickets).where(inArray(tickets.id, ids))),
  ];
  const [first, ...rest] = statements;
  if (first) await db.batch([first, ...rest]);
  if (unregistered.length) console.log(JSON.stringify({ event: "push_tokens_unregistered", count: unregistered.length }));
  return read.length;
}

/** Failures here never fail the action that caused the push. */
export async function sendPush(env: Env, userIds: string[], message: PushMessage): Promise<void> {
  if (userIds.length === 0) return;
  try {
    const db = getDb(env);
    const rows = await db
      .select({ token: schema.pushTokens.token, language: schema.users.language })
      .from(schema.pushTokens)
      .innerJoin(schema.users, eq(schema.users.id, schema.pushTokens.userId))
      .where(inArray(schema.pushTokens.userId, userIds));

    if (env.PUSH_MODE === "log") {
      console.log(JSON.stringify({ event: "push", userIds, title: message.title, body: message.body, data: message.data ?? {} }));
      return;
    }

    for (let i = 0; i < rows.length; i += EXPO_BATCH_SIZE) {
      const batch = rows.slice(i, i + EXPO_BATCH_SIZE);
      const response = await fetch(EXPO_PUSH_URL, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(batch.map((row) => ({ to: row.token, sound: "default", channelId: message.channel ?? (message.data?.screen === "meetup" ? "meetups" : "groups"), data: message.data ?? {}, ...(row.language === "fr" && message.fr ? message.fr : { title: message.title, body: message.body }) }))),
      });
      if (!response.ok) {
        console.error(JSON.stringify({ event: "push_failed", status: response.status }));
        continue;
      }
      const { data: tickets } = (await response.json()) as { data: ExpoTicket[] };
      await Promise.all(
        tickets.map(async (ticket, index) => {
          const row = batch[index];
          if (row && ticket.details?.error === "DeviceNotRegistered") {
            await db.delete(schema.pushTokens).where(eq(schema.pushTokens.token, row.token));
          }
        }),
      );
      const issued = tickets.flatMap((ticket, index) => (ticket.status === "ok" && ticket.id && batch[index] ? [{ id: ticket.id, token: batch[index].token, createdAt: Date.now() }] : []));
      const [first, ...rest] = chunks(issued, TICKETS_PER_INSERT).map((rows) => db.insert(schema.pushTickets).values(rows).onConflictDoNothing());
      if (first) await db.batch([first, ...rest]);
    }
  } catch (error) {
    console.error(JSON.stringify({ event: "push_error", error: String(error) }));
  }
}
