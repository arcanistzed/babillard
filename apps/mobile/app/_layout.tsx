import { AtkinsonHyperlegible_400Regular } from "@expo-google-fonts/atkinson-hyperlegible/400Regular";
import { AtkinsonHyperlegible_700Bold } from "@expo-google-fonts/atkinson-hyperlegible/700Bold";
import { BricolageGrotesque_600SemiBold } from "@expo-google-fonts/bricolage-grotesque/600SemiBold";
import { BricolageGrotesque_800ExtraBold } from "@expo-google-fonts/bricolage-grotesque/800ExtraBold";
import type { PushData } from "@babillard/shared";
import NetInfo from "@react-native-community/netinfo";
import { focusManager, onlineManager, QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { useFonts } from "expo-font";
import * as Notifications from "expo-notifications";
import { Stack, router, usePathname, useSegments, type ErrorBoundaryProps } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef } from "react";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { AppState, Platform, StyleSheet, useColorScheme, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { AuthProvider, useAuth } from "@/auth";
import { UpdateRequired, useAppUpdate, useUpdateOffer } from "@/components/AppUpdate";
import { Unreachable } from "@/components/Unreachable";
import { setClientInfo } from "@/api";
import { installCrashReporter, reportCrash, setCrashRoute } from "@/crashReporter";
import { keepLink, takeLink } from "@/pendingLink";
import { fonts, useTheme } from "@/theme";
import { Button, T } from "@/ui";
import { t } from "@/i18n";

void SplashScreen.preventAutoHideAsync();
installCrashReporter();
setClientInfo(Constants.expoConfig?.version ?? "", Platform.OS, Updates.isEmbeddedLaunch ? "embedded" : (Updates.updateId ?? ""));

/** expo-router shows this in place of any screen that throws while rendering. */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const theme = useTheme();
  useEffect(() => {
    reportCrash(error, true);
    void SplashScreen.hideAsync();
  }, [error]);
  return (
    <View style={[styles.crash, { backgroundColor: theme.paper }]}>
      <StatusBar style="auto" />
      <T variant="title">{t("Something went wrong", "Un problème est survenu")}</T>
      <Button label={t("Try again", "Réessayer")} onPress={() => void retry()} />
    </View>
  );
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 10_000 } },
});

// React Native has no window focus or online events, so React Query is told when the app comes
// to the foreground and when the connection returns. Polling stops in the background, and stale
// screens refetch when the app or the network comes back.
focusManager.setEventListener((setFocused) => {
  const subscription = AppState.addEventListener("change", (state) => setFocused(state === "active"));
  return () => subscription.remove();
});
onlineManager.setEventListener((setOnline) => NetInfo.addEventListener((state) => setOnline(state.isConnected !== false)));

const SIGNED_OUT_ROUTES = new Set(["sign-in", "check-inbox", "auth"]);

/** Sends people to the one place they belong: sign-in, onboarding, or the app. */
function useRouteGuard() {
  const { ready, me, unreachable } = useAuth();
  const segments = useSegments();
  const pathname = usePathname();

  // The route pattern, such as "chat/[id]", so a crash report says which screen without any IDs.
  useEffect(() => setCrashRoute(segments.join("/")), [segments]);

  useEffect(() => {
    // A session that couldn't be checked is still a session, so it never goes to sign-in.
    if (!ready || unreachable) return;
    const first = segments[0] as string | undefined;
    const inSignedOutRoute = first !== undefined && SIGNED_OUT_ROUTES.has(first);
    // A topic link waits for someone to sign in and finish setting up.
    if (!me?.onboarded || !me.termsAccepted) keepLink(pathname);
    if (!me) {
      if (!inSignedOutRoute) router.replace("/sign-in");
    } else if (!me.onboarded) {
      if (first !== "onboard") router.replace("/onboard");
    } else if (!me.termsAccepted) {
      if (first !== "agree") router.replace("/agree");
    } else if (inSignedOutRoute || first === "onboard" || first === "agree" || first === undefined) {
      const link = takeLink();
      // A chat or meetup from a notification opens over the deck, so going back lands somewhere.
      if (link && !link.startsWith("/t/")) {
        router.replace("/deck");
        router.push(link);
      } else {
        router.replace(link ?? "/deck");
      }
    }
  }, [ready, me, unreachable, segments, pathname]);
}

/** Notification taps already acted on, so the tap that launched the app isn't handled by both the listener and the launch check. */
const handledResponses = new Set<string>();

function pushPath(response: Notifications.NotificationResponse | null): string | null {
  if (!response) return null;
  const key = `${response.notification.request.identifier}:${response.actionIdentifier}`;
  if (handledResponses.has(key)) return null;
  handledResponses.add(key);
  const data = response.notification.request.content.data as Partial<PushData> | undefined;
  if (!data?.id) return null;
  return data.screen === "meetup" ? `/meetup/${data.id}` : `/chat/${data.id}`;
}

/**
 * Opens the chat or meetup a notification was about. Before sign-in and setup are done, the link
 * waits with the route guard, which goes there instead of the deck once they are.
 */
function usePushRouting() {
  const { ready, me } = useAuth();
  const queryClient = useQueryClient();
  const setUp = ready && Boolean(me?.onboarded && me.termsAccepted);
  const setUpRef = useRef(setUp);
  useEffect(() => {
    setUpRef.current = setUp;
  }, [setUp]);

  useEffect(() => {
    const open = (response: Notifications.NotificationResponse | null) => {
      const path = pushPath(response);
      if (!path) return;
      if (setUpRef.current) router.push(path);
      else keepLink(path);
    };
    const tapped = Notifications.addNotificationResponseReceivedListener(open);
    // A message arriving while the app is open changes the inbox's unread counts.
    const received = Notifications.addNotificationReceivedListener(() => void queryClient.invalidateQueries({ queryKey: ["inbox"] }));
    return () => {
      tapped.remove();
      received.remove();
    };
  }, [queryClient]);

  // A tap that launched the app can land before the listener above exists. It's checked once setup
  // is done, which is after the route guard has sent them to the deck, so the chat opens on top of it.
  useEffect(() => {
    if (!setUp) return;
    let cancelled = false;
    void Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        const path = cancelled ? null : pushPath(response);
        if (path) router.push(path);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [setUp]);
}

function Navigator() {
  const theme = useTheme();
  const { ready, me, unreachable } = useAuth();
  useRouteGuard();
  usePushRouting();

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync();
  }, [ready]);

  return (
    <>
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: theme.paper },
          headerShadowVisible: false,
          headerTintColor: theme.ink,
          headerTitleStyle: { fontFamily: fonts.displayMedium, fontSize: 18 },
          headerBackButtonDisplayMode: "minimal",
          contentStyle: { backgroundColor: theme.paper },
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        <Stack.Screen name="check-inbox" options={{ title: "" }} />
        <Stack.Screen name="auth/link" options={{ headerShown: false }} />
        <Stack.Screen name="onboard" options={{ headerShown: false }} />
        <Stack.Screen name="agree" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="chat/[id]/index" options={{ title: "" }} />
        <Stack.Screen name="chat/[id]/info" options={{ title: t("About this chat", "À propos") }} />
        <Stack.Screen name="meetup/new" options={{ title: t("Propose a meetup", "Proposer une rencontre"), presentation: "modal" }} />
        <Stack.Screen name="meetup/[id]" options={{ title: t("Meetup", "Rencontre") }} />
        <Stack.Screen name="member/[conversationId]/[userId]" options={{ title: "" }} />
        <Stack.Screen name="report" options={{ title: t("Report", "Signaler"), presentation: "modal" }} />
        <Stack.Screen name="topic/new" options={{ title: t("Suggest a topic", "Suggérer un sujet"), presentation: "modal" }} />
        <Stack.Screen name="key-backup" options={{ title: t("Back up messages", "Sauvegarder les messages") }} />
        <Stack.Screen name="phones" options={{ title: t("Signed-in phones", "Téléphones connectés") }} />
        <Stack.Screen name="blocked" options={{ title: t("Blocked people", "Personnes bloquées") }} />
        <Stack.Screen name="topics" options={{ title: t("Your topics", "Vos sujets") }} />
        <Stack.Screen name="t/[id]" options={{ title: t("Topic", "Sujet") }} />
        <Stack.Screen name="invite" options={{ headerShown: false }} />
        <Stack.Screen name="profile-edit" options={{ title: t("Edit profile", "Modifier le profil") }} />
      </Stack>
      {ready && unreachable && !me ? <Unreachable /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  crash: { flex: 1, padding: 24, gap: 16, justifyContent: "center" },
});

/** An outdated install gets offered the new build, or stopped if it's too old to work. */
function Updated() {
  const update = useAppUpdate();
  useUpdateOffer(update);
  return update.kind === "required" ? <UpdateRequired url={update.url} /> : <Navigator />;
}

export default function RootLayout() {
  const scheme = useColorScheme();
  const [fontsLoaded] = useFonts({
    BricolageGrotesque_800ExtraBold,
    BricolageGrotesque_600SemiBold,
    AtkinsonHyperlegible_400Regular,
    AtkinsonHyperlegible_700Bold,
  });
  if (!fontsLoaded) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <StatusBar style={scheme === "dark" ? "light" : "dark"} />
          <Updated />
        </AuthProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
