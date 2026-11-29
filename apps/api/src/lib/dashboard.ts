import { html } from "hono/html";
import { funnelTable, rankedTable, retentionTable, timeChart } from "./charts";
import { RANGES, type DailyMetric, type ErrorGroup, type Overview } from "./metrics";

/** The admin overview's body. The numbers come from loadOverview, the same data /admin/metrics.json returns. */

const n = (value: number) => value.toLocaleString("en-CA");

function series(overview: Overview, metric: DailyMetric) {
  return overview.daily.map((day) => ({ day: day.day, value: day[metric] }));
}

/** How a number compares with the period before, in words, so it doesn't rely on colour or an arrow alone. */
function change(current: number, previous: number, period: string) {
  if (previous === 0) return current === 0 ? "" : html`<span class="delta">new since the ${period} before</span>`;
  const percent = Math.round((100 * (current - previous)) / previous);
  if (percent === 0) return html`<span class="delta">same as the ${period} before</span>`;
  const up = percent > 0;
  return html`<span class="delta ${up ? "up" : "down"}"><span aria-hidden="true">${up ? "▲" : "▼"}</span> ${up ? "up" : "down"} ${Math.abs(percent)}% on the ${period} before</span>`;
}

const NEW_MS = 24 * 60 * 60 * 1000;

function errorTable(groups: ErrorGroup[], base: string, kind: "crash" | "server", now: number) {
  if (groups.length === 0) return html`<p class="muted">None in the last 30 days.</p>`;
  return html`<div class="scroll"><table>
    <thead><tr><th scope="col">Error</th><th scope="col">Times</th><th scope="col">${kind === "crash" ? "Versions" : "Routes"}</th><th scope="col">Last seen</th></tr></thead>
    <tbody>${groups.map(
      (group) => html`<tr>
        <td><a href="${base}/${group.fingerprint}" class="${group.fatal ? "urgent" : ""}">${group.message.slice(0, 120) || "(no message)"}</a>${
          now - group.firstSeen < NEW_MS ? html` <span class="badge">New in the last day</span>` : ""
        }</td>
        <td>${n(group.count)}</td>
        <td>${((kind === "crash" ? group.versions : group.route) ?? "").split(",").join(", ") || "–"}</td>
        <td>${new Date(group.lastSeen).toISOString().slice(0, 16).replace("T", " ")}</td>
      </tr>`,
    )}</tbody>
  </table></div>`;
}

export function renderOverview(overview: Overview, allTime: unknown) {
  const { users, range, attention } = overview;
  const now = Date.parse(overview.generatedAt);
  const days = range.days;
  const tile = (label: string, value: number | string, note: unknown = "") =>
    html`<li><strong>${typeof value === "number" ? n(value) : value}</strong>${label}${note ? html`<br />${note}` : ""}</li>`;
  const rangeText = `the last ${days} days`;
  // Today isn't over, so stickiness averages the last 7 whole days.
  const lastWeek = overview.daily.slice(-8, -1);
  const averageDau = lastWeek.reduce((sum, day) => sum + day.active, 0) / Math.max(lastWeek.length, 1);
  const stickiness = users.mau > 0 ? `${Math.round((100 * averageDau) / users.mau)}%` : "–";

  const needs = [
    attention.urgentReports && html`<li class="urgent"><a href="/admin/reports">${n(attention.urgentReports)} urgent ${attention.urgentReports === 1 ? "report" : "reports"}</a> (safety, age or intimate images)</li>`,
    attention.openReports - attention.urgentReports > 0 &&
      html`<li><a href="/admin/reports">${n(attention.openReports - attention.urgentReports)} other open ${attention.openReports - attention.urgentReports === 1 ? "report" : "reports"}</a></li>`,
    attention.pendingTopics && html`<li><a href="/admin/topics">${n(attention.pendingTopics)} ${attention.pendingTopics === 1 ? "topic" : "topics"} awaiting review</a></li>`,
    attention.newCrashes && html`<li><a href="/admin/crashes">${n(attention.newCrashes)} new kind${attention.newCrashes === 1 ? "" : "s"} of app crash</a> in the last day</li>`,
    attention.serverErrors24h && html`<li><a href="/admin/server-errors">${n(attention.serverErrors24h)} server ${attention.serverErrors24h === 1 ? "error" : "errors"}</a> in the last day</li>`,
  ].filter(Boolean);

  return html`
    <section class="attention" aria-labelledby="attention-title">
      <h2 id="attention-title">Needs attention</h2>
      ${needs.length ? html`<ul>${needs}</ul>` : html`<p class="muted">Nothing right now: no open reports, topics to review or new errors.</p>`}
    </section>

    <nav class="range" aria-label="Date range">
      <span class="muted">Charts show</span>
      ${RANGES.map((option) => html`<a href="/admin?days=${option}" ${option === days ? html`aria-current="page"` : ""}>${option} days</a>`)}
      <span class="muted">· Download</span> <a class="plain" href="/admin/metrics.csv?days=${days}">CSV</a> <a class="plain" href="/admin/metrics.json?days=${days}">JSON</a>
    </nav>

    <ul class="tiles" aria-label="People">
      ${tile("people active today", users.dau)}
      ${tile("active in the last 7 days", users.wau, change(users.wau, users.previous.wau, "week"))}
      ${tile("active in the last 30 days", users.mau, change(users.mau, users.previous.mau, "30 days"))}
      ${tile("stickiness", stickiness, html`<span class="delta">an average day's people as a share of the month's</span>`)}
      ${tile("signups today", users.signups.today)}
      ${tile("signups in the last 7 days", users.signups.last7, change(users.signups.last7, users.previous.signups7, "week"))}
      ${tile("signups in the last 30 days", users.signups.last30, change(users.signups.last30, users.previous.signups30, "30 days"))}
      ${tile("open accounts", users.active, html`<span class="delta">${n(users.onboarded)} finished setting up</span>`)}
    </ul>
    <p class="muted">Active means the app made a signed-in request that day (UTC). Counting started when this dashboard shipped, so earlier days show no activity. Today is drawn faded because it isn't over.</p>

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
    <h3>Top cities</h3>
    <p class="muted">People who finished setting up in each city, and how many of them used the app this week. Matching needs enough active people in one place.</p>
    ${rankedTable(
      overview.cities.map((city) => ({ label: city.name, value: city.people, extra: city.active7 })),
      ["City", "People", "Active, 7 days"],
    )}
    <div class="columns">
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
    ${errorTable(overview.crashes, "/admin/crashes", "crash", now)}
    <h3>Top server errors, last 30 days</h3>
    ${errorTable(overview.serverErrors, "/admin/server-errors", "server", now)}

    <h2>All time</h2>
    ${allTime}
  `;
}
