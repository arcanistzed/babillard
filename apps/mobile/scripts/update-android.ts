// Publishes the app's JavaScript and images as an over-the-air update. Installs pick it up in the
// background and switch to it on their next launch. Run from apps/mobile:
//   node scripts/update-android.ts "What changed"                       (the APK from babillard.app)
//   node scripts/update-android.ts --channel production "What changed"  (the Google Play build)
//
// An update only reaches installs with the same native fingerprint. If native code changed since the
// last release on that channel, nobody could receive this update, so it refuses and asks for a full
// release instead (README, Deploy, or docs/play-store.md for Play).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const API_URL = "https://babillard.app";
const mobileDir = resolve(import.meta.dirname, "..");

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function run(command: string, args: string[], capture = false, env: NodeJS.ProcessEnv = process.env): string {
  return execFileSync(command, args, { cwd: mobileDir, encoding: "utf8", env, stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit" }) ?? "";
}

/**
 * The fingerprint of the native code in this checkout, which installs must match to take an update.
 * app.config.ts adds the sign-in link settings only for the real API host, so it's computed with the
 * same address the release build uses, not whatever a local .env says.
 */
export function runtimeVersion(dir: string, buildEnv: Record<string, string> = { EXPO_PUBLIC_API_URL: API_URL }): string {
  const output = execFileSync("npx", ["expo-updates", "runtimeversion:resolve", "--platform", "android"], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, ...buildEnv },
    stdio: ["ignore", "pipe", "ignore"],
  });
  const json = output.split("\n").find((line) => line.startsWith("{"));
  if (!json) fail("Couldn't work out the app's runtime version.");
  return (JSON.parse(json) as { runtimeVersion: string }).runtimeVersion;
}

/**
 * The public variables a build profile in eas.json bakes in. An update replaces the build's JavaScript,
 * so it has to carry the same values. Above all the Play build's EXPO_PUBLIC_DISTRIBUTION=play, without
 * which it would offer the APK from babillard.app, which Play forbids.
 */
export function profileEnv(profile: "preview" | "production"): Record<string, string> {
  const eas = JSON.parse(readFileSync(resolve(mobileDir, "eas.json"), "utf8")) as { build: Record<string, { env?: Record<string, string> }> };
  const env = eas.build[profile]?.env ?? {};
  if (!env.EXPO_PUBLIC_API_URL) fail(`eas.json's ${profile} profile has no EXPO_PUBLIC_API_URL.`);
  if (profile === "production" && env.EXPO_PUBLIC_DISTRIBUTION !== "play") fail("eas.json's production profile must set EXPO_PUBLIC_DISTRIBUTION to play.");
  // An empty value, so a "play" left in this shell can't reach the APK, and the Play value can't be missing.
  return { EXPO_PUBLIC_DISTRIBUTION: "", ...env };
}

/** The runtime fingerprint of the native code the channel's installs have. */
function releasedRuntime(channel: "preview" | "production"): { release: string; runtime: string | undefined } {
  if (channel === "preview") {
    // Each APK release on GitHub records the fingerprint it was built with.
    const latest = JSON.parse(run("gh", ["release", "view", "--json", "tagName,body"], true)) as { tagName: string; body: string };
    return { release: latest.tagName, runtime: /Runtime fingerprint: ([0-9a-f]+)/.exec(latest.body)?.[1] };
  }
  // Play installs come from the newest production build, which EAS records with its fingerprint.
  const [build] = JSON.parse(
    run("npx", ["eas-cli", "build:list", "--platform", "android", "--build-profile", "production", "--status", "finished", "--limit", "1", "--json", "--non-interactive"], true),
  ) as { appVersion?: string; runtimeVersion?: string }[];
  if (!build) fail("There's no finished production build, so there's no Play install to update.");
  return { release: `the ${build.appVersion ?? "latest"} production build`, runtime: build.runtimeVersion };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const channelFlag = args.indexOf("--channel");
  const channel = channelFlag >= 0 ? args.splice(channelFlag, 2)[1] : "preview";
  if (channel !== "preview" && channel !== "production") fail(`Unknown channel ${channel ?? "(none)"}. Use preview (the APK) or production (Google Play).`);

  if (run("git", ["status", "--porcelain"], true).trim()) fail("Commit your changes first, so the update matches the repository.");
  const message = args[0] ?? run("git", ["log", "-1", "--format=%s"], true).trim();

  const buildEnv = profileEnv(channel);
  const runtime = runtimeVersion(mobileDir, buildEnv);
  const { release, runtime: released } = releasedRuntime(channel);
  if (!released) fail(`${release} doesn't record its runtime fingerprint, so this can't tell whether installs can take the update.`);
  if (released !== runtime) {
    const instead = channel === "preview" ? "Release a new APK instead (README, Deploy)" : "Release a new version through Google Play instead (docs/play-store.md)";
    fail(`Native code changed since ${release}, so no installed app could run this update. ${instead}.`);
  }

  console.log(`Publishing to ${channel} installs of ${release} (runtime ${runtime.slice(0, 12)}).`);
  // Set here from eas.json, so the local .env with the development server can never end up in an update.
  const env = { ...process.env, ...buildEnv };
  run("npx", ["eas-cli", "update", "--channel", channel, "--environment", channel, "--platform", "android", "--message", message, "--non-interactive"], false, env);
  console.log("Published. Installs switch to it on their next launch after downloading it.");
}
