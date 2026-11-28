import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Updates from "expo-updates";
import { Platform } from "react-native";
import { BASE_URL } from "./api";

const MAX_REPORTS_PER_RUN = 5;
let sent = 0;
let route = "";

/** The current screen's route pattern, such as "chat/[id]". Never the IDs in it. */
export function setCrashRoute(pattern: string): void {
  route = pattern.slice(0, 120);
}

/**
 * Sends no identity: just the error, the app and update it came from, and the phone's model and Android version,
 * so a bad over-the-air update or one phone's quirk stands out. A crash loop stops after a few reports.
 * Failure to report is ignored, since the app is already failing.
 */
export function reportCrash(error: unknown, fatal: boolean): void {
  if (sent >= MAX_REPORTS_PER_RUN) return;
  sent += 1;
  const { message, stack } = error instanceof Error ? error : { message: String(error), stack: "" };
  void fetch(`${BASE_URL}/client-errors`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      message: message.slice(0, 1000),
      stack: (stack ?? "").slice(0, 8000),
      fatal,
      platform: Platform.OS,
      appVersion: Constants.expoConfig?.version ?? "",
      osVersion: String(Platform.Version).slice(0, 40),
      deviceModel: (Device.modelName ?? "").slice(0, 80),
      route,
      updateId: (Updates.isEmbeddedLaunch ? "" : (Updates.updateId ?? "")).slice(0, 64),
      runtimeVersion: (Updates.runtimeVersion ?? "").slice(0, 40),
    }),
  }).catch(() => undefined);
}

export function installCrashReporter(): void {
  const previous = ErrorUtils.getGlobalHandler();
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    reportCrash(error, !!isFatal);
    previous(error, isFatal);
  });
}
