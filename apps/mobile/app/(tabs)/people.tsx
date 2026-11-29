import { type PeopleSwipeResult, type PersonCard } from "@babillard/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { api } from "@/api";
import { useAuth } from "@/auth";
import { Celebration } from "@/components/Celebration";
import { DeckControls } from "@/components/DeckControls";
import { SwipeDeck, type SwipeDeckHandle, type SwipeDirection } from "@/components/SwipeDeck";
import { UndoBar, useSwipeUndo } from "@/components/UndoBar";
import { inviteToApp } from "@/invite";
import { fonts, useTheme } from "@/theme";
import { Avatar, Button, Chip, ChipRow, ErrorText, T } from "@/ui";
import { fieldLabel, listOf, lookingForLabel, nameWithAge, roleLabel, t } from "@/i18n";

function PersonFlyer({ person }: { person: PersonCard }) {
  const theme = useTheme();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale > 1.3;
  const subtitle = [roleLabel(person.role), person.campusName].filter(Boolean).join(", ");
  return (
    <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.ink }]}>
      {/* Scrolls up and down under the swipe, so nothing is cut off at large text sizes. */}
      <ScrollView contentContainerStyle={styles.cardBody} showsVerticalScrollIndicator={false}>
        <View style={styles.identity}>
          <Avatar name={person.displayName} url={person.avatarUrl} size={largeText ? 60 : 84} />
          <View style={styles.identityText}>
            <Text accessibilityRole="header" maxFontSizeMultiplier={1.2} style={[styles.name, largeText ? styles.nameSmall : null, { color: theme.ink }]}>{nameWithAge(person.displayName, person.age)}</Text>
            <T muted>{subtitle}</T>
            {person.verifiedInstitution ? (
              <T variant="small" style={{ color: theme.good, fontFamily: fonts.bodyBold }}>
                {t("Verified school email", "Courriel scolaire vérifié")}
              </T>
            ) : null}
          </View>
        </View>

        {person.bio ? <T>{person.bio}</T> : null}

        <View style={styles.section}>
          <T variant="heading">{t("You both joined", "Vos sujets en commun")}</T>
          {person.sharedTopics.slice(0, 3).map((topic) => (
            <T key={topic.id} variant="bodyBold">
              {topic.title}
            </T>
          ))}
          {person.sharedTopics.length > 3 ? <T muted>{t(`and ${person.sharedTopics.length - 3} more`, `et ${person.sharedTopics.length - 3} de plus`)}</T> : null}
        </View>

        <View style={styles.section}>
          <T variant="heading">{t("Looking for", "À la recherche de")}</T>
          <ChipRow>
            {person.lookingFor.map((item) => (
              <Chip key={item} label={lookingForLabel(item)} />
            ))}
          </ChipRow>
        </View>

        <T variant="small" muted>
          {t("Interests:", "Intérêts:")} {listOf(person.fields.map((field) => fieldLabel(field)))}
        </T>
      </ScrollView>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(`Report or block ${person.displayName}`, `Signaler ou bloquer ${person.displayName}`)}
        style={[styles.report, { borderTopColor: theme.line }]}
        onPress={() => router.push({ pathname: "/report", params: { targetUserId: person.id, name: person.displayName } })}
      >
        <T variant="small" muted>
          {t("Report or block", "Signaler ou bloquer")}
        </T>
      </Pressable>
    </View>
  );
}

const TALK_LABEL = t("Let's talk", "Parlons-en");
const PASS_LABEL = t("Pass", "Passer");

/** "aged 20 to 25", "aged 20 and over", or "aged 25 and under". */
function agesPhrase(ageMin: number | null, ageMax: number | null, language: "en" | "fr"): string {
  if (language === "fr") {
    if (ageMin !== null && ageMax !== null) return `de ${ageMin} à ${ageMax} ans`;
    return ageMin !== null ? `de ${ageMin} ans et plus` : `de ${ageMax} ans et moins`;
  }
  if (ageMin !== null && ageMax !== null) return `aged ${ageMin} to ${ageMax}`;
  return ageMin !== null ? `aged ${ageMin} and over` : `aged ${ageMax} and under`;
}

export default function People() {
  const queryClient = useQueryClient();
  const deck = useRef<SwipeDeckHandle>(null);
  const [cards, setCards] = useState<PersonCard[]>([]);
  const [match, setMatch] = useState<{ conversationId: string; name: string } | null>(null);
  const [swipeFailed, setSwipeFailed] = useState(false);
  const swiped = useRef(new Set<string>());
  const people = useQuery({ queryKey: ["people"], queryFn: () => api.get<PersonCard[]>("/people"), staleTime: 0 });
  const { me } = useAuth();
  const ageMin = me?.profile?.ageMin ?? null;
  const ageMax = me?.profile?.ageMax ?? null;
  const rangeSet = ageMin !== null || ageMax !== null;

  useFocusEffect(
    useCallback(() => {
      void people.refetch();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  useEffect(() => {
    if (!people.data) return;
    const current = new Set(people.data.map((person) => person.id));
    setCards((existing) => {
      // People who blocked this user, or left, drop out here.
      const kept = existing.filter((card) => current.has(card.id));
      const known = new Set(kept.map((card) => card.id));
      return [...kept, ...people.data.filter((person) => !known.has(person.id) && !swiped.current.has(person.id))];
    });
  }, [people.data]);

  const restorePerson = useCallback(
    (person: PersonCard) => {
      swiped.current.delete(person.id);
      setCards((current) => [person, ...current.filter((card) => card.id !== person.id)]);
      void queryClient.invalidateQueries({ queryKey: ["people"] });
    },
    [queryClient],
  );
  const undoPath = useCallback((person: PersonCard) => `/people/${person.id}/undo`, []);
  const swipeUndo = useSwipeUndo({ undoPath, restore: restorePerson });
  const { offer: offerUndo, withdraw: withdrawUndo } = swipeUndo;

  const onSwipe = useCallback(
    (person: PersonCard, direction: SwipeDirection) => {
      swiped.current.add(person.id);
      setSwipeFailed(false);
      setCards((current) => current.filter((card) => card.id !== person.id));
      const saved = api.post<PeopleSwipeResult>(`/people/${person.id}/swipe`, { direction });
      const undoKey = offerUndo(person, direction, saved);
      void saved
        .then((result) => {
          if (result.matched && result.conversationId) {
            // A swipe that made a match stays.
            withdrawUndo(undoKey);
            void queryClient.invalidateQueries({ queryKey: ["inbox"] });
            setMatch({ conversationId: result.conversationId, name: person.displayName });
          }
        })
        .catch(() => {
          // They go back in the deck, right behind the card now on top.
          withdrawUndo(undoKey);
          swiped.current.delete(person.id);
          setCards((current) => (current.some((card) => card.id === person.id) ? current : [...current.slice(0, 1), person, ...current.slice(1)]));
          setSwipeFailed(true);
        });
    },
    [queryClient, offerUndo, withdrawUndo],
  );

  const empty = cards.length === 0;

  return (
    <SafeAreaView edges={["top"]} style={styles.screen}>
      <View style={styles.header}>
        {swipeFailed ? (
          <ErrorText>{t("That didn't save. Check your connection.", "Ce choix n'a pas été enregistré. Vérifiez votre connexion.")}</ErrorText>
        ) : swipeUndo.error ? (
          <ErrorText>{swipeUndo.error}</ErrorText>
        ) : swipeUndo.last ? (
          <UndoBar
            key={swipeUndo.last.key}
            message={
              swipeUndo.last.direction === "right"
                ? t(`You said yes to ${swipeUndo.last.item.displayName}`, `Vous avez dit oui à ${swipeUndo.last.item.displayName}`)
                : t(`Passed on ${swipeUndo.last.item.displayName}`, `Vous avez passé le profil de ${swipeUndo.last.item.displayName}`)
            }
            onUndo={() => void swipeUndo.undo()}
            onExpire={swipeUndo.dismiss}
          />
        ) : (
          <T variant="title">{t("People", "Personnes")}</T>
        )}
      </View>

      <View style={styles.deck}>
        {empty ? (
          people.isPending ? (
            <ActivityIndicator accessibilityLabel={t("Loading people", "Chargement des personnes")} size="large" style={styles.center} />
          ) : (
            <View style={styles.center}>
              {people.isError ? (
                <>
                  <ErrorText>{t("Couldn't load people. Check your connection.", "Impossible de charger les personnes. Vérifiez votre connexion.")}</ErrorText>
                  <Button label={t("Try again", "Réessayer")} kind="secondary" onPress={() => people.refetch()} />
                </>
              ) : (
                <>
                  <T variant="title">{t("Nobody new right now", "Personne de nouveau pour l'instant")}</T>
                  {rangeSet ? (
                    <>
                      <T muted>
                        {t(`You're only seeing people ${agesPhrase(ageMin, ageMax, "en")}. A wider range may show more.`, `Vous ne voyez que les personnes ${agesPhrase(ageMin, ageMax, "fr")}. Une tranche plus large pourrait en montrer davantage.`)}
                      </T>
                      <Button label={t("Change ages", "Modifier les âges")} kind="secondary" onPress={() => router.push("/profile-edit")} />
                    </>
                  ) : null}
                  <Button label={t("Invite a friend", "Inviter quelqu'un")} onPress={inviteToApp} />
                  <Button label={t("Pick more topics", "Choisir d'autres sujets")} kind="secondary" onPress={() => router.navigate("/deck")} />
                </>
              )}
            </View>
          )
        ) : (
          <SwipeDeck
            ref={deck}
            items={cards}
            keyOf={(person) => person.id}
            onSwipe={onSwipe}
            rightLabel={TALK_LABEL}
            leftLabel={PASS_LABEL}
            describeCard={(person) => `${nameWithAge(person.displayName, person.age)}. ${t("You both joined", "Sujets en commun:")} ${person.sharedTopics.map((topic) => topic.title).join(", ")}.`}
            renderCard={(person) => <PersonFlyer person={person} />}
          />
        )}
      </View>

      {!empty ? (
        <View style={styles.controls}>
          <DeckControls leftLabel={PASS_LABEL} rightLabel={TALK_LABEL} onLeft={() => deck.current?.swipe("left")} onRight={() => deck.current?.swipe("right")} />
        </View>
      ) : null}

      {match ? (
        <Celebration
          title={t("It's a match", "C'est un jumelage")}
          body={t(`You and ${match.name} both want to talk.`, `${match.name} et vous voulez en parler.`)}
          action={t(`Say hi to ${match.name}`, `Écrire à ${match.name}`)}
          dismissLabel={t("Keep swiping", "Continuer")}
          onAction={() => {
            const id = match.conversationId;
            setMatch(null);
            router.push(`/chat/${id}`);
          }}
          onDismiss={() => setMatch(null)}
        />
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: { paddingHorizontal: 20, paddingVertical: 6, minHeight: 64, justifyContent: "center" },
  deck: { flex: 1, marginHorizontal: 16 },
  center: { flex: 1, justifyContent: "center", gap: 12, paddingHorizontal: 4 },
  controls: { paddingHorizontal: 16, paddingVertical: 12 },
  card: { flex: 1, borderWidth: 2, borderRadius: 6, overflow: "hidden" },
  cardBody: { padding: 20, gap: 16 },
  report: { minHeight: 48, paddingHorizontal: 20, justifyContent: "center", borderTopWidth: StyleSheet.hairlineWidth },
  identity: { flexDirection: "row", alignItems: "center", gap: 14 },
  identityText: { flex: 1, gap: 2 },
  name: { fontFamily: fonts.display, fontSize: 32, lineHeight: 36 },
  nameSmall: { fontSize: 24, lineHeight: 28 },
  section: { gap: 6 },
});
