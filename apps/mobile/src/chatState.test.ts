import type { ChatMessage } from "@babillard/shared";
import { describe, expect, it } from "vitest";
import { addPending, advance, catchUpStep, discard, markFailed, merge, newestSeq, optimistic, splitOpened, startsHttp, type LocalMessage, type SendEvent, type SendPhase } from "./chatState";

function stored(seq: number, extra: Partial<LocalMessage> = {}): LocalMessage {
  return { seq, id: `m${seq}`, senderId: "a", body: `body ${seq}`, kind: "text", meetupId: null, createdAt: seq, ...extra };
}

describe("merge", () => {
  it("orders by seq and keeps unsent messages last", () => {
    const pending = optimistic("hi", "a", "c1", 0);
    expect(merge([stored(3), pending], [stored(1), stored(2)]).map((message) => message.id)).toEqual(["m1", "m2", "m3", "local-c1"]);
  });

  it("replaces a pending message with its stored copy", () => {
    const merged = merge([stored(1), optimistic("hi", "a", "c1", 0)], [stored(2, { clientId: "c1" })]);
    expect(merged.map((message) => message.id)).toEqual(["m1", "m2"]);
  });

  it("takes the incoming copy of a message it already has", () => {
    expect(merge([stored(1, { body: "old" })], [stored(1, { body: "new" })])[0]!.body).toBe("new");
  });
});

describe("newestSeq", () => {
  it("ignores unsent messages and is undefined before anything loads", () => {
    expect(newestSeq([])).toBeUndefined();
    expect(newestSeq([stored(4), stored(9), optimistic("x", "a", "c", 0)])).toBe(9);
  });
});

describe("pending messages", () => {
  it("retries in place, marks failures, and discards only unsent copies", () => {
    let list = addPending([stored(1, { clientId: "c1" })], optimistic("try", "a", "c2", 0));
    list = addPending(list, optimistic("try again", "a", "c2", 1));
    expect(list.filter((message) => message.clientId === "c2")).toHaveLength(1);
    list = markFailed(list, "c2");
    expect(list.find((message) => message.clientId === "c2")?.failed).toBe(true);
    expect(list.find((message) => message.clientId === "c1")?.failed).toBeUndefined();
    expect(discard(list, "c2").map((message) => message.id)).toEqual(["m1"]);
    expect(discard(list, "c1")).toHaveLength(2);
  });
});

describe("sending", () => {
  const run = (events: SendEvent[]) => {
    let phase: SendPhase | undefined;
    let httpPosts = 0;
    for (const event of events) {
      const next = advance(phase, event);
      if (startsHttp(phase, next)) httpPosts += 1;
      phase = next;
    }
    return { phase, httpPosts };
  };

  it("stores a message the socket echoes, without HTTP", () => {
    expect(run(["start", "sent-on-socket", "echoed"])).toEqual({ phase: "stored", httpPosts: 0 });
  });

  it("falls back to HTTP once, even if the server rejects it and the echo also times out", () => {
    expect(run(["start", "sent-on-socket", "rejected", "echo-timeout", "http-stored"])).toEqual({ phase: "stored", httpPosts: 1 });
  });

  it("goes straight to HTTP without a socket, and can fail and be retried", () => {
    expect(run(["start", "no-socket", "http-failed"])).toEqual({ phase: "failed", httpPosts: 1 });
    expect(run(["start", "no-socket", "http-failed", "start", "no-socket", "http-stored"])).toEqual({ phase: "stored", httpPosts: 2 });
  });

  it("isn't marked failed by a late HTTP error once the echo arrived", () => {
    expect(run(["start", "sent-on-socket", "echo-timeout", "echoed", "http-failed"]).phase).toBe("stored");
  });
});

describe("catching up", () => {
  const page = (length: number) => Array.from({ length }, (_, index) => stored(index + 1) as ChatMessage);

  it("stops at a short page, keeps going on a full one, and gives up after the limit", () => {
    expect(catchUpStep(page(3), 1, 50, 10)).toBe("done");
    expect(catchUpStep(page(50), 1, 50, 10)).toBe("more");
    expect(catchUpStep(page(50), 10, 50, 10)).toBe("too-far");
    expect(catchUpStep([], 10, 50, 10)).toBe("done");
  });
});

describe("splitOpened", () => {
  it("reuses messages already decrypted and opens the rest", () => {
    const envelope = { v: 1 } as unknown as ChatMessage["envelope"];
    const opened = new Map<string, LocalMessage>([
      ["m1", stored(1, { body: "decrypted", envelope })],
      ["m2", stored(2, { unreadable: true, envelope })],
    ]);
    const incoming = [stored(1, { body: "", envelope }), stored(2, { body: "", envelope }), stored(3, { body: "", envelope }), stored(4, { kind: "system" })];
    const { reused, toOpen } = splitOpened(incoming, opened);
    expect([...reused.keys()]).toEqual(["m1"]);
    expect(reused.get("m1")?.body).toBe("decrypted");
    expect(toOpen.map((message) => message.id)).toEqual(["m2", "m3", "m4"]);
  });
});
