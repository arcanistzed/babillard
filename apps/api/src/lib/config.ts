import { DEFAULT_JOB_OFFSETS, MEETUP_ANNOUNCE_COOLDOWN_MS, type JobOffsets } from "@babillard/shared";

function override(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return value && Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function jobOffsets(env: Env): JobOffsets {
  return {
    nudgeAfterMs: override(env.NUDGE_AFTER_MS, DEFAULT_JOB_OFFSETS.nudgeAfterMs),
    matchExpiryMs: override(env.MATCH_EXPIRY_MS, DEFAULT_JOB_OFFSETS.matchExpiryMs),
    meetupReminderLeadMs: override(env.MEETUP_REMINDER_LEAD_MS, DEFAULT_JOB_OFFSETS.meetupReminderLeadMs),
    meetupCheckinDelayMs: override(env.MEETUP_CHECKIN_DELAY_MS, DEFAULT_JOB_OFFSETS.meetupCheckinDelayMs),
  };
}

export function meetupAnnounceCooldownMs(env: Env): number {
  return override(env.MEETUP_ANNOUNCE_COOLDOWN_MS, MEETUP_ANNOUNCE_COOLDOWN_MS);
}

/**
 * Dev mode hands out sign-in codes and turns off limits. On the real site that would let anyone into
 * any account, so it stays off there whatever DEV_MODE says.
 */
export function isDevMode(env: Env): boolean {
  if (env.DEV_MODE !== "true") return false;
  if (env.PUBLIC_ORIGIN.replace(/\/+$/, "").toLowerCase() === "https://babillard.app") {
    console.error(JSON.stringify({ event: "dev_mode_refused", origin: env.PUBLIC_ORIGIN }));
    return false;
  }
  return true;
}

export function avatarUrl(env: Env, key: string | null | undefined): string | null {
  return key ? `${env.PUBLIC_ORIGIN}/avatars/${key}` : null;
}

