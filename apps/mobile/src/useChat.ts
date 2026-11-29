import type { ChatMessage, ConversationDetail, InboxItem, ServerSocketEvent } from "@babillard/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { api, ApiError, openConversationSocket } from "./api";
import { addPending, advance, catchUpStep, discard as discardMessage, markFailed, merge, newestSeq, optimistic, splitOpened, startsHttp, type LocalMessage, type SendEvent, type SendPhase } from "./chatState";
import { ensureDeviceKey, readingKeys, readMessage, sealFor } from "./e2ee";
import { hiddenIn, hideMessage } from "./hiddenMessages";

export type { LocalMessage } from "./chatState";

const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 15000;
const REMOVED_CLOSE_CODE = 4001;
/** If the server hasn't echoed a message by now, send it over HTTP. The clientId stops it being stored twice. */
const ECHO_TIMEOUT_MS = 5000;
/** The server answers "ping" with "pong" without waking up, and stops counting a socket that goes quiet as a reason to skip a push. */
const HEARTBEAT_MS = 25_000;
/** A socket that has heard nothing, not even a pong, for this long is dead. Reconnect rather than wait for the phone to notice. */
const SILENT_SOCKET_MS = 60_000;
/** Reading a chat posts at most this often while messages keep arriving. */
const READ_INTERVAL_MS = 2000;

function newClientId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseEvent(raw: unknown): ServerSocketEvent | null {
  try {
    return JSON.parse(String(raw)) as ServerSocketEvent;
  } catch {
    return null;
  }
}

export function useChat(conversationId: string, myId: string | undefined, onRemoved: () => void) {
  const queryClient = useQueryClient();
  const [messages, setMessages] = useState<LocalMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [connected, setConnected] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [hidden, setHidden] = useState<Set<string>>(() => (myId ? hiddenIn(myId, conversationId) : new Set()));
  const socket = useRef<WebSocket | null>(null);
  const latest = useRef<LocalMessage[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const unsent = useRef(new Map<string, string>());
  const phases = useRef(new Map<string, SendPhase>());
  /** Messages this screen has already decrypted, by id, so a refresh doesn't open them again. */
  const opened = useRef(new Map<string, LocalMessage>());
  const sendOverHttpRef = useRef<((body: string, clientId: string) => Promise<void>) | null>(null);
  const readTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastRead = useRef(0);

  useEffect(() => {
    latest.current = messages;
  }, [messages]);

  useEffect(() => {
    // The account can load after the screen opens.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (myId) setHidden(hiddenIn(myId, conversationId));
  }, [conversationId, myId]);

  const members = useCallback(
    async (fresh = false) => {
      const detail = await queryClient.fetchQuery({
        queryKey: ["conversation", conversationId],
        queryFn: () => api.get<ConversationDetail>(`/conversations/${conversationId}`),
        staleTime: fresh ? 0 : 60_000,
      });
      return detail.members;
    },
    [conversationId, queryClient],
  );

  const read = useCallback(
    async (incoming: ChatMessage[]): Promise<LocalMessage[]> => {
      if (!myId || !incoming.some((message) => message.envelope)) return incoming;
      const { reused, toOpen } = splitOpened(incoming, opened.current);
      if (!toOpen.some((message) => message.envelope)) return incoming.map((message) => reused.get(message.id) ?? message);
      const keys = await readingKeys(myId);
      const roster = await members();
      let fresh = toOpen.map((message) => readMessage(message, conversationId, keys, roster));
      // Someone may have signed in on a new phone since this list was fetched.
      if (fresh.some((message) => message.unreadable && keys.some((key) => message.envelope?.keys[key.publicKey]))) {
        const newest = await members(true);
        fresh = toOpen.map((message) => readMessage(message, conversationId, keys, newest));
      }
      for (const message of fresh) if (message.envelope && !message.unreadable) opened.current.set(message.id, message);
      const byId = new Map(fresh.map((message) => [message.id, message]));
      return incoming.map((message) => reused.get(message.id) ?? byId.get(message.id) ?? message);
    },
    [conversationId, members, myId],
  );

  const postRead = useCallback(() => {
    readTimer.current = null;
    lastRead.current = Date.now();
    void api
      .post(`/conversations/${conversationId}/read`)
      .then(() =>
        queryClient.setQueryData<InboxItem[]>(["inbox"], (items) => items?.map((item) => (item.id === conversationId && item.unreadCount !== 0 ? { ...item, unreadCount: 0 } : item))),
      )
      .catch(() => undefined);
  }, [conversationId, queryClient]);

  /** Marks the chat read now, or once a burst of incoming messages settles. */
  const markRead = useCallback(() => {
    if (readTimer.current) return;
    const wait = lastRead.current + READ_INTERVAL_MS - Date.now();
    if (wait <= 0) postRead();
    else readTimer.current = setTimeout(postRead, wait);
  }, [postRead]);

  useEffect(
    () => () => {
      // Leaving with a read still waiting sends it now, so the inbox doesn't show this chat as unread.
      if (readTimer.current) {
        clearTimeout(readTimer.current);
        postRead();
      }
    },
    [postRead],
  );

  /** The newest page on first load. After that, everything since the newest message this phone has, so a reconnect leaves no gap. */
  const refresh = useCallback(async () => {
    const path = `/conversations/${conversationId}/messages`;
    let after = newestSeq(latest.current);
    if (after === undefined) {
      const history = await read(await api.get<ChatMessage[]>(path));
      setMessages((current) => merge(current, history));
    } else {
      const missed: ChatMessage[] = [];
      for (let pages = 1; ; pages += 1) {
        const page: ChatMessage[] = await api.get<ChatMessage[]>(`${path}?after=${after}`);
        missed.push(...page);
        const next = catchUpStep(page, pages);
        if (next === "done") break;
        if (next === "too-far") {
          // Too much was missed to page through. Start again from the newest page and let scrolling back fill in the rest.
          const newest = await read(await api.get<ChatMessage[]>(path));
          setMessages((current) => merge(current.filter((message) => message.pending), newest));
          setHasMore(true);
          missed.length = 0;
          break;
        }
        after = page[page.length - 1]!.seq;
      }
      if (missed.length) {
        const history = await read(missed);
        setMessages((current) => merge(current, history));
      }
    }
    setLoaded(true);
    markRead();
  }, [conversationId, markRead, read]);

  /** Moves one outgoing message along. Stepping into "http" posts it; reaching "stored" or "failed" clears what was kept for it. */
  const step = useCallback((clientId: string, event: SendEvent) => {
    const before = phases.current.get(clientId);
    const after = advance(before, event);
    if (after === before) return;
    if (after === undefined) phases.current.delete(clientId);
    else phases.current.set(clientId, after);
    if (after !== "socket") {
      const timer = timers.current.get(clientId);
      if (timer) clearTimeout(timer);
      timers.current.delete(clientId);
    }
    if (startsHttp(before, after)) {
      const body = unsent.current.get(clientId);
      if (body !== undefined) void sendOverHttpRef.current?.(body, clientId);
    } else if (after === "stored") {
      unsent.current.delete(clientId);
      phases.current.delete(clientId);
    } else if (after === "failed") {
      setMessages((current) => markFailed(current, clientId));
    }
  }, []);

  useEffect(() => {
    let closed = false;
    // The server pushes only to people without an open socket, so a socket left open
    // in the background would swallow notifications. Close it there and reopen on return.
    let paused = AppState.currentState === "background";
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;

    function stopHeartbeat() {
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = undefined;
    }

    function reconnectLater() {
      if (closed || paused) return;
      attempt += 1;
      if (retry) clearTimeout(retry);
      retry = setTimeout(connect, Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS));
    }

    /** Gives up on a socket that went silent. Its own close event may come much later, and is ignored. */
    function abandon(ws: WebSocket) {
      if (socket.current !== ws) return;
      stopHeartbeat();
      socket.current = null;
      setConnected(false);
      try {
        ws.close();
      } catch {
        // Already closing.
      }
      reconnectLater();
    }

    function connect() {
      const ws = openConversationSocket(conversationId);
      socket.current = ws;
      let heardAt = Date.now();
      ws.onopen = () => {
        if (socket.current !== ws) return;
        attempt = 0;
        heardAt = Date.now();
        setConnected(true);
        stopHeartbeat();
        heartbeat = setInterval(() => {
          if (socket.current !== ws) return;
          if (Date.now() - heardAt > SILENT_SOCKET_MS) {
            abandon(ws);
            return;
          }
          try {
            ws.send("ping");
          } catch {
            abandon(ws);
          }
        }, HEARTBEAT_MS);
        // Catches anything sent while this phone was offline.
        void refresh().catch(() => undefined);
      };
      ws.onmessage = (event) => {
        if (socket.current !== ws) return;
        heardAt = Date.now();
        if (event.data === "pong") return;
        const data = parseEvent(event.data);
        if (!data) return;
        if (data.type === "message") {
          if (data.message.clientId) step(data.message.clientId, "echoed");
          void read([data.message])
            .then((openedMessages) => setMessages((current) => merge(current, openedMessages)))
            .catch(() => undefined);
          markRead();
          if (data.message.kind === "meetup") void queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] });
        } else if (data.type === "meetup") {
          void queryClient.invalidateQueries({ queryKey: ["meetup", data.meetup.id] });
          void queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] });
        } else if (data.type === "error" && data.clientId) {
          // Someone joined or got a new phone. HTTP re-encrypts with the latest list straight away.
          step(data.clientId, "rejected");
        }
      };
      ws.onclose = (event) => {
        if (socket.current !== ws) return;
        stopHeartbeat();
        socket.current = null;
        setConnected(false);
        if (closed || paused) return;
        if (event.code === REMOVED_CLOSE_CODE) {
          onRemoved();
          return;
        }
        reconnectLater();
      };
    }

    // This only sets state after the fetch finishes, which the rule can't see through the callback.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh().catch((error) => {
      setLoaded(true);
      if (error instanceof ApiError && (error.status === 404 || error.status === 410)) {
        closed = true;
        onRemoved();
      }
    });
    if (!paused) connect();
    const appState = AppState.addEventListener("change", (state) => {
      if (closed) return;
      if (state === "background" && !paused) {
        paused = true;
        if (retry) clearTimeout(retry);
        stopHeartbeat();
        socket.current?.close();
      } else if (state === "active" && paused) {
        paused = false;
        attempt = 0;
        connect();
      }
    });

    const pendingTimers = timers.current;
    return () => {
      closed = true;
      appState.remove();
      if (retry) clearTimeout(retry);
      stopHeartbeat();
      socket.current?.close();
      socket.current = null;
      for (const timer of pendingTimers.values()) clearTimeout(timer);
      pendingTimers.clear();
    };
    // onRemoved is stable for the life of the screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, queryClient, read, refresh, markRead, step]);

  const seal = useCallback(
    async (body: string, senderId: string, fresh = false) => {
      const me = await ensureDeviceKey(senderId);
      return sealFor(body, conversationId, senderId, me, await members(fresh));
    },
    [conversationId, members],
  );

  const sendOverHttp = useCallback(
    async (body: string, clientId: string) => {
      if (!myId) return;
      const post = async (fresh: boolean) => {
        const message = await api.post<ChatMessage>(`/conversations/${conversationId}/messages`, { envelope: await seal(body, myId, fresh), clientId });
        step(clientId, "http-stored");
        const openedMessages = await read([message]);
        setMessages((current) => merge(current, openedMessages));
      };
      try {
        try {
          await post(true);
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 409)) throw error;
          await post(true);
        }
      } catch {
        step(clientId, "http-failed");
      }
    },
    [conversationId, myId, read, seal, step],
  );
  useEffect(() => {
    sendOverHttpRef.current = sendOverHttp;
  }, [sendOverHttp]);

  const send = useCallback(
    (body: string, senderId: string, reuseClientId?: string) => {
      const clientId = reuseClientId ?? newClientId();
      setMessages((current) => addPending(current, optimistic(body, senderId, clientId)));
      unsent.current.set(clientId, body);
      step(clientId, "start");

      const ws = socket.current;
      if (ws?.readyState === WebSocket.OPEN) {
        void seal(body, senderId)
          .then((envelope) => {
            ws.send(JSON.stringify({ type: "send", envelope, clientId }));
            step(clientId, "sent-on-socket");
            timers.current.set(
              clientId,
              setTimeout(() => step(clientId, "echo-timeout"), ECHO_TIMEOUT_MS),
            );
          })
          .catch(() => step(clientId, "no-socket"));
      } else {
        step(clientId, "no-socket");
      }
    },
    [seal, step],
  );

  /** Drops a message that failed to send. */
  const discard = useCallback((clientId: string) => {
    unsent.current.delete(clientId);
    phases.current.delete(clientId);
    setMessages((current) => discardMessage(current, clientId));
  }, []);

  /** Hides a message on this phone only. */
  const hide = useCallback(
    (messageId: string) => {
      if (!myId) return;
      hideMessage(myId, conversationId, messageId);
      setHidden((current) => new Set(current).add(messageId));
    },
    [conversationId, myId],
  );

  const loadOlder = useCallback(async () => {
    const oldest = messages.find((message) => !message.pending);
    if (!oldest || !hasMore) return;
    const older = await read(await api.get<ChatMessage[]>(`/conversations/${conversationId}/messages?before=${oldest.seq}`));
    if (older.length === 0) setHasMore(false);
    setMessages((current) => merge(current, older));
  }, [conversationId, hasMore, messages, read]);

  const visible = useMemo(() => (hidden.size ? messages.filter((message) => !hidden.has(message.id)) : messages), [hidden, messages]);

  return { messages: visible, loaded, connected, send, discard, hide, loadOlder };
}
