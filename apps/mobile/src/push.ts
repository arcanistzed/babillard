import type { PushChannel } from "@babillard/shared";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { api } from "./api";
import { t } from "./i18n";

let registeredToken: string | null = null;

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
});

const CHANNELS: Record<PushChannel, string> = {
  messages: t("Messages", "Messages"),
  groups: t("Groups and matches", "Groupes et jumelages"),
  meetups: t("Meetups", "Rencontres"),
};
/** The one channel older builds used. Pushes now name their channel, so it goes. */
const OLD_CHANNEL = "default";

async function createChannels(): Promise<void> {
  if (Platform.OS !== "android") return;
  for (const [id, name] of Object.entries(CHANNELS)) {
    await Notifications.setNotificationChannelAsync(id, { name, importance: Notifications.AndroidImportance.HIGH });
  }
  await Notifications.deleteNotificationChannelAsync(OLD_CHANNEL).catch(() => undefined);
}

/**
 * Push is a nudge, never a requirement. Anything that goes wrong here leaves the rest of the app working.
 * Without `ask`, it only registers a phone that already allows notifications.
 */
export async function registerForPush({ ask = false }: { ask?: boolean } = {}): Promise<boolean> {
  try {
    if (!Device.isDevice) return false;
    const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
    if (!projectId) return false;

    await createChannels();
    const existing = await Notifications.getPermissionsAsync();
    const status = existing.granted || !ask ? existing : await Notifications.requestPermissionsAsync();
    if (!status.granted) return false;

    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    registeredToken = data;
    await api.post("/me/push-token", { token: data, platform: Platform.OS });
    return true;
  } catch (error) {
    console.warn("Push registration failed", error);
    return false;
  }
}

export async function unregisterPush(): Promise<void> {
  if (!registeredToken) return;
  await api.delete("/me/push-token", { token: registeredToken, platform: Platform.OS }).catch(() => undefined);
  registeredToken = null;
}

export type PushPermission = "granted" | "askable" | "blocked";

/** "blocked" means only the system settings can turn notifications on. */
export async function pushPermission(): Promise<PushPermission> {
  const status = await Notifications.getPermissionsAsync().catch(() => null);
  if (!status) return "blocked";
  if (status.granted) return "granted";
  return status.canAskAgain ? "askable" : "blocked";
}

/** The moments worth asking about notifications: joining a first topic, and later a first chat. */
export type PushMoment = "join" | "chat";
const ASKED_KEY = "babillard.pushAsked";
const DONE = "done";

async function asked(): Promise<string> {
  return (await SecureStore.getItemAsync(ASKED_KEY).catch(() => null)) ?? "";
}

/** Asks at most twice: at the first moment, and once more at a first chat if someone said "Not now" on joining a topic. */
export async function shouldAskForPush(moment: PushMoment): Promise<boolean> {
  if (!Device.isDevice || (await pushPermission()) !== "askable") return false;
  const before = await asked();
  return before === "" || (before === "join" && moment === "chat");
}

export async function declinePush(moment: PushMoment): Promise<void> {
  await SecureStore.setItemAsync(ASKED_KEY, (await asked()) === "" ? moment : DONE).catch(() => undefined);
}

/** After a "Yes", whatever the system dialog says, the app doesn't ask again. */
export async function acceptPush(): Promise<void> {
  await SecureStore.setItemAsync(ASKED_KEY, DONE).catch(() => undefined);
  await registerForPush({ ask: true });
}
