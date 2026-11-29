import { eq } from "drizzle-orm";
import { schema, type Db } from "../db";

/** Far more chats than anyone has. It keeps one sign-out from fanning out without end. */
const MAX_ROOMS = 200;

/**
 * Closes the chat sockets opened with sessions that have ended, in every chat the person is in.
 * Sockets carry their session, so the person's other phones stay connected. Sockets opened before
 * that was recorded aren't reached; they close the next time their phone reconnects.
 */
export async function closeSessionSockets(env: Env, db: Db, userId: string, sessionIds: string[]): Promise<void> {
  if (sessionIds.length === 0) return;
  const rooms = await db
    .select({ id: schema.conversationMembers.conversationId })
    .from(schema.conversationMembers)
    .where(eq(schema.conversationMembers.userId, userId))
    .limit(MAX_ROOMS);
  await Promise.allSettled(rooms.map((room) => env.CHAT_ROOM.getByName(room.id).kickSessions(sessionIds)));
}
