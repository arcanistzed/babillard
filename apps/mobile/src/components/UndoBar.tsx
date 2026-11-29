import { UNDO_SHOWN_MS } from "@babillard/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { api, friendlyError } from "@/api";
import type { SwipeDirection } from "@/components/SwipeDeck";
import { Button, T } from "@/ui";
import { t } from "@/i18n";

/** A screen reader needs time to reach the button, and the server still takes an undo for longer than the bar shows. */
const SCREEN_READER_SHOWN_MS = UNDO_SHOWN_MS * 3;

interface LastSwipe<T> {
  item: T;
  direction: SwipeDirection;
  /** The swipe's request. Undo waits for it, so a quick tap can't overtake the swipe it takes back. */
  saved: Promise<unknown>;
  key: number;
}

/**
 * Keeps the latest swipe so it can be taken back. `undoPath` is the server route that reverses it, and `restore`
 * puts the card back once the server agrees.
 */
export function useSwipeUndo<T>({ undoPath, restore }: { undoPath: (item: T) => string; restore: (item: T) => void }) {
  const [last, setLast] = useState<LastSwipe<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const counter = useRef(0);
  const latest = useRef({ undoPath, restore });
  useEffect(() => {
    latest.current = { undoPath, restore };
  }, [undoPath, restore]);

  /** Offers to undo a swipe. Returns a key for `withdraw`. */
  const offer = useCallback((item: T, direction: SwipeDirection, saved: Promise<unknown>) => {
    counter.current += 1;
    const key = counter.current;
    setError(null);
    setLast({ item, direction, saved, key });
    return key;
  }, []);

  /** Stops offering an undo, when the swipe failed or led to a match or a group, which stay. */
  const withdraw = useCallback((key: number) => setLast((current) => (current?.key === key ? null : current)), []);
  const dismiss = useCallback(() => setLast(null), []);
  const clearError = useCallback(() => setError(null), []);

  const undo = useCallback(async () => {
    if (!last) return;
    setLast(null);
    try {
      await last.saved;
    } catch {
      // The swipe never saved, and the screen already put the card back.
      return;
    }
    try {
      await api.post(latest.current.undoPath(last.item));
    } catch (caught) {
      setError(friendlyError(caught));
      return;
    }
    latest.current.restore(last.item);
  }, [last]);

  return { last, error, offer, withdraw, dismiss, undo, clearError };
}

/** Says what a swipe did and offers to take it back for a few seconds. Give it a new key for each swipe. */
export function UndoBar({ message, onUndo, onExpire }: { message: string; onUndo: () => void; onExpire: () => void }) {
  const expire = useRef(onExpire);
  useEffect(() => {
    expire.current = onExpire;
  }, [onExpire]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const start = (screenReader: boolean) => {
      if (!cancelled) timer = setTimeout(() => expire.current(), screenReader ? SCREEN_READER_SHOWN_MS : UNDO_SHOWN_MS);
    };
    AccessibilityInfo.isScreenReaderEnabled().then(start, () => start(false));
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  return (
    // No fade-out: a fading bar still looks tappable but no longer takes taps, so a late Undo was silently lost.
    <Animated.View entering={FadeIn.duration(150)} style={styles.bar} accessibilityLiveRegion="polite">
      <View style={styles.text}>
        <T variant="bodyBold" numberOfLines={2}>
          {message}
        </T>
      </View>
      <Button label={t("Undo", "Annuler")} kind="secondary" onPress={onUndo} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", gap: 12 },
  text: { flex: 1 },
});
