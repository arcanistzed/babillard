import type { Me } from "@babillard/shared";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { api, ApiError, friendlyError } from "@/api";
import { useAuth } from "@/auth";
import { pendingSignIn } from "@/signInVerifier";
import { Button, ErrorText, T } from "@/ui";
import { t } from "@/i18n";

/**
 * Where the emailed link lands, whether through a Universal Link, an App Link, or the custom scheme.
 * A link only signs in on the phone that asked for it. Anywhere else, the person types the code from
 * the same email, so nobody can sign this phone into their own account by sending it their link.
 */
export default function AuthLink() {
  const { token } = useLocalSearchParams<{ token?: string }>();
  const { completeSignIn, me } = useAuth();
  const [error, setError] = useState<string | null>(token ? null : t("This link is missing its sign-in details.", "Il manque les renseignements de connexion à ce lien."));
  const [useCode, setUseCode] = useState<{ email: string | null } | null>(null);
  const started = useRef(false);

  useEffect(() => {
    // Already signed in, perhaps from tapping an old email. The route guard takes it from here.
    if (me || !token || started.current) return;
    started.current = true;
    void (async () => {
      const pending = await pendingSignIn();
      // This phone didn't ask for a link, so it came from somewhere else.
      if (!pending) {
        setUseCode({ email: null });
        return;
      }
      try {
        const result = await api.post<{ token: string; me: Me }>("/auth/verify", { token, verifier: pending.verifier });
        await completeSignIn(result.token, result.me);
      } catch (caught) {
        if (caught instanceof ApiError && caught.code === "use_code") setUseCode({ email: pending.email });
        else setError(friendlyError(caught));
      }
    })();
  }, [completeSignIn, me, token]);

  if (useCode) {
    return (
      <View style={styles.screen}>
        <T variant="title">{t("Type the code instead", "Entrez plutôt le code")}</T>
        <T muted>
          {t(
            "This link was asked for on another phone. To sign in here, type the six-digit code from the same email.",
            "Ce lien a été demandé sur un autre téléphone. Pour vous connecter ici, entrez le code à six chiffres du même courriel.",
          )}
        </T>
        {useCode.email ? (
          <Button label={t("Type the code", "Entrer le code")} onPress={() => router.replace({ pathname: "/check-inbox", params: { email: useCode.email! } })} />
        ) : (
          <Button label={t("Sign in", "Se connecter")} onPress={() => router.replace("/sign-in")} />
        )}
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      {error ? (
        <>
          <T variant="title">{t("That link didn't work", "Ce lien n'a pas fonctionné")}</T>
          <ErrorText>{error}</ErrorText>
          <Button label={t("Get a new code", "Obtenir un nouveau code")} onPress={() => router.replace("/sign-in")} />
        </>
      ) : (
        <ActivityIndicator accessibilityLabel={t("Signing you in", "Connexion en cours")} size="large" />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 24, gap: 16, justifyContent: "center" },
});
