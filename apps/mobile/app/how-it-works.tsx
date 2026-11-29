import { router, Stack } from "expo-router";
import { HowItWorks } from "@/components/HowItWorks";
import { t } from "@/i18n";

export default function HowItWorksScreen() {
  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <HowItWorks doneLabel={t("Done", "Terminé")} onDone={() => router.back()} />
    </>
  );
}
