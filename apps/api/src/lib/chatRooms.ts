import { and, eq, inArray, sql } from "drizzle-orm";
import { schema, type Db } from "../db";

/** Clears the stored messages of chats nobody can open again. A failure only leaves storage behind, so it never fails the caller. */
export async function purgeChats(env: Env, conversationIds: string[]): Promise<void> {
  const results = await Promise.allSettled(conversationIds.map((id) => env.CHAT_ROOM.getByName(id).purge()));
  const failed = results.filter((result) => result.status === "rejected").length;
  if (failed) console.error(JSON.stringify({ event: "chat_purge_failed", failed }));
}

/** Of these conversations, the groups nobody is in any more. */
export async function emptyGroups(db: Db, conversationIds: string[]): Promise<string[]> {
  const empty: string[] = [];
  // Parts stay under D1's 100 bound parameters a statement.
  for (let i = 0; i < conversationIds.length; i += 90) {
    const rows = await db
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(
        and(
          inArray(schema.conversations.id, conversationIds.slice(i, i + 90)),
          eq(schema.conversations.kind, "group"),
          sql`not exists (select 1 from conversation_members as left_m where left_m.conversation_id = ${schema.conversations.id})`,
        ),
      );
    empty.push(...rows.map((row) => row.id));
  }
  return empty;
}
