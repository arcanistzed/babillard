import { versionCode } from "@babillard/shared";
import { html } from "hono/html";
import { addDays, DAY_MS, dayOf } from "./metrics";

/** Crash reports are kept this long, so it's the window crash counts cover. */
const CRASH_WINDOW_MS = 30 * DAY_MS;

export interface Release {
  /** Empty for apps too old to send their version. */
  version: string;
  /** People who used this version in the last 7 and 30 days. Someone who updated counts under both versions. */
  week: number;
  month: number;
  firstSeen: string | null;
  lastSeen: string | null;
  crashes: number;
  fatal: number;
  /** Distinct kinds of crash, by fingerprint. */
  kinds: number;
}

export interface UpdateInUse {
  version: string;
  /** An over-the-air update's ID, "embedded" for the one built into the install, or empty from apps that don't say. */
  updateId: string;
  week: number;
  firstSeen: string;
}

export interface Releases {
  latest: string;
  minimum: string;
  /** Everyone active in the last 7 days, each counted once. */
  activeWeek: number;
  /** Newest first; versions that aren't x.y.z, including unknown, at the end. */
  versions: Release[];
  /** Updates people ran in the last 7 days, newest version first, then most people. */
  updates: UpdateInUse[];
}

const num = (value: unknown) => Number(value ?? 0);
const order = (version: string) => {
  try {
    return versionCode(version);
  } catch {
    return -1;
  }
};

export async function loadReleases(env: Env, now = Date.now()): Promise<Releases> {
  const today = dayOf(now);
  const weekStart = addDays(today, -6);
  const [activity, crashes, active, updates] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      `SELECT app_version AS version, min(day) AS firstSeen, max(day) AS lastSeen,
         count(DISTINCT CASE WHEN day >= ?1 THEN user_id END) AS week, count(DISTINCT CASE WHEN day >= ?2 THEN user_id END) AS month
       FROM daily_activity GROUP BY app_version HAVING max(day) >= ?2`,
    ).bind(weekStart, addDays(today, -29)),
    env.DB.prepare("SELECT app_version AS version, count(*) AS crashes, sum(fatal) AS fatal, count(DISTINCT fingerprint) AS kinds FROM client_errors WHERE created_at >= ?1 GROUP BY app_version").bind(
      now - CRASH_WINDOW_MS,
    ),
    env.DB.prepare("SELECT count(DISTINCT user_id) AS people FROM daily_activity WHERE day >= ?1").bind(weekStart),
    env.DB.prepare(
      `SELECT app_version AS version, update_id AS updateId, count(DISTINCT user_id) AS week, min(day) AS firstSeen
       FROM daily_activity WHERE day >= ?1 GROUP BY app_version, update_id`,
    ).bind(weekStart),
  ]);
  const byVersion = new Map<string, Release>();
  const release = (version: string) => {
    let row = byVersion.get(version);
    if (!row) byVersion.set(version, (row = { version, week: 0, month: 0, firstSeen: null, lastSeen: null, crashes: 0, fatal: 0, kinds: 0 }));
    return row;
  };
  for (const row of activity!.results) {
    Object.assign(release(String(row.version ?? "")), { week: num(row.week), month: num(row.month), firstSeen: String(row.firstSeen), lastSeen: String(row.lastSeen) });
  }
  for (const row of crashes!.results) Object.assign(release(String(row.version ?? "")), { crashes: num(row.crashes), fatal: num(row.fatal), kinds: num(row.kinds) });
  return {
    latest: env.ANDROID_LATEST_VERSION,
    minimum: env.ANDROID_MIN_VERSION,
    activeWeek: num(active!.results[0]?.people),
    versions: [...byVersion.values()].sort((a, b) => order(b.version) - order(a.version) || a.version.localeCompare(b.version)),
    updates: updates!.results
      .map((row) => ({ version: String(row.version ?? ""), updateId: String(row.updateId ?? ""), week: num(row.week), firstSeen: String(row.firstSeen) }))
      .sort((a, b) => order(b.version) - order(a.version) || b.week - a.week || a.updateId.localeCompare(b.updateId)),
  };
}

const percent = (part: number, whole: number) => (whole ? `${Math.round((100 * part) / whole)}%` : "–");

function updateLabel(updateId: string) {
  if (updateId === "embedded") return "Built into the install";
  if (!updateId) return html`<span class="muted">Not reported (app code from before 30 Nov 2026)</span>`;
  return html`<code title="${updateId}">${updateId.slice(0, 8)}</code>`;
}

export function renderReleases(releases: Releases) {
  const { latest, minimum, activeWeek, versions, updates } = releases;
  const onLatest = versions.find((row) => row.version === latest)?.week ?? 0;
  const tooOld = (version: string) => !!minimum && order(version) >= 0 && order(version) < order(minimum);
  return html`
    <ul class="tiles" aria-label="Key numbers">
      <li><strong>${latest || "none"}</strong>Android version offered at <a href="/download/android">/download/android</a></li>
      <li><strong>${minimum || "none"}</strong>oldest version allowed${minimum ? "" : html`<br /><span class="delta">no one is made to update</span>`}</li>
      <li><strong>${percent(onLatest, activeWeek)}</strong>of people active this week are on ${latest || "the latest"}<br /><span class="delta">${onLatest} of ${activeWeek}</span></li>
    </ul>
    <p class="muted">Versions are set in <code>wrangler.jsonc</code> (ANDROID_LATEST_VERSION and ANDROID_MIN_VERSION).</p>

    <h2>Versions in use</h2>
    <p class="muted">
      People who used each version, and its crash reports, from the last 30 days. Someone who updated counts under both versions. Crash reports carry no account,
      so "per 100 people" compares versions, not people.
    </p>
    ${versions.length
      ? html`<div class="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Version</th><th scope="col">People, 7 days</th><th scope="col">Share</th><th scope="col">People, 30 days</th>
                <th scope="col">First seen</th><th scope="col">Last seen</th><th scope="col">Crash reports</th><th scope="col">Per 100 people</th><th scope="col">Kinds</th>
              </tr>
            </thead>
            <tbody>
              ${versions.map(
                (row) => html`<tr>
                  <th scope="row">
                    ${row.version || html`<span class="muted">Unknown (older app)</span>`}
                    ${row.version && row.version === latest ? html` <span class="muted">latest</span>` : ""}
                    ${tooOld(row.version) ? html` <span class="urgent">must update</span>` : ""}
                  </th>
                  <td>${row.week}</td><td>${percent(row.week, activeWeek)}</td><td>${row.month}</td>
                  <td>${row.firstSeen ?? "–"}</td><td>${row.lastSeen ?? "–"}</td>
                  <td>${row.crashes ? html`<a href="/admin/crashes" class="${row.fatal ? "urgent" : ""}">${row.crashes}${row.fatal ? `, ${row.fatal} fatal` : ""}</a>` : "0"}</td>
                  <td>${row.month ? Math.round((100 * row.crashes) / row.month) : "–"}</td><td>${row.kinds}</td>
                </tr>`,
              )}
            </tbody>
          </table>
        </div>`
      : html`<p>No one has used the app in the last 30 days.</p>`}

    <h2>Over-the-air updates in use</h2>
    <p class="muted">
      Which update each person's app was running on its first request of the day, over the last 7 days. The ID is the Android update ID the update script prints,
      and the one crash reports show. "First seen" is the first of these 7 days it appeared.
    </p>
    ${updates.length
      ? html`<div class="scroll">
          <table>
            <thead>
              <tr><th scope="col">Version</th><th scope="col">Update</th><th scope="col">People, 7 days</th><th scope="col">First seen</th></tr>
            </thead>
            <tbody>
              ${updates.map(
                (row) =>
                  html`<tr><th scope="row">${row.version || html`<span class="muted">Unknown</span>`}</th><td>${updateLabel(row.updateId)}</td><td>${row.week}</td><td>${row.firstSeen}</td></tr>`,
              )}
            </tbody>
          </table>
        </div>`
      : html`<p>No one has used the app in the last 7 days.</p>`}`;
}
