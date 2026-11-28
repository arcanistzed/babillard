import { File, Paths } from "expo-file-system";

/**
 * Messages someone deleted for themselves. They stay on the server and on everyone else's
 * phones; this phone just stops showing them. Kept in one small file, per account and chat.
 */
const MAX_PER_CHAT = 1000;

type Store = Record<string, string[]>;

let cache: Store | null = null;

function file(): File {
  return new File(Paths.document, "hidden-messages.json");
}

function load(): Store {
  if (cache) return cache;
  try {
    const stored = file();
    cache = stored.exists ? (JSON.parse(stored.textSync()) as Store) : {};
  } catch {
    cache = {};
  }
  return cache;
}

const keyFor = (userId: string, conversationId: string) => `${userId}:${conversationId}`;

export function hiddenIn(userId: string, conversationId: string): Set<string> {
  return new Set(load()[keyFor(userId, conversationId)] ?? []);
}

export function hideMessage(userId: string, conversationId: string, messageId: string): void {
  const store = load();
  const key = keyFor(userId, conversationId);
  const ids = (store[key] ?? []).filter((id) => id !== messageId);
  store[key] = [...ids, messageId].slice(-MAX_PER_CHAT);
  try {
    file().writeSync(JSON.stringify(store));
  } catch {
    // Still hidden until the app restarts.
  }
}
