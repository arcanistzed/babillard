import { Ionicons } from "@expo/vector-icons";
import { GROUP_MIN_SIZE } from "@babillard/shared";
import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import Animated, { FadeInRight } from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";
import { FlyerStack } from "@/components/FlyerStack";
import { t } from "@/i18n";
import { useTheme } from "@/theme";
import { ActionBar, Button, T, useFocusOnChange } from "@/ui";

const PANELS = [
  {
    art: "flyers",
    title: t("Topics", "Sujets"),
    body: t("Swipe right on a topic you'd like to talk about, or left to pass.", "Glissez à droite sur un sujet dont vous aimeriez parler, ou à gauche pour passer."),
  },
  {
    art: "people",
    title: t("Groups", "Groupes"),
    body: t(
      `When ${GROUP_MIN_SIZE} people near you join the same topic, a group chat opens. Plan a meetup from there.`,
      `Quand ${GROUP_MIN_SIZE} personnes près de vous rejoignent le même sujet, une discussion de groupe s'ouvre. Organisez une rencontre à partir de là.`,
    ),
  },
  {
    art: "chatbubbles",
    title: t("People", "Personnes"),
    body: t(
      "People who share your topics show up in People. If you both tap Let's talk, a one-on-one chat opens with a question to get you started.",
      "Les personnes qui partagent vos sujets apparaissent dans Personnes. Si vous touchez tous les deux Parlons-en, une discussion à deux s'ouvre avec une question pour commencer.",
    ),
  },
] as const;

/** Three short panels on how people meet here, shown after onboarding and from the profile tab. */
export function HowItWorks({ onDone, doneLabel }: { onDone: () => void; doneLabel: string }) {
  const theme = useTheme();
  const [index, setIndex] = useState(0);
  const title = useFocusOnChange(index);
  const panel = PANELS[index]!;
  const last = index === PANELS.length - 1;

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.body}>
        <View style={styles.dots} accessible accessibilityLabel={t(`${index + 1} of ${PANELS.length}`, `${index + 1} sur ${PANELS.length}`)}>
          {PANELS.map((item, dot) => (
            <View key={item.title} style={[styles.dot, { backgroundColor: dot === index ? theme.accent : theme.line }]} />
          ))}
        </View>
        <Animated.View key={index} entering={FadeInRight.duration(220)} style={styles.panel}>
          {panel.art === "flyers" ? (
            <FlyerStack />
          ) : (
            <View style={[styles.art, { backgroundColor: theme.surface, borderColor: theme.line }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <Ionicons name={panel.art} size={88} color={theme.accent} />
            </View>
          )}
          <T ref={title} variant="title">
            {panel.title}
          </T>
          <T>{panel.body}</T>
        </Animated.View>
      </ScrollView>
      <ActionBar>
        <Button label={last ? doneLabel : t("Next", "Suivant")} onPress={() => (last ? onDone() : setIndex(index + 1))} />
        {last ? null : <Button label={t("Skip", "Passer")} kind="quiet" onPress={onDone} />}
      </ActionBar>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  body: { padding: 24, gap: 24, flexGrow: 1 },
  dots: { flexDirection: "row", gap: 8, alignSelf: "center" },
  dot: { width: 8, height: 8, borderRadius: 4 },
  panel: { gap: 16 },
  art: { height: 216, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
});
