import { html } from "hono/html";
import { funnelTable, rankedTable, retentionTable, timeChart } from "./charts";
import { RANGES, type DailyMetric, type ErrorGroup, type Overview } from "./metrics";

/** The admin overview's body. The numbers come from loadOverview, the same data /admin/metrics.json returns. */

const n = (value: number) => value.toLocaleString("en-CA");

function series(overview: Overview, metric: DailyMetric) {
  return overview.daily.map((day) => ({ day: day.day, value: day[metric] }));
}

function errorTable(groups: ErrorGroup[], base: string, kind: "crash" | "server") {
  if (groups.length === 0) return html`<p class="muted">None in the last 30 days.</p>`;
  return html`<table>
    <thead><tr><th scope="col">Error</th><th scope="col">Times</th><th scope="col">${kind === "crash" ? "Versions" : "Routes"}</th><th scope="col">Last seen</th></tr></thead>
    <tbody>${groups.map(
      (group) => html`<tr>
        <td><a href="${base}/${group.fingerprint}" class="${group.fatal ? "urgent" : ""}">${group.message.slice(0, 120) || "(no message)"}</a></td>
        <td>${n(group.count)}</td>
        <td>${(kind === "crash" ? group.versions : group.route) || "–"}</td>
        <td>${new Date(group.lastSeen).toISOString().slice(0, 16).replace("T", " ")}</td>
      </tr>`,
    )}</tbody>
  </table>`;
}

export function renderOverview(overview: Overview, allTime: unknown) {
  const { users, range } = overview;
  const days = range.days;
  const tile = (label: string, value: number, note = "") => html`<li><strong>${n(value)}</strong>${label}${note ? html` <span class="muted">${note}</span>` : ""}</li>`;
  const rangeText = `the last ${days} days`;

  return html`
    <p class="range">
      Showing ${rangeText} (UTC):
      ${RANGES.map((option) => html`<a href="/admin?days=${option}" ${option === days ? html`aria-current="page"` : ""}>${option} days</a> `)}
      · <a href="/admin/metrics.json?days=${days}">JSON</a>
    </p>

    <ul class="tiles" aria-label="People">
      ${tile("active accounts", users.active)}
      ${tile("finished setting up", users.onboarded)}
      ${tile("active today", users.dau)}
      ${tile("active, 7 days", users.wau)}
      ${tile("active, 30 days", users.mau)}
      ${tile("signups today", users.signups.today)}
      ${tile("signups, 7 days", users.signups.last7)}
      ${tile("signups, 30 days", users.signups.last30)}
    </ul>
    <p class="muted">Active means the app made a signed-in request that day. Counting started when this dashboard shipped, so earlier days show no activity.</p>

    ${timeChart(series(overview, "active"), {
      id: "dau",
      title: "People active each day",
      description: `Daily active people over ${rangeText}. Today so far: ${n(users.dau)}.`,
      unit: "people",
      kind: "line",
    })}
    ${timeChart(series(overview, "signups"), {
      id: "signups",
      title: "Signups each day",
      description: `New accounts per day over ${rangeText}, ${n(overview.totals.signups)} in all.`,
      unit: "signups",
    })}

    <h2>Retention</h2>
    ${retentionTable(overview.retention)}

    <h2>Funnel</h2>
    <p class="muted">People who signed up in ${rangeText}, not counting deleted accounts, and how far they got. Messages are end-to-end encrypted, so the server can't tell who wrote; the chat step counts people in a chat where anyone has written.</p>
    ${funnelTable(overview.funnel)}

    <h2>Who</h2>
    <div class="columns">
      <section><h3>Top cities</h3>${rankedTable(
        overview.cities.map((city) => ({ label: city.name, value: city.people })),
        ["City", "People"],
      )}</section>
      <section><h3>App versions, last 7 days</h3>${rankedTable(
        overview.versions.map((version) => ({ label: version.appVersion || "Unknown (older app)", value: version.people })),
        ["Version", "People"],
      )}</section>
      <section><h3>Platforms, last 7 days</h3>${rankedTable(
        overview.platforms.map((platform) => ({ label: platform.platform || "Unknown (older app)", value: platform.people })),
        ["Platform", "People"],
      )}</section>
    </div>

    <h2>Engagement</h2>
    <div class="columns">
      ${(
        [
          ["topic_swipes", "Topic swipes", "swipes"],
          ["topic_joins", "Topics joined", "joins"],
          ["people_swipes", "People swipes", "swipes"],
          ["matches", "Matches", "matches"],
          ["groups", "Groups formed", "groups"],
          ["messages", "Messages sent", "messages"],
          ["meetups_proposed", "Meetups proposed", "meetups"],
          ["meetups_confirmed", "Meetups confirmed, by meetup day", "meetups"],
          ["meetups_attended", "Meetups people said happened, by meetup day", "meetups"],
          ["reports", "Reports", "reports"],
          ["blocks", "Blocks", "blocks"],
          ["accounts_deleted", "Accounts deleted", "accounts"],
        ] as const
      ).map(([metric, title, unit]) =>
        timeChart(series(overview, metric), { id: metric, title, description: `${title} per day over ${rangeText}, ${n(overview.totals[metric])} in all.`, unit, compact: true }),
      )}
    </div>
    <h3>Most-joined topics in ${rangeText}</h3>
    ${rankedTable(
      overview.topTopics.map((topic) => ({ label: topic.title, value: topic.joins })),
      ["Topic", "Joins"],
    )}

    <h2>Health</h2>
    <ul class="tiles" aria-label="Health">
      <li><strong>${n(users.openReports)}</strong><a href="/admin/reports">open reports</a></li>
      <li><strong>${n(users.pushTokens)}</strong>phones with notifications on</li>
      <li><strong>${n(overview.totals.crashes)}</strong><a href="/admin/crashes">app crashes</a>, ${days} days</li>
      <li><strong>${n(overview.totals.server_errors)}</strong><a href="/admin/server-errors">server errors</a>, ${days} days</li>
    </ul>
    <div class="columns">
      ${timeChart(series(overview, "crashes"), { id: "crashes", title: "App crashes", description: `JavaScript errors the app reported per day over ${rangeText}.`, unit: "reports", compact: true })}
      ${timeChart(series(overview, "server_errors"), { id: "server-errors", title: "Server errors", description: `Unexpected API errors per day over ${rangeText}.`, unit: "errors", compact: true })}
    </div>
    <h3>Top app crashes, last 30 days</h3>
    <p class="muted">Only JavaScript errors reach this page. Native crashes and freezes don't; for installs from Google Play, see Android vitals in the Play Console.</p>
    ${errorTable(overview.crashes, "/admin/crashes", "crash")}
    <h3>Top server errors, last 30 days</h3>
    ${errorTable(overview.serverErrors, "/admin/server-errors", "server")}

    <h2>All time</h2>
    ${allTime}
  `;
}
