import { securityCode, type ConversationDetail, type Stance } from "@babillard/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { api, friendlyError } from "@/api";
import { useAuth } from "@/auth";
import { inviteToTopic } from "@/invite";
import { fonts, useTheme } from "@/theme";
import { Avatar, Button, ErrorText, LoadError, T, Toggle, useScrollPadding } from "@/ui";
import { t } from "@/i18n";

const STANCE_LABELS: Record<Stance, string> = { for: t("For", "Pour"), against: t("Against", "Contre"), unsure: t("Not sure", "J'hésite") };

function StanceSpread({ spread }: { spread: Record<Stance, number> }) {
  const theme = useTheme();
  const total = spread.for + spread.against + spread.unsure;
  if (total === 0) return null;
  const shades: Record<Stance, string> = { for: theme.ink, against: theme.accent, unsure: theme.line };
  const stances = Object.keys(STANCE_LABELS) as Stance[];
  return (
    <View style={styles.section}>
      <T variant="heading">{t("Where the group leaned when it formed", "Les positions du groupe à sa formation")}</T>
      <View style={styles.bar} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {stances.map((stance) => (spread[stance] > 0 ? <View key={stance} style={{ flex: spread[stance], backgroundColor: shades[stance] }} /> : null))}
      </View>
      <T muted>{stances.map((stance) => `${STANCE_LABELS[stance]}: ${spread[stance]}`).join(". ")}.</T>
    </View>
  );
}

export default function ChatInfo() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me } = useAuth();
  const theme = useTheme();
  const queryClient = useQueryClient();
  const padding = useScrollPadding();
  const [error, setError] = useState<string | null>(null);
  const conversation = useQuery({ queryKey: ["conversation", id], queryFn: () => api.get<ConversationDetail>(`/conversations/${id}`) });
  const mute = useMutation({
    mutationFn: (muted: boolean) => api.post(`/conversations/${id}/mute`, { muted }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["conversation", id] }),
    onMutate: () => setError(null),
    onError: (caught) => setError(friendlyError(caught)),
  });
  const detail = conversation.data;
  if (conversation.isPending) return <ActivityIndicator accessibilityLabel={t("Loading chat details", "Chargement des détails")} size="large" style={styles.loading} />;
  if (!detail) return <LoadError message={t("Couldn't load this chat. Check your connection.", "Impossible de charger cette discussion. Vérifiez votre connexion.")} onRetry={() => void conversation.refetch()} />;

  function confirmLeave() {
    Alert.alert(
      t("Leave this group?", "Quitter ce groupe?"),
      t(
        "You won't be able to come back to it. You'll go back on the waiting list for a new group on this topic. To stop waiting, leave the topic in Your topics.",
        "Vous ne pourrez pas y revenir. Vous retournerez sur la liste d'attente pour un nouveau groupe sur ce sujet. Pour ne plus attendre, quittez le sujet dans Vos sujets.",
      ),
      [
      { text: t("Stay", "Rester"), style: "cancel" },
      {
        text: t("Leave group", "Quitter le groupe"),
        style: "destructive",
        onPress: async () => {
          setError(null);
          try {
            await api.post(`/conversations/${id}/leave`);
          } catch (caught) {
            setError(friendlyError(caught));
            return;
          }
          await queryClient.invalidateQueries({ queryKey: ["inbox"] });
          router.replace("/inbox");
        },
      },
    ]);
  }

  function confirmEnd() {
    const name = detail?.members.find((member) => member.id !== me?.id)?.displayName ?? t("They", "Cette personne");
    Alert.alert(
      t("End this chat?", "Mettre fin à cette discussion?"),
      t(
        `Neither of you can write here anymore, and it leaves both your chats. ${name} won't be told or blocked. You won't see each other in People for 30 days, and after that you'd both have to say yes again. To stay apart for good, block instead.`,
        `Aucun de vous deux ne pourra plus écrire ici, et la discussion disparaîtra de vos discussions. Aucun avis ne sera envoyé à ${name}, et personne ne sera bloqué. Vous ne vous verrez plus dans Personnes pendant 30 jours; ensuite, il faudrait que vous disiez oui tous les deux. Pour ne plus jamais vous croiser, bloquez plutôt cette personne.`,
      ),
      [
        { text: t("Keep chatting", "Continuer"), style: "cancel" },
        {
          text: t("End chat", "Mettre fin"),
          style: "destructive",
          onPress: async () => {
            setError(null);
            try {
              await api.post(`/conversations/${id}/end`);
            } catch (caught) {
              setError(friendlyError(caught));
              return;
            }
            await queryClient.invalidateQueries({ queryKey: ["inbox"] });
            router.replace("/inbox");
          },
        },
      ],
    );
  }

  const blockedNames =detail.members.filter((member) => member.blockedByMe).map((member) => member.displayName);

  return (
    <ScrollView contentContainerStyle={[padding, styles.body]}>
      <T variant="title">{detail.topic?.title ?? detail.title}</T>
      {detail.stanceSpread ? <StanceSpread spread={detail.stanceSpread} /> : null}
      {detail.kind === "group" && blockedNames.length ? (
        <View style={[styles.notice, { borderColor: theme.accent }]}>
          <T variant="bodyBold">{t(`You blocked ${blockedNames.join(", ")}`, `Vous avez bloqué ${blockedNames.join(", ")}`)}</T>
          <T>
            {t(
              "You don't see each other's messages or profiles here, but they can still see this group's meetup plans, including the time and place. Leave the group to keep its plans away from them.",
              "Vous ne voyez plus vos messages ni vos profils respectifs ici, mais les personnes bloquées peuvent encore voir les rencontres prévues dans ce groupe, y compris l'heure et le lieu. Quittez le groupe pour que ses projets leur restent cachés.",
            )}
          </T>
        </View>
      ) : null}

      <View style={styles.section}>
        <T variant="heading">{detail.kind === "group" ? t(`${detail.members.length} people`, `${detail.members.length} personnes`) : t("In this chat", "Dans cette discussion")}</T>
        {detail.members.map((member) => {
          const isMe = member.id === me?.id;
          // A blocked person's profile can't be opened, so their row goes straight to reporting them.
          const open = member.blockedByMe
            ? () => router.push({ pathname: "/report", params: { targetUserId: member.id, name: member.displayName, conversationId: id } })
            : () => router.push(`/member/${id}/${member.id}`);
          const row = (
            <>
              <Avatar name={member.displayName} url={member.avatarUrl} />
              <View style={styles.memberText}>
                <T variant="bodyBold">{isMe ? t(`${member.displayName} (you)`, `${member.displayName} (vous)`) : member.displayName}</T>
                {member.blockedByMe ? <T variant="small" muted>{t("Blocked. Tap to report.", "Personne bloquée. Touchez pour la signaler.")}</T> : null}
              </View>
            </>
          );
          // Your own row opens nothing, so it isn't a button (a disabled Pressable still reads as clickable).
          if (isMe) return (
            <View key={member.id} style={[styles.member, { borderBottomColor: theme.line }]}>
              {row}
            </View>
          );
          return (
            <Pressable
              key={member.id}
              accessibilityRole="button"
              accessibilityHint={member.blockedByMe ? t("Report this person", "Signaler cette personne") : undefined}
              onPress={open}
              style={[styles.member, { borderBottomColor: theme.line }]}
            >
              {row}
            </Pressable>
          );
        })}
      </View>

      <View style={styles.section}>
        <T variant="heading">{t("Security code", "Code de sécurité")}</T>
        <T style={styles.code} selectable>
          {securityCode(detail.members.flatMap((member) => member.deviceKeys))}
        </T>
        <T variant="small" muted>
          {t("Compare this code when you meet. If it matches, only the people in this chat can read the messages.", "Comparez ce code quand vous vous rencontrez. S'il est identique, seules les personnes de cette discussion peuvent lire les messages.")}
        </T>
      </View>

      <Toggle label={t("Mute notifications", "Couper les notifications")} value={mute.isPending ? mute.variables : detail.muted} onValueChange={(value) => mute.mutate(value)} />

      {detail.kind === "group" && detail.topic ? <Button label={t("Invite someone to this topic", "Inviter quelqu'un à ce sujet")} kind="secondary" onPress={() => inviteToTopic(detail.topic!)} /> : null}
      {error ? <ErrorText>{error}</ErrorText> : null}
      {detail.kind === "group" ? (
        <Button label={t("Leave group", "Quitter le groupe")} kind="danger" onPress={confirmLeave} />
      ) : (
        <Button label={t("End this chat", "Mettre fin à la discussion")} kind="danger" onPress={confirmEnd} />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  code: { fontFamily: fonts.bodyBold, fontSize: 18, letterSpacing: 1 },
  loading: { flex: 1 },
  body: { gap: 22 },
  section: { gap: 8 },
  bar: { flexDirection: "row", height: 14, borderRadius: 7, overflow: "hidden" },
  member: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, borderBottomWidth: StyleSheet.hairlineWidth },
  memberText: { flex: 1 },
  notice: { gap: 6, padding: 14, borderWidth: 1, borderRadius: 12 },
});
