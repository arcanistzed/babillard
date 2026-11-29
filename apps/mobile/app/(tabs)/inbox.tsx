import type { InboxItem } from "@babillard/shared";
import { useQuery } from "@tanstack/react-query";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { api } from "@/api";
import { useAuth } from "@/auth";
import { CheckinPrompt } from "@/components/MeetupCard";
import { NotificationPrompt, usePushAsk } from "@/components/NotificationPrompt";
import { readingKeys, readMessage } from "@/e2ee";
import { describeWhen, timeLeft } from "@/format";
import { inviteToApp } from "@/invite";
import { flyerInk, fonts, useTheme } from "@/theme";
import { Avatar, Button, ErrorText, T } from "@/ui";
import { t } from "@/i18n";

/** The server only has ciphertext for the latest message, so the phone works out the preview itself. */
function usePreviews(items: InboxItem[] | undefined): Record<string, string> {
  const { me } = useAuth();
  const [previews, setPreviews] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!me || !items) return;
    let active = true;
    void readingKeys(me.id)
      .then((keys) => {
        const next: Record<string, string> = {};
        for (const item of items) {
          if (!item.lastMessageEnvelope || !item.lastMessageSenderId) continue;
          const message = { envelope: item.lastMessageEnvelope, senderId: item.lastMessageSenderId, seq: 0, id: item.id, body: "", kind: "text" as const, meetupId: null, createdAt: 0 };
          const opened = readMessage(message, item.id, keys);
          next[item.id] = opened.unreadable ? t("New message", "Nouveau message") : opened.body;
        }
        if (active) setPreviews(next);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [items, me]);
  return previews;
}

function Row({ item, preview }: { item: InboxItem; preview: string | null }) {
  const theme = useTheme();
  const expiring = item.expiresAt !== null;
  const unread = item.unreadCount > 0;
  const groupTint = flyerInk(undefined);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${item.title}. ${preview ?? ""}${unread ? t(`. ${item.unreadCount} unread`, `. ${item.unreadCount} ${item.unreadCount === 1 ? "message non lu" : "messages non lus"}`) : ""}`}
      onPress={() => router.push(`/chat/${item.id}`)}
      style={({ pressed }) => [styles.row, { borderBottomColor: theme.line, opacity: pressed ? 0.7 : 1 }]}
    >
      <Avatar name={item.title} url={item.avatarUrl} size={52} tint={item.kind === "group" ? groupTint : undefined} topic={item.kind === "group"} />
      <View style={styles.rowBody}>
        <T variant="heading" numberOfLines={1}>
          {item.title}
        </T>
        {item.kind === "direct" && item.topicTitle ? (
          <T variant="small" muted numberOfLines={1}>
            {item.topicTitle}
          </T>
        ) : null}
        {preview ? (
          <T numberOfLines={1} variant={unread ? "bodyBold" : "body"} muted={!unread}>
            {preview}
          </T>
        ) : null}
        {item.nextMeetupAt ? (
          <T variant="small" style={{ color: theme.good, fontFamily: fonts.bodyBold }}>
            {t("Meeting", "Rencontre")} {describeWhen(item.nextMeetupAt)}
          </T>
        ) : null}
        {expiring ? (
          <T variant="small" style={{ color: theme.accent, fontFamily: fonts.bodyBold }}>
            {t(`Say hi within ${timeLeft(item.expiresAt!)} or this chat closes`, `Dites bonjour d'ici ${timeLeft(item.expiresAt!)}, sinon cette discussion se ferme`)}
          </T>
        ) : null}
      </View>
      {unread ? (
        <View style={[styles.badge, { backgroundColor: theme.accent }]}>
          <T variant="small" style={{ color: theme.onAccent, fontFamily: fonts.bodyBold }}>
            {item.unreadCount}
          </T>
        </View>
      ) : null}
    </Pressable>
  );
}

export default function Inbox() {
  const inbox = useQuery({ queryKey: ["inbox"], queryFn: () => api.get<InboxItem[]>("/conversations") });
  const previews = usePreviews(inbox.data);
  const [askPush, doneAskingPush] = usePushAsk("chat", (inbox.data?.length ?? 0) > 0);
  // One question at a time: the most recent meetup this person hasn't said whether they went to. Older servers don't send it.
  const checkin = inbox.data?.filter((item) => item.checkin).sort((a, b) => b.checkin!.startsAt - a.checkin!.startsAt)[0];

  useFocusEffect(
    useCallback(() => {
      void inbox.refetch();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  return (
    <SafeAreaView edges={["top"]} style={styles.screen}>
      <FlatList
        data={inbox.data ?? []}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <Row item={item} preview={item.lastMessagePreview ?? previews[item.id] ?? null} />}
        refreshControl={<RefreshControl refreshing={inbox.isRefetching} onRefresh={() => void inbox.refetch()} />}
        ListHeaderComponent={
          <>
            <T variant="title" style={styles.title}>{t("Chats", "Discussions")}</T>
            {askPush ? (
              <View style={styles.pushPrompt}>
                <NotificationPrompt moment="chat" onDone={doneAskingPush} />
              </View>
            ) : null}
            {checkin?.checkin ? <CheckinPrompt key={checkin.checkin.meetupId} meetupId={checkin.checkin.meetupId} startsAt={checkin.checkin.startsAt} title={checkin.title} /> : null}
          </>
        }
        ListEmptyComponent={
          inbox.isPending ? (
            <ActivityIndicator accessibilityLabel={t("Loading your chats", "Chargement de vos discussions")} style={styles.loading} />
          ) : inbox.isError ? (
            <View style={styles.empty}>
              <ErrorText>{t("Couldn't load your chats. Check your connection.", "Impossible de charger vos discussions. Vérifiez votre connexion.")}</ErrorText>
              <Button label={t("Try again", "Réessayer")} kind="secondary" onPress={() => inbox.refetch()} />
            </View>
          ) : (
            <View style={styles.empty}>
              <T variant="heading">{t("No chats yet", "Aucune discussion pour l'instant")}</T>
              <T muted>{t("A group chat opens when 3 people near you join the same topic. A one-on-one chat opens when you and someone in People both say Let's talk.", "Une discussion de groupe s'ouvre quand 3 personnes près de vous rejoignent le même sujet. Une discussion à deux s'ouvre quand vous et quelqu'un dans Personnes dites tous les deux Parlons-en.")}</T>
              <Button label={t("Join a topic", "Rejoindre un sujet")} onPress={() => router.navigate("/deck")} />
              <Button label={t("Invite a friend", "Inviter quelqu'un")} kind="secondary" onPress={inviteToApp} />
            </View>
          )
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  title: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 14 },
  row: { flexDirection: "row", gap: 14, alignItems: "center", paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  rowBody: { flex: 1, gap: 1 },
  badge: { minWidth: 26, minHeight: 26, borderRadius: 13, paddingHorizontal: 7, alignItems: "center", justifyContent: "center" },
  empty: { padding: 20, gap: 12 },
  loading: { padding: 32 },
  pushPrompt: { paddingHorizontal: 20, paddingBottom: 14 },
});
