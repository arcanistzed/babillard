import { GROUP_MAX_SIZE, GROUP_MIN_SIZE, type Field, type Lean, type Stance, type TopicCard } from "@babillard/shared";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated, { Extrapolation, FadeIn, interpolate, useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import { fonts, flyerInk, useTheme } from "@/theme";
import { fieldLabel, listOf, t } from "@/i18n";

/** Roughly how many characters of description fit on one line of the card at normal text size. */
const BLURB_CHARS_PER_LINE = 34;
const STANCE_LABELS: Record<Stance, string> = { for: t("For", "Pour"), against: t("Against", "Contre"), unsure: t("Not sure", "J'hésite") };

function nearbyLine(count: number): string | null {
  if (count === 0) return null;
  if (count === GROUP_MIN_SIZE - 1) return t(`${count} nearby. You'd open the group.`, `${count} à proximité. Vous ouvririez le groupe.`);
  return t(`${count} nearby`, `${count} à proximité`);
}

/**
 * A campus flyer with tear-off tabs. Each tab is a seat in a group, and each
 * missing one is someone nearby who's already in. Dragging the card right tears
 * off the next tab, which is the seat this person would take.
 */
function TearOffTabs({ nearby, bg, pull }: { nearby: number; bg: string; pull?: SharedValue<number> }) {
  const tearStyle = useAnimatedStyle(() => {
    const amount = pull ? interpolate(pull.value, [0.3, 1], [0, 1], Extrapolation.CLAMP) : 0;
    return { opacity: 1 - amount, transform: [{ translateY: amount * 44 }, { rotate: `${amount * 16}deg` }] };
  });
  return (
    <View style={styles.tabs} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {Array.from({ length: GROUP_MAX_SIZE }, (_, index) => (
        <View key={index} style={styles.tab}>
          <View style={[styles.tornStub, { backgroundColor: bg }]} />
          {index >= nearby ? <Animated.View style={[styles.tabPaper, { backgroundColor: bg }, index === nearby ? tearStyle : null]} /> : null}
        </View>
      ))}
    </View>
  );
}

/** Only appears after someone picks a stance, so seeing the totals can't sway the answer. */
function CityLean({ lean, fg }: { lean: Lean; fg: string }) {
  const summary = t(`In your city: ${lean.for}% for, ${lean.against}% against, ${lean.unsure}% not sure`, `Dans votre ville: ${lean.for} % pour, ${lean.against} % contre, ${lean.unsure} % hésitent`);
  return (
    <Animated.View entering={FadeIn.duration(200)} style={styles.lean} accessible accessibilityLabel={summary}>
      <View style={styles.leanBar}>
        {lean.for > 0 ? <View style={{ flex: lean.for, backgroundColor: fg }} /> : null}
        {lean.unsure > 0 ? <View style={{ flex: lean.unsure, backgroundColor: fg, opacity: 0.45 }} /> : null}
        {lean.against > 0 ? <View style={{ flex: lean.against, backgroundColor: fg, opacity: 0.2 }} /> : null}
      </View>
      <Text style={[styles.leanText, { color: fg }]}>{summary}</Text>
    </Animated.View>
  );
}

export function Flyer({
  topic,
  stance,
  onStance,
  isTop = true,
  pull,
  joined = false,
  onOpen,
  full = false,
}: {
  topic: TopicCard;
  stance: Stance | null;
  onStance: (stance: Stance | null) => void;
  isTop?: boolean;
  pull?: SharedValue<number>;
  joined?: boolean;
  /** Opens the whole topic, for a description too long for the card. */
  onOpen?: () => void;
  /** Shows the whole description, for a screen with room to scroll. */
  full?: boolean;
}) {
  const { bg, fg } = flyerInk(topic.fieldTags[0]);
  const fields = listOf(topic.fieldTags.map((tag) => fieldLabel(tag as Field) ?? tag));
  const isQuestion = topic.kind === "question";
  const held = topic.meetupsHeld ? t(`${topic.meetupsHeld} meetups held`, `${topic.meetupsHeld} rencontres tenues`) : null;
  const nearby = topic.pending ? t("In review", "En cours d'examen") : [nearbyLine(topic.nearbyCount), held].filter(Boolean).join(" · ") || null;
  const outcomes = topic.outcomes
    ? t(
        `After meetups: ${topic.outcomes.mindChanged}% say someone changed their mind, ${topic.outcomes.meetAgain}% would meet again`,
        `Après les rencontres: ${topic.outcomes.mindChanged} % disent que quelqu'un a changé d'avis, ${topic.outcomes.meetAgain} % se reverraient`,
      )
    : null;
  const { height } = useWindowDimensions();
  const theme = useTheme();
  // Short screens, such as a 640dp phone, have no room for a long title at full size.
  const short = height < 720;
  const titleSize = (topic.title.length > 48 ? 32 : topic.title.length > 26 ? 38 : 46) * (short ? 0.75 : 1);
  const blurbLines = short ? 3 : 5;

  return (
    <View style={styles.flyer} accessible={false}>
      <View style={[styles.sheet, { backgroundColor: bg, borderColor: theme.line }]}>
        {isQuestion ? (
          <Text style={[styles.questionMark, { color: fg }]} accessibilityElementsHidden importantForAccessibility="no">
            ?
          </Text>
        ) : null}
        <Text style={[styles.fields, { color: fg }]}>{fields}</Text>
        {/* Tapping the words opens the whole topic. Screen readers get a "Read more" action on the card instead. */}
        <Pressable onPress={onOpen} disabled={!onOpen} accessible={false} style={styles.middle}>
          <Text accessibilityRole="header" maxFontSizeMultiplier={1.2} adjustsFontSizeToFit minimumFontScale={0.6} numberOfLines={7} style={[styles.title, { color: fg, fontSize: titleSize, lineHeight: titleSize * 1.04 }]}>
            {topic.title}
          </Text>
          {topic.blurb ? <Text maxFontSizeMultiplier={1.3} numberOfLines={full ? undefined : blurbLines} style={[styles.blurb, short && !full ? styles.blurbShort : null, { color: fg }]}>{topic.blurb}</Text> : null}
          {onOpen && topic.blurb.length > blurbLines * BLURB_CHARS_PER_LINE ? (
            <Text maxFontSizeMultiplier={1.3} importantForAccessibility="no" style={[styles.readMore, { color: fg }]}>
              {t("Read more", "Lire la suite")}
            </Text>
          ) : null}
        </Pressable>

        {isQuestion ? (
          <View style={styles.stances}>
            <View style={styles.stanceRow} accessibilityRole="radiogroup">
              {(Object.keys(STANCE_LABELS) as Stance[]).map((value) => {
                const selected = stance === value;
                return (
                  <Pressable
                    key={value}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    accessibilityLabel={STANCE_LABELS[value]}
                    accessibilityHint={joined ? t("Changes your answer. Tap again to clear it.", "Change votre réponse. Touchez de nouveau pour l'effacer.") : t("Joins this topic with your answer", "Rejoint ce sujet avec votre réponse")}
                    onPress={() => onStance(selected ? null : value)}
                    style={[styles.stance, { borderColor: fg, backgroundColor: selected ? fg : "transparent" }]}
                  >
                    <Text maxFontSizeMultiplier={1.3} numberOfLines={1} adjustsFontSizeToFit style={[styles.stanceText, { color: selected ? bg : fg }]}>{STANCE_LABELS[value]}</Text>
                  </Pressable>
                );
              })}
            </View>
            {stance && topic.lean ? <CityLean lean={topic.lean} fg={fg} /> : null}
          </View>
        ) : null}

        {outcomes ? <Text style={[styles.nearby, { color: fg }]}>{outcomes}</Text> : null}
        {nearby ? <Text style={[styles.nearby, { color: fg }]}>{nearby}</Text> : null}
      </View>
      {/* The card underneath keeps its tabs hidden, or they'd show through the top card's torn ones. */}
      <View style={isTop ? null : styles.hidden}>
        {/* One tab always stays on: a popular topic just starts another group, so there's always room. */}
        <TearOffTabs nearby={topic.pending ? 0 : Math.min(topic.nearbyCount, GROUP_MAX_SIZE - 1)} bg={bg} pull={pull} />
      </View>
    </View>
  );
}

const TAB_HEIGHT = 40;

const styles = StyleSheet.create({
  flyer: { flex: 1 },
  hidden: { opacity: 0 },
  sheet: { flex: 1, paddingHorizontal: 22, paddingTop: 22, paddingBottom: 14, overflow: "hidden", borderTopLeftRadius: 6, borderTopRightRadius: 6, borderWidth: 1, borderBottomWidth: 0 },
  questionMark: { position: "absolute", right: -18, top: -66, fontFamily: fonts.display, fontSize: 300, lineHeight: 340, opacity: 0.14 },
  fields: { fontFamily: fonts.bodyBold, fontSize: 15, lineHeight: 20 },
  middle: { flex: 1, justifyContent: "center", gap: 12 },
  title: { fontFamily: fonts.display },
  blurb: { fontFamily: fonts.body, fontSize: 18, lineHeight: 25 },
  blurbShort: { fontSize: 16, lineHeight: 21 },
  readMore: { fontFamily: fonts.bodyBold, fontSize: 15, lineHeight: 20, textDecorationLine: "underline" },
  stances: { marginBottom: 12, gap: 10 },
  lean: { gap: 5 },
  leanBar: { flexDirection: "row", height: 8, borderRadius: 4, overflow: "hidden", gap: 2 },
  leanText: { fontFamily: fonts.bodyBold, fontSize: 13, lineHeight: 18 },
  stanceRow: { flexDirection: "row", gap: 8 },
  stance: { flex: 1, minHeight: 48, borderWidth: 2, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  stanceText: { fontFamily: fonts.bodyBold, fontSize: 15 },
  nearby: { fontFamily: fonts.bodyBold, fontSize: 15, lineHeight: 20 },
  tabs: { flexDirection: "row", height: TAB_HEIGHT, gap: 2 },
  tab: { flex: 1 },
  tabPaper: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0, borderBottomLeftRadius: 3, borderBottomRightRadius: 3 },
  tornStub: { position: "absolute", top: 0, left: 0, right: 0, height: 4 },
});
