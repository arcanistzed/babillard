import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { t } from "@/i18n";
import { acceptPush, declinePush, shouldAskForPush, type PushMoment } from "@/push";
import { Button, T } from "@/ui";

/** Whether to ask about notifications now. Checks once `ready` turns true, such as when a first chat shows up. */
export function usePushAsk(moment: PushMoment, ready: boolean): [boolean, () => void] {
  const [ask, setAsk] = useState(false);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    void shouldAskForPush(moment).then((answer) => active && setAsk(answer));
    return () => {
      active = false;
    };
  }, [moment, ready]);
  return [ask, () => setAsk(false)];
}

/** Asks in context, right after something the person would want to hear about, instead of on first launch. */
export function NotificationPrompt({ moment, onDone }: { moment: PushMoment; onDone: () => void }) {
  const question = moment === "join" ? t("Get notified when your group opens?", "Recevoir une notification quand votre groupe ouvre?") : t("Get notified about new messages?", "Recevoir une notification pour les nouveaux messages?");
  return (
    <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(120)} style={styles.prompt} accessibilityLiveRegion="polite">
      <T variant="bodyBold" style={styles.question}>
        {question}
      </T>
      <View style={styles.buttons}>
        <Button
          label={t("Yes", "Oui")}
          style={styles.button}
          onPress={() => {
            onDone();
            void acceptPush();
          }}
        />
        <Button
          label={t("Not now", "Plus tard")}
          kind="quiet"
          style={styles.button}
          onPress={() => {
            onDone();
            void declinePush(moment);
          }}
        />
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  prompt: { gap: 6 },
  question: { flexShrink: 1 },
  buttons: { flexDirection: "row", gap: 8 },
  button: { minHeight: 48, flexGrow: 1 },
});
