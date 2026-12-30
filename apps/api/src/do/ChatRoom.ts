import { DurableObject } from "cloudflare:workers";
import { MESSAGE_PAGE_SIZE, sendMessageSchema, type ChatMessage, type Envelope, type ServerSocketEvent } from "@babillard/shared";
import { and, eq, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import { anyLength, getDb, schema } from "../db";
import { blockedWith, blockedWithAmong } from "../lib/blocks";
import { counterStatement } from "../lib/metrics";
import { newId } from "../lib/tokens";
import { sendPush } from "../lib/push";

interface SocketAttachment {
  userId: string;
  conversationId: string;
  /** When the socket opened, and when it last sent a message. Sockets opened before these existed lack them. */
  openedAt?: number;
  lastMessageAt?: number;
}

interface MessageRow extends Record<string, SqlStorageValue> {
  seq: number;
  id: string;
  sender_id: string | null;
  body: string;
  body_fr: string | null;
  kind: string;
  meetup_id: string | null;
  created_at: number;
  client_id: string | null;
  /** Who caused an app message, such as the person who proposed a meetup. Never sent to phones. */
  actor_id: string | null;
}

export class SendRejected extends Error {}

const PREVIEW_LENGTH = 120;
const HISTORY_LIMIT = MESSAGE_PAGE_SIZE;
/** Phones send "ping" about every 25 seconds. A socket silent for longer than this is probably a dead connection. */
const STALE_SOCKET_MS = 60_000;
/** Takes a JSON array of people to leave out: their messages, and app messages about something they did. */
const VISIBLE = "(coalesce(sender_id, actor_id) IS NULL OR coalesce(sender_id, actor_id) NOT IN (SELECT value FROM json_each(?)))";

/** People's messages are stored as encrypted envelopes in `body`. The server can't read them. */
function toMessage(row: MessageRow): ChatMessage {
  const isEncrypted = row.kind === "text";
  return {
    seq: row.seq,
    id: row.id,
    senderId: row.sender_id,
    body: isEncrypted ? "" : row.body,
    ...(row.body_fr ? { bodyFr: row.body_fr } : {}),
    ...(isEncrypted ? { envelope: JSON.parse(row.body) as Envelope } : {}),
    kind: row.kind as ChatMessage["kind"],
    meetupId: row.meetup_id,
    createdAt: row.created_at,
    ...(row.client_id ? { clientId: row.client_id } : {}),
  };
}

/** One per conversation. Owns the message log and the live sockets. D1 only keeps what the inbox list needs. */
export class ChatRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answers phones' heartbeats without waking the object, and records when each socket last pinged.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => this.migrate());
  }

  /** Creates the tables, and brings ones from older rooms up to date. Also runs after purge, which removes them. */
  private migrate(): void {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        sender_id TEXT,
        body TEXT NOT NULL,
        body_fr TEXT,
        kind TEXT NOT NULL,
        meetup_id TEXT,
        created_at INTEGER NOT NULL,
        client_id TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS messages_client_idx ON messages (sender_id, client_id) WHERE client_id IS NOT NULL;
    `);
    // Rooms created before French was added lack this column.
    if (!this.ctx.storage.sql.exec("SELECT 1 FROM pragma_table_info('messages') WHERE name = 'body_fr'").toArray().length) {
      this.ctx.storage.sql.exec("ALTER TABLE messages ADD COLUMN body_fr TEXT");
    }
    if (!this.ctx.storage.sql.exec("SELECT 1 FROM pragma_table_info('messages') WHERE name = 'actor_id'").toArray().length) {
      this.ctx.storage.sql.exec("ALTER TABLE messages ADD COLUMN actor_id TEXT");
    }
    // Messages from before encryption were plain text, and shouldn't sit readable on the server.
    if (!this.ctx.storage.kv.get("plaintext_removed")) {
      this.ctx.storage.sql.exec(`DELETE FROM messages WHERE kind = 'text' AND body NOT LIKE '{"v":1,%'`);
      this.ctx.storage.kv.put("plaintext_removed", true);
    }
  }

  /**
   * Deletes everything this room stores and closes its sockets, for a chat nobody can open again: a one-on-one match
   * that expired or closed, or a group with nobody left in it. A match that expired can be made again, and its chat
   * then starts over empty.
   */
  async purge(): Promise<void> {
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.close(4001, "Conversation closed");
      } catch {
        // Already closed.
      }
    }
    await this.ctx.storage.deleteAll();
    this.migrate();
  }

  /** The Worker has already authenticated the user and checked membership. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }
    const userId = request.headers.get("x-user-id");
    const conversationId = request.headers.get("x-conversation-id");
    if (!userId || !conversationId) return new Response("Missing identity", { status: 400 });

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    // Tagged with the session too, so signing out can close just that phone's sockets.
    const sessionId = request.headers.get("x-session-id");
    this.ctx.acceptWebSocket(server, sessionId ? [userId, `session:${sessionId}`] : [userId]);
    server.serializeAttachment({ userId, conversationId, openedAt: Date.now() } satisfies SocketAttachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const attachment = socket.deserializeAttachment() as SocketAttachment;
    const { userId, conversationId } = attachment;
    socket.serializeAttachment({ ...attachment, lastMessageAt: Date.now() } satisfies SocketAttachment);
    let clientId: string | undefined;
    try {
      const payload: unknown = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
      const parsed = sendMessageSchema.safeParse(payload);
      if (!parsed.success) throw new SendRejected("Invalid message");
      clientId = parsed.data.clientId;
      await this.postUserMessage(conversationId, userId, parsed.data.envelope, clientId);
    } catch (error) {
      const message = error instanceof SendRejected ? error.message : "Could not send";
      if (!(error instanceof SendRejected)) console.error(JSON.stringify({ event: "chat_send_error", error: String(error) }));
      socket.send(JSON.stringify({ type: "error", error: message, ...(clientId ? { clientId } : {}) } satisfies ServerSocketEvent));
    }
  }

  override async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void> {
    try {
      socket.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      // Already closed.
    }
  }

  async postUserMessage(conversationId: string, senderId: string, envelope: Envelope, clientId?: string): Promise<ChatMessage> {
    if (clientId) {
      const existing = this.byClientId(senderId, clientId);
      if (existing) return existing;
    }

    const db = getDb(this.env);
    const [members, matchRows] = await Promise.all([
      db
        .select({ userId: schema.conversationMembers.userId, muted: schema.conversationMembers.muted, status: schema.users.status })
        .from(schema.conversationMembers)
        .innerJoin(schema.users, eq(schema.users.id, schema.conversationMembers.userId))
        .where(eq(schema.conversationMembers.conversationId, conversationId)),
      db.select({ state: schema.matches.state }).from(schema.matches).where(eq(schema.matches.conversationId, conversationId)),
    ]);

    const sender = members.find((member) => member.userId === senderId);
    if (!sender || sender.status !== "active") throw new SendRejected("You are not in this conversation");
    if (matchRows[0] && matchRows[0].state !== "active") throw new SendRejected("This conversation is closed");

    // Everyone's current devices must be able to read this. If not, the sender's phone has an old list.
    const devices = await db
      .select({ userId: schema.deviceKeys.userId, publicKey: schema.deviceKeys.publicKey })
      .from(schema.deviceKeys)
      .where(and(inArray(schema.deviceKeys.userId, members.map((member) => member.userId)), isNull(schema.deviceKeys.retiredAt)));
    if (!devices.some((device) => device.userId === senderId && device.publicKey === envelope.from)) throw new SendRejected("unknown_device");
    if (devices.some((device) => !(device.publicKey in envelope.keys))) throw new SendRejected("stale_keys");

    // A block works both ways inside a shared group: neither person is sent the other's messages.
    // Their phones still encrypt for each other, because every current device must be listed above.
    const otherIds = members.filter((member) => member.userId !== senderId).map((member) => member.userId);
    const hiddenFrom = [...(await blockedWithAmong(db, senderId, otherIds))];

    // The socket and the HTTP fallback can both get this far with the same clientId while the D1 reads above are in flight.
    // The unique index stops the second one, which then gets the first one's message back.
    let message: ChatMessage;
    try {
      message = this.insert({ senderId, body: JSON.stringify(envelope), kind: "text", meetupId: null, clientId: clientId ?? null });
    } catch (error) {
      const existing = clientId ? this.byClientId(senderId, clientId) : undefined;
      if (existing) return existing;
      throw error;
    }
    this.broadcast({ type: "message", message }, new Set(hiddenFrom));

    const now = message.createdAt;
    // The message is stored and delivered by now, so a failure here only leaves the inbox behind.
    await this.updateInbox(conversationId, message.id, () => db.batch([
      db
        .update(schema.conversations)
        .set({
          lastMessagePreview: null,
          lastMessagePreviewFr: null,
          lastMessageEnvelope: envelope,
          lastMessageSenderId: senderId,
          lastMessageAt: now,
          lastUserMessageAt: now,
        })
        .where(eq(schema.conversations.id, conversationId)),
      db
        .update(schema.conversationMembers)
        .set({ unreadCount: sql`${schema.conversationMembers.unreadCount} + 1` })
        .where(
          and(
            eq(schema.conversationMembers.conversationId, conversationId),
            ne(schema.conversationMembers.userId, senderId),
            hiddenFrom.length ? notInArray(schema.conversationMembers.userId, hiddenFrom) : undefined,
          ),
        ),
      // Only a daily total for the dashboard: no sender, chat, or contents.
      counterStatement(db, "messages", now),
    ]));

    const connected = this.connectedUserIds();
    const recipients = members
      .filter((member) => member.userId !== senderId && !member.muted && !hiddenFrom.includes(member.userId) && !connected.has(member.userId))
      .map((member) => member.userId);
    if (recipients.length) {
      const [profile] = await db
        .select({ name: schema.profiles.displayName })
        .from(schema.profiles)
        .where(eq(schema.profiles.userId, senderId));
      this.ctx.waitUntil(
        sendPush(this.env, recipients, {
          title: profile?.name ?? "Babillard",
          // Push services can read this, so it never holds the message itself.
          body: "New message",
          ...(profile?.name ? { fr: { title: profile.name, body: "Nouveau message" } } : {}),
          data: { screen: "chat", id: conversationId },
          channel: "messages",
        }),
      );
    }
    return message;
  }

  /** RPC entry point. Custom error classes do not survive RPC, so rejections come back as data. */
  async trySend(conversationId: string, senderId: string, envelope: Envelope, clientId?: string): Promise<{ ok: true; message: ChatMessage } | { ok: false; error: string }> {
    try {
      return { ok: true, message: await this.postUserMessage(conversationId, senderId, envelope, clientId) };
    } catch (error) {
      if (error instanceof SendRejected) return { ok: false, error: error.message };
      throw error;
    }
  }

  /**
   * System and meetup messages. The caller decides who gets a push.
   * `actorId` names the person whose action this reports. A meetup message without one is about
   * whoever proposed the meetup. People with a block either way with the actor aren't sent it,
   * so a blocked person can't reach the blocker through a meetup's free-text note.
   *
   * Most app messages don't count as unread. `unread` makes one count, for everyone except `unreadExcept`, usually whoever
   * caused it, and anyone it's hidden from. The first message in a chat always counts, since it announces a new match or group.
   * `onlyIfFirst` posts nothing if the chat already has a message, and returns that one, so a retried announcement isn't posted twice.
   */
  async postSystem(
    conversationId: string,
    body: string,
    options: { fr?: string; kind?: "system" | "meetup"; meetupId?: string; actorId?: string; unread?: boolean; unreadExcept?: (string | null | undefined)[]; onlyIfFirst?: boolean } = {},
  ): Promise<ChatMessage> {
    const db = getDb(this.env);
    let actorId = options.actorId ?? null;
    if (!actorId && options.meetupId) {
      const [meetup] = await db.select({ proposedBy: schema.meetups.proposedBy }).from(schema.meetups).where(eq(schema.meetups.id, options.meetupId));
      actorId = meetup?.proposedBy ?? null;
    }
    const earliest = this.ctx.storage.sql.exec<MessageRow>("SELECT * FROM messages ORDER BY seq LIMIT 1").toArray()[0];
    if (earliest && options.onlyIfFirst) return toMessage(earliest);
    const first = !earliest;
    const message = this.insert({ senderId: null, actorId, body, bodyFr: options.fr ?? null, kind: options.kind ?? "system", meetupId: options.meetupId ?? null, clientId: null });
    const hiddenFrom = actorId ? await blockedWith(db, actorId) : new Set<string>();
    this.broadcast({ type: "message", message }, hiddenFrom);
    const skipped = [...hiddenFrom, ...(options.unreadExcept ?? []).filter((id): id is string => Boolean(id))];
    await this.updateInbox(conversationId, message.id, () => db.batch([
      db
        .update(schema.conversations)
        // The actor goes in as the sender, so the inbox hides this preview from anyone with a block with them.
        .set({ lastMessagePreview: body.slice(0, PREVIEW_LENGTH), lastMessagePreviewFr: options.fr?.slice(0, PREVIEW_LENGTH) ?? null, lastMessageEnvelope: null, lastMessageSenderId: actorId, lastMessageAt: message.createdAt })
        .where(eq(schema.conversations.id, conversationId)),
      ...(options.unread || first
        ? [
            db
              .update(schema.conversationMembers)
              .set({ unreadCount: sql`${schema.conversationMembers.unreadCount} + 1` })
              .where(and(eq(schema.conversationMembers.conversationId, conversationId), skipped.length ? notInArray(schema.conversationMembers.userId, anyLength(skipped)) : undefined)),
          ]
        : []),
    ]));
    return message;
  }

  /**
   * `hideSenders` leaves out people the reader has a block with, in SQL, so a page is never short and the app doesn't think it has reached the start.
   * `after` pages forward instead: the oldest messages newer than that seq, so a phone back online can fill the gap since the last one it has.
   */
  history(before?: number, limit = HISTORY_LIMIT, hideSenders: string[] = [], after?: number): ChatMessage[] {
    const size = Math.min(Math.max(limit, 1), HISTORY_LIMIT);
    if (after !== undefined) {
      return this.ctx.storage.sql
        .exec<MessageRow>(`SELECT * FROM messages WHERE seq > ? AND ${VISIBLE} ORDER BY seq ASC LIMIT ?`, after, JSON.stringify(hideSenders), size)
        .toArray()
        .map(toMessage);
    }
    const cursor = this.ctx.storage.sql.exec<MessageRow>(
      `SELECT * FROM messages WHERE seq < ? AND ${VISIBLE} ORDER BY seq DESC LIMIT ?`,
      before ?? Number.MAX_SAFE_INTEGER,
      JSON.stringify(hideSenders),
      size,
    );
    return cursor.toArray().map(toMessage).reverse();
  }

  /** For the reporter's phone: the messages either side of a reported one, or the latest ones if none was named. */
  around(messageId: string | null, each = 5, hideSenders: string[] = []): ChatMessage[] {
    const sql = this.ctx.storage.sql;
    const hidden = JSON.stringify(hideSenders);
    const target = messageId ? sql.exec<MessageRow>(`SELECT * FROM messages WHERE id = ? AND ${VISIBLE}`, messageId, hidden).toArray()[0] : undefined;
    if (!target) return sql.exec<MessageRow>(`SELECT * FROM messages WHERE ${VISIBLE} ORDER BY seq DESC LIMIT ?`, hidden, each * 2).toArray().map(toMessage).reverse();
    const before = sql.exec<MessageRow>(`SELECT * FROM messages WHERE seq < ? AND ${VISIBLE} ORDER BY seq DESC LIMIT ?`, target.seq, hidden, each).toArray().reverse();
    const after = sql.exec<MessageRow>(`SELECT * FROM messages WHERE seq > ? AND ${VISIBLE} ORDER BY seq ASC LIMIT ?`, target.seq, hidden, each).toArray();
    return [...before, target, ...after].map(toMessage);
  }

  getMessages(ids: string[]): ChatMessage[] {
    return ids.flatMap((id) => this.ctx.storage.sql.exec<MessageRow>("SELECT * FROM messages WHERE id = ?", id).toArray().map(toMessage));
  }

  /** Tells open sockets that a meetup changed, so clients refetch it. */
  notifyMeetupChanged(meetupId: string): void {
    this.broadcast({ type: "meetup", meetup: { id: meetupId } });
  }

  /** Closes a user's sockets after they leave, block, or get banned. */
  kick(userId: string): void {
    for (const socket of this.ctx.getWebSockets(userId)) {
      try {
        socket.close(4001, "Removed from conversation");
      } catch {
        // Already closed.
      }
    }
  }

  /** Closes the sockets opened with sessions that have ended, when someone signs out or retires a lost phone. */
  kickSessions(sessionIds: string[]): void {
    for (const sessionId of sessionIds) {
      for (const socket of this.ctx.getWebSockets(`session:${sessionId}`)) {
        try {
          socket.close(4001, "Signed out");
        } catch {
          // Already closed.
        }
      }
    }
  }

  /**
   * Permanently removes one user's messages when they delete their account.
   * App messages like "Sam proposed a meetup" have no sender, so a deleted person's name is removed from them by matching it.
   */
  eraseUser(userId: string, displayName: string | null): void {
    this.ctx.storage.sql.exec("DELETE FROM messages WHERE sender_id = ?", userId);
    if (displayName) {
      // SQLite counts characters where JavaScript counts UTF-16 units, so an emoji in a name needs the spread.
      const prefixLength = [...displayName].length + 1;
      this.ctx.storage.sql.exec("UPDATE messages SET body = 'Someone ' || substr(body, ?) WHERE sender_id IS NULL AND substr(body, 1, ?) = ?", prefixLength + 1, prefixLength, `${displayName} `);
      this.ctx.storage.sql.exec("UPDATE messages SET body_fr = 'Quelqu''un ' || substr(body_fr, ?) WHERE sender_id IS NULL AND substr(body_fr, 1, ?) = ?", prefixLength + 1, prefixLength, `${displayName} `);
    }
    this.kick(userId);
  }

  private insert(input: { senderId: string | null; actorId?: string | null; body: string; bodyFr?: string | null; kind: ChatMessage["kind"]; meetupId: string | null; clientId: string | null }): ChatMessage {
    const row = this.ctx.storage.sql
      .exec<MessageRow>(
        "INSERT INTO messages (id, sender_id, actor_id, body, body_fr, kind, meetup_id, created_at, client_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *",
        newId(),
        input.senderId,
        input.actorId ?? null,
        input.body,
        input.bodyFr ?? null,
        input.kind,
        input.meetupId,
        Date.now(),
        input.clientId,
      )
      .one();
    return toMessage(row);
  }

  private broadcast(event: ServerSocketEvent, except: Set<string> = new Set()): void {
    const payload = JSON.stringify(event);
    for (const socket of this.ctx.getWebSockets()) {
      const { userId } = socket.deserializeAttachment() as SocketAttachment;
      if (except.has(userId)) continue;
      try {
        socket.send(payload);
      } catch {
        // The socket is on its way out. webSocketClose handles it.
      }
    }
  }

  /**
   * People with a live socket, who don't need a push. A phone that lost signal can leave its socket open here for minutes,
   * so one that hasn't pinged or sent anything lately doesn't count. App versions without the heartbeat never ping,
   * and their sockets still count while open.
   */
  private connectedUserIds(): Set<string> {
    const cutoff = Date.now() - STALE_SOCKET_MS;
    const ids = new Set<string>();
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as SocketAttachment;
      const pingedAt = this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime();
      const heard = Math.max(pingedAt ?? 0, attachment.openedAt ?? 0, attachment.lastMessageAt ?? 0);
      const neverPings = pingedAt === undefined && (attachment.openedAt === undefined || attachment.openedAt < cutoff);
      if (neverPings || heard >= cutoff) ids.add(attachment.userId);
    }
    return ids;
  }

  private byClientId(senderId: string, clientId: string): ChatMessage | undefined {
    const row = this.ctx.storage.sql.exec<MessageRow>("SELECT * FROM messages WHERE sender_id = ? AND client_id = ?", senderId, clientId).toArray()[0];
    return row ? toMessage(row) : undefined;
  }

  /** Best effort: the message itself is already stored here, so a D1 failure is logged rather than failing the send. */
  private async updateInbox(conversationId: string, messageId: string, update: () => Promise<unknown>): Promise<void> {
    try {
      await update();
    } catch (error) {
      console.error(JSON.stringify({ event: "chat_inbox_update_failed", conversationId, messageId, error: String(error) }));
    }
  }
}
