import { Ionicons } from "@expo/vector-icons";
import type { ConversationDetail } from "@babillard/shared";
import { useQuery } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { memo, useCallback, useMemo, useRef, useState, type ComponentRef } from "react";
import { ActivityIndicator, Alert, FlatList, Pressable, ScrollView, StyleSheet, TextInput, View, type AccessibilityActionEvent, type AlertButton } from "react-native";
import Animated, { FadeInUp } from "react-native-reanimated";
import { api } from "@/api";
import { useAuth } from "@/auth";
import { MeetupCard } from "@/components/MeetupCard";
import { messageTime, timeLeft } from "@/format";
import { haptics } from "@/haptics";
import { fonts, useTheme } from "@/theme";
import { Chip, KeyboardScreen, LoadError, T, useBottomPadding } from "@/ui";
import { useAnnounceMessages } from "@/useAnnounceMessages";
import { useChat, type LocalMessage } from "@/useChat";
import { isFrench, t } from "@/i18n";

const SAME_RUN_MS = 5 * 60 * 1000;
const NOT_SENT = t("Not sent. Tap to retry.", "Non envoyé. Touchez pour réessayer.");
const UNREADABLE = t("Sent before you signed in on this phone", "Envoyé avant votre connexion sur ce téléphone");
const COPY = t("Copy", "Copier");
const REPORT = t("Report this message", "Signaler ce message");
const DELETE_FOR_ME = t("Delete for me", "Supprimer pour moi");
const DISCARD = t("Discard", "Abandonner");
const CANCEL = t("Cancel", "Annuler");

type MessageAction = "copy" | "report" | "delete" | "discard";

/** What can be done with a message, in the order the menu shows them. Android dialogs fit three buttons, Cancel included. */
function actionsFor(message: LocalMessage, mine: boolean): MessageAction[] {
  const actions: MessageAction[] = [];
  if (!message.unreadable && message.body) actions.push("copy");
  if (mine && message.failed) actions.push("discard");
  else if (mine && !message.pending) actions.push("delete");
  else if (!mine && message.senderId) actions.push("report");
  return actions;
}

const ACTION_LABELS: Record<MessageAction, string> = { copy: COPY, report: REPORT, delete: DELETE_FOR_ME, discard: DISCARD };

interface Row {
  item: LocalMessage;
  startsRun: boolean;
  endsRun: boolean;
}

interface MessageRowProps {
  item: LocalMessage;
  mine: boolean;
  name: string;
  showName: boolean;
  endsRun: boolean;
  animate: boolean;
  onAction: (message: LocalMessage, action?: MessageAction) => void;
  onRetry: (message: LocalMessage) => void;
}

/** One bubble. Memoised, so a new message or a keystroke doesn't redraw every row on screen. */
const MessageRow = memo(function MessageRow({ item, mine, name, showName, endsRun, animate, onAction, onRetry }: MessageRowProps) {
  const theme = useTheme();
  const actions = actionsFor(item, mine);
  const onAccessibilityAction = (event: AccessibilityActionEvent) => onAction(item, event.nativeEvent.actionName as MessageAction);
  return (
    // An inverted list flips its cells, so entering "from above" shows as rising from the composer.
    <Animated.View entering={animate ? FadeInUp.duration(180) : undefined}>
      <Pressable
        onLongPress={actions.length ? () => onAction(item) : undefined}
        onPress={item.failed ? () => onRetry(item) : undefined}
        accessibilityRole={item.failed ? "button" : undefined}
        // Screen reader users reach these through the actions menu rather than a long press.
        accessibilityActions={actions.length ? actions.map((action) => ({ name: action, label: ACTION_LABELS[action] })) : undefined}
        onAccessibilityAction={onAccessibilityAction}
        accessibilityLabel={`${mine ? t("You", "Vous") : name}: ${item.unreadable ? UNREADABLE : item.body}. ${item.failed ? NOT_SENT : messageTime(item.createdAt)}`}
        style={[styles.bubbleRow, mine ? styles.bubbleRowMine : null]}
      >
        <View style={[styles.bubble, mine ? { backgroundColor: theme.ink } : { backgroundColor: theme.surface, borderColor: theme.line, borderWidth: 1 }, item.pending && !item.failed ? styles.pending : null]}>
          {showName ? (
            <T variant="small" style={{ fontFamily: fonts.bodyBold }}>
              {name}
            </T>
          ) : null}
          {item.unreadable ? (
            <T variant="small" style={[styles.unreadable, mine ? { color: theme.paper } : { color: theme.muted }]}>
              {UNREADABLE}
            </T>
          ) : (
            <T style={mine ? { color: theme.paper } : undefined}>{item.body}</T>
          )}
        </View>
        {item.failed ? (
          <T variant="small" style={{ color: theme.danger }}>
            {NOT_SENT}
          </T>
        ) : endsRun && !item.pending ? (
          <T variant="small" muted style={styles.time}>
            {messageTime(item.createdAt)}
          </T>
        ) : null}
      </Pressable>
    </Animated.View>
  );
});

/** Holds the draft, so typing redraws only the composer and not the message list. */
function Composer({ conversationId, openers, onSend }: { conversationId: string; openers: string[]; onSend: (text: string) => boolean }) {
  const theme = useTheme();
  const bottomPadding = useBottomPadding();
  const [draft, setDraft] = useState("");
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const canSend = draft.trim().length > 0;

  const submit = () => {
    if (onSend(draft)) setDraft("");
  };

  return (
    <View style={[styles.composerArea, { borderTopColor: theme.line, backgroundColor: theme.paper, paddingBottom: bottomPadding }]}>
      {openers.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.openers} keyboardShouldPersistTaps="handled">
          {openers.map((opener) => (
            // Puts the line in the box to edit or send, so a stray tap doesn't send it.
            <Chip
              key={opener}
              role="button"
              label={opener}
              accessibilityHint={t("Puts it in your message, ready to edit or send", "L'ajoute à votre message, prêt à modifier ou à envoyer")}
              onPress={() => {
                setDraft(opener);
                input.current?.focus();
              }}
            />
          ))}
        </ScrollView>
      ) : null}
      <View style={styles.composer}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Propose a meetup", "Proposer une rencontre")}
          onPress={() => router.push({ pathname: "/meetup/new", params: { conversationId } })}
          hitSlop={4}
          style={[styles.meetButton, { backgroundColor: theme.accent }]}
        >
          <Ionicons name="calendar" size={18} color={theme.onAccent} />
          <T variant="small" style={{ color: theme.onAccent, fontFamily: fonts.bodyBold }}>
            {t("Meet up", "Se voir")}
          </T>
        </Pressable>
        <TextInput
          ref={input}
          value={draft}
          onChangeText={setDraft}
          placeholder={t("Write a message", "Écrire un message")}
          placeholderTextColor={theme.muted}
          accessibilityLabel={t("Write a message", "Écrire un message")}
          multiline
          maxLength={4000}
          style={[styles.input, { color: theme.ink, backgroundColor: theme.surface, borderColor: theme.control, fontFamily: fonts.body }]}
        />
        <Pressable accessibilityRole="button" accessibilityLabel={t("Send", "Envoyer")} accessibilityState={{ disabled: !canSend }} disabled={!canSend} onPress={submit} hitSlop={6} style={[styles.send, { opacity: canSend ? 1 : 0.35 }]}>
          <Ionicons name="send" size={24} color={theme.ink} />
        </Pressable>
      </View>
    </View>
  );
}

export default function Chat() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me } = useAuth();
  const theme = useTheme();
  const myId = me?.id;

  const conversation = useQuery({ queryKey: ["conversation", id], queryFn: () => api.get<ConversationDetail>(`/conversations/${id}`) });
  const onRemoved = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/inbox");
  }, []);
  const { messages, loaded, send, discard, hide, loadOlder } = useChat(id, myId, onRemoved);

  // Only messages that arrive while the chat is open slide in. History just appears.
  const [openedAt] = useState(() => Date.now());
  const detail = conversation.data;
  const isGroup = detail?.kind === "group";
  const names = useMemo(() => new Map(detail?.members.map((member) => [member.id, member.displayName]) ?? []), [detail]);
  useAnnounceMessages(messages, names, me?.id);
  const hasOwnMessage = messages.some((message) => message.kind === "text");
  // A meetup posts a message when it's proposed, confirmed, or cancelled. The card always shows its current state, so one is enough.
  // The list is newest first. A name goes over the first message of each run from one person, and a time under the last.
  const rows = useMemo(() => {
    const seenMeetups = new Set<string>();
    const reversed = [...messages].reverse().filter((message) => {
      if (message.kind !== "meetup" || !message.meetupId) return true;
      if (seenMeetups.has(message.meetupId)) return false;
      seenMeetups.add(message.meetupId);
      return true;
    });
    return reversed.map((item, index): Row => {
      const next = reversed[index - 1];
      const previous = reversed[index + 1];
      const startsRun = !previous || previous.senderId !== item.senderId || previous.kind !== "text" || item.createdAt - previous.createdAt > SAME_RUN_MS;
      const endsRun = !next || next.senderId !== item.senderId || next.kind !== "text" || next.createdAt - item.createdAt > SAME_RUN_MS;
      return { item, startsRun, endsRun };
    });
  }, [messages]);

  const sendText = useCallback(
    (text: string) => {
      const body = text.trim();
      if (!body || !myId) return false;
      send(body, myId);
      haptics.tap();
      return true;
    },
    [myId, send],
  );

  const onRetry = useCallback((message: LocalMessage) => {
    if (myId && message.clientId) send(message.body, myId, message.clientId);
  }, [myId, send]);

  const onAction = useCallback(
    (message: LocalMessage, chosen?: MessageAction) => {
      const mine = message.senderId === myId;
      const name = message.senderId ? (names.get(message.senderId) ?? t("this person", "cette personne")) : "";
      const run = (action: MessageAction) => {
        if (action === "copy") {
          void Clipboard.setStringAsync(message.body).then(() => haptics.tap()).catch(() => undefined);
        } else if (action === "report" && message.senderId) {
          router.push({ pathname: "/report", params: { targetUserId: message.senderId, name, conversationId: id, messageId: message.id } });
        } else if (action === "delete") {
          Alert.alert(t("Delete this message for you?", "Supprimer ce message pour vous ?"), t("Others in the chat will still see it.", "Les autres personnes de la discussion le verront encore."), [
            { text: CANCEL, style: "cancel" },
            { text: DELETE_FOR_ME, style: "destructive", onPress: () => hide(message.id) },
          ]);
        } else if (action === "discard" && message.clientId) {
          discard(message.clientId);
        }
      };
      if (chosen) {
        run(chosen);
        return;
      }
      const actions = actionsFor(message, mine);
      if (!actions.length) return;
      const title = mine ? t("Your message", "Votre message") : t(`Message from ${name}`, `Message de ${name}`);
      const buttons: AlertButton[] = actions.map((action) => ({ text: ACTION_LABELS[action], style: action === "delete" || action === "discard" ? "destructive" : "default", onPress: () => run(action) }));
      Alert.alert(title, undefined, [...buttons, { text: CANCEL, style: "cancel" }]);
    },
    [discard, hide, id, myId, names],
  );

  const renderItem = useCallback(
    ({ item: row }: { item: Row }) => {
      const { item } = row;
      if (item.kind === "meetup" && item.meetupId) return <MeetupCard id={item.meetupId} />;
      if (item.kind === "system") {
        return (
          <View style={styles.system}>
            <T variant="small" muted style={styles.systemText}>
              {isFrench && item.bodyFr ? item.bodyFr : item.body}
            </T>
          </View>
        );
      }
      const mine = item.senderId === myId;
      const name = item.senderId ? (names.get(item.senderId) ?? t("Former member", "Ex-membre")) : "";
      return (
        <MessageRow
          item={item}
          mine={mine}
          name={name}
          showName={!mine && row.startsRun && isGroup}
          endsRun={row.endsRun}
          animate={item.createdAt >= openedAt}
          onAction={onAction}
          onRetry={onRetry}
        />
      );
    },
    [isGroup, myId, names, onAction, onRetry, openedAt],
  );

  const keyExtractor = useCallback((row: Row) => row.item.clientId ?? row.item.id, []);
  const onEndReached = useCallback(() => void loadOlder().catch(() => undefined), [loadOlder]);
  const openers = useMemo(() => (!hasOwnMessage ? (detail?.suggestedOpeners ?? []) : []), [detail, hasOwnMessage]);

  return (
    <KeyboardScreen>
      <Stack.Screen
        options={{
          title: detail?.title ?? "",
          headerRight: () => (
            <Pressable accessibilityRole="button" accessibilityLabel={t("About this chat", "À propos de cette discussion")} onPress={() => router.push(`/chat/${id}/info`)} style={styles.infoButton}>
              <Ionicons name="information-circle-outline" size={26} color={theme.ink} />
            </Pressable>
          ),
        }}
      />

      {detail?.expiresAt && !hasOwnMessage ? (
        <View style={[styles.banner, { backgroundColor: theme.accent }]}>
          <T variant="small" style={{ color: theme.onAccent, fontFamily: fonts.bodyBold }}>
            {t(`Say hi within ${timeLeft(detail.expiresAt)} or this chat closes`, `Dites bonjour d'ici ${timeLeft(detail.expiresAt)}, sinon cette discussion se ferme`)}
          </T>
        </View>
      ) : null}

      {conversation.isError && !detail && messages.length === 0 ? (
        <View style={styles.loading}>
          <LoadError message={t("Couldn't load this chat. Check your connection.", "Impossible de charger cette discussion. Vérifiez votre connexion.")} onRetry={() => void conversation.refetch()} />
        </View>
      ) : !loaded ? (
        <ActivityIndicator accessibilityLabel={t("Loading messages", "Chargement des messages")} size="large" style={styles.loading} />
      ) : (
        <FlatList
          inverted
          data={rows}
          keyExtractor={keyExtractor}
          renderItem={renderItem}
          onEndReached={onEndReached}
          onEndReachedThreshold={0.3}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
        />
      )}

      <Composer conversationId={id} openers={openers} onSend={sendText} />
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  loading: { flex: 1 },
  banner: { paddingHorizontal: 16, paddingVertical: 8 },
  list: { paddingVertical: 12, flexGrow: 1 },
  system: { paddingHorizontal: 28, paddingVertical: 8 },
  systemText: { textAlign: "center" },
  bubbleRow: { paddingHorizontal: 12, paddingVertical: 3, alignItems: "flex-start" },
  bubbleRowMine: { alignItems: "flex-end" },
  bubble: { maxWidth: "82%", borderRadius: 16, paddingHorizontal: 14, paddingVertical: 8 },
  pending: { opacity: 0.6 },
  unreadable: { fontStyle: "italic" },
  time: { fontSize: 12, lineHeight: 16, marginTop: 2, marginHorizontal: 4 },
  composerArea: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8 },
  // Padding rather than hitSlop: the header slot is only as big as its content, and Android drops touches outside it. 26 + 2 × 11 = 48dp.
  infoButton: { padding: 11 },
  openers: { gap: 8, paddingHorizontal: 12, paddingTop: 4, paddingBottom: 8 },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: 8, paddingHorizontal: 10 },
  meetButton: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: 44, paddingHorizontal: 11, borderRadius: 12 },
  input: { flex: 1, minHeight: 44, maxHeight: 120, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 10, fontSize: 16 },
  send: { minHeight: 44, minWidth: 40, alignItems: "center", justifyContent: "center" },
});
