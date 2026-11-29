// Pure pieces of the chat: how message lists merge, how an outgoing message moves from the socket
// to HTTP and on to stored or failed, and how far to page forward after being offline.
// Nothing here touches React Native, so it runs under plain unit tests.
import { MESSAGE_PAGE_SIZE, type ChatMessage } from "@babillard/shared";
import type { ReadableMessage } from "./e2ee";

export interface LocalMessage extends ReadableMessage {
  pending?: boolean;
  failed?: boolean;
}

/** Stored messages by seq, then this phone's unsent ones. A stored copy replaces the pending one with the same clientId. */
export function merge(existing: LocalMessage[], incoming: LocalMessage[]): LocalMessage[] {
  const byClientId = new Set(incoming.map((message) => message.clientId).filter(Boolean));
  const byId = new Map<string, LocalMessage>();
  for (const message of existing) {
    if (message.pending && message.clientId && byClientId.has(message.clientId)) continue;
    byId.set(message.id, message);
  }
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => (a.pending ? 1 : 0) - (b.pending ? 1 : 0) || a.seq - b.seq);
}

/** The newest message the server has stored that this phone has, or undefined before the first page. */
export function newestSeq(messages: LocalMessage[]): number | undefined {
  let newest: number | undefined;
  for (const message of messages) {
    if (message.pending) continue;
    if (newest === undefined || message.seq > newest) newest = message.seq;
  }
  return newest;
}

export function optimistic(body: string, senderId: string, clientId: string, now = Date.now()): LocalMessage {
  return { seq: Number.MAX_SAFE_INTEGER, id: `local-${clientId}`, senderId, body, kind: "text", meetupId: null, createdAt: now, clientId, pending: true };
}

/** Puts an unsent message at the end, replacing an earlier try with the same clientId. */
export function addPending(messages: LocalMessage[], message: LocalMessage): LocalMessage[] {
  return [...messages.filter((existing) => existing.clientId !== message.clientId), message];
}

export function markFailed(messages: LocalMessage[], clientId: string): LocalMessage[] {
  return messages.map((message) => (message.clientId === clientId && message.pending ? { ...message, failed: true } : message));
}

/** Drops a message that never reached the server. Stored messages are left alone. */
export function discard(messages: LocalMessage[], clientId: string): LocalMessage[] {
  return messages.filter((message) => !(message.clientId === clientId && message.pending));
}

/**
 * Where one outgoing message is. It goes over the socket when one is open, and over HTTP if
 * the socket can't take it, the server turns it down, or no echo comes back in time.
 * The clientId stops the server storing it twice when both paths get through.
 */
export type SendPhase = "sealing" | "socket" | "http" | "stored" | "failed";
export type SendEvent = "sent-on-socket" | "no-socket" | "echo-timeout" | "rejected" | "echoed" | "http-stored" | "http-failed" | "start";

export function advance(phase: SendPhase | undefined, event: SendEvent): SendPhase | undefined {
  if (event === "echoed") return "stored";
  switch (phase) {
    case "sealing":
      if (event === "sent-on-socket") return "socket";
      if (event === "no-socket") return "http";
      return phase;
    case "socket":
      return event === "echo-timeout" || event === "rejected" ? "http" : phase;
    case "http":
      if (event === "http-stored") return "stored";
      if (event === "http-failed") return "failed";
      return phase;
    case "failed":
      return event === "start" ? "sealing" : phase;
    case undefined:
      return event === "start" ? "sealing" : undefined;
    default:
      return phase;
  }
}

/** Only the step into "http" sends over HTTP, so a timeout and a rejection for one message can't post it twice. */
export function startsHttp(before: SendPhase | undefined, after: SendPhase | undefined): boolean {
  return before !== "http" && after === "http";
}

/** Pages to fetch forward after reconnecting before giving up and jumping to the newest page instead. */
export const MAX_CATCH_UP_PAGES = 10;

/**
 * After fetching `pagesFetched` pages forward, the last of which was `page`: "done" when caught up,
 * "more" to fetch the next page, or "too-far" when so much was missed that the newest page should replace the list.
 */
export function catchUpStep(page: ChatMessage[], pagesFetched: number, pageSize = MESSAGE_PAGE_SIZE, maxPages = MAX_CATCH_UP_PAGES): "done" | "more" | "too-far" {
  if (page.length < pageSize) return "done";
  return pagesFetched >= maxPages ? "too-far" : "more";
}

/**
 * Messages already opened on this phone don't need opening again. Splits a fetched list into
 * those, reused from `opened`, and the ones still to decrypt.
 */
export function splitOpened(incoming: ChatMessage[], opened: Map<string, LocalMessage>): { reused: Map<string, LocalMessage>; toOpen: ChatMessage[] } {
  const reused = new Map<string, LocalMessage>();
  const toOpen: ChatMessage[] = [];
  for (const message of incoming) {
    const known = message.envelope ? opened.get(message.id) : undefined;
    if (known && !known.unreadable) reused.set(message.id, known);
    else toOpen.push(message);
  }
  return { reused, toOpen };
}
