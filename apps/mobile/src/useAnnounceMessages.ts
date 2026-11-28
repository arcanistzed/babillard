import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo } from "react-native";
import type { ReadableMessage } from "./e2ee";

/** Messages a little older than opening the chat still count, in case the phone's clock runs ahead of the server's. */
const CLOCK_SLACK_MS = 5_000;

/** Reads out each message someone else sends while the chat is open, as "Name: message", for screen reader users. */
export function useAnnounceMessages(messages: ReadableMessage[], names: Map<string, string>, myId: string | undefined) {
  const [openedAt] = useState(() => Date.now());
  const seen = useRef(new Set<string>());
  useEffect(() => {
    const fresh: string[] = [];
    for (const message of messages) {
      if (seen.current.has(message.id)) continue;
      seen.current.add(message.id);
      // History and older pages arrive with earlier timestamps, so only what's new gets read out.
      if (message.kind !== "text" || message.unreadable || !message.senderId || message.senderId === myId || message.createdAt < openedAt - CLOCK_SLACK_MS) continue;
      const name = names.get(message.senderId);
      fresh.push(name ? `${name}: ${message.body}` : message.body);
    }
    if (fresh.length) AccessibilityInfo.announceForAccessibility(fresh.join(". "));
  }, [messages, names, myId, openedAt]);
}
