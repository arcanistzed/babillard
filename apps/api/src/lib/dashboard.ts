import { html } from "hono/html";
import { funnelTable, rankedTable, retentionTable, timeChart } from "./charts";
import { RANGES, type DailyMetric, type Overview } from "./metrics";

/** The admin overview's body. The numbers come from loadOverview, the same data /admin/metrics.json returns for scripts and tests. */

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

/** The first day activity was counted. Ranges reaching further back show no activity before it. */
const COUNTING_SINCE = "2026-11-29";

/** Engagement charts, in the order people go from a topic to a meetup. */
const ENGAGEMENT = [
  ["topic_joins", "Topics joined", "joins"],
  ["matches", "Matches", "matches"],
  ["groups", "Groups formed", "groups"],
  ["messages", "Messages sent", "messages"],
  ["meetups_proposed", "Meetups proposed", "meetups"],
  ["meetups_confirmed", "Meetups confirmed", "meetups"],
  ["meetups_attended", "Meetups people said happened, by meetup day", "meetups"],
] as const;

/** Health charts: errors, and the safety signals people send. */
const HEALTH = [
  ["crashes", "App crashes", "reports"],
  ["server_errors", "Server errors", "errors"],
  ["reports", "Reports", "reports"],
  ["blocks", "Blocks", "blocks"],
  ["accounts_deleted", "Accounts deleted", "accounts"],
] as const;

export function renderOverview(overview: Overview) {
  const { users, range, attention, allTime } = overview;
  const days = range.days;
  const tile = (label: string, value: number, note: unknown = "") => html`<li><strong>${n(value)}</strong>${label}${note ? html`<br />${note}` : ""}</li>`;
  const rangeText = `the last ${days} days`;
  const charts = (list: readonly (readonly [DailyMetric, string, string])[]) =>
    list.map(([metric, title, unit]) =>
      timeChart(series(overview, metric), { id: metric.replaceAll("_", "-"), title, description: `${title} per day over ${rangeText}, ${n(overview.totals[metric])} in all.`, unit, compact: true }),
    );
  const count = (value: number, one: string, many: string) => `${n(value)} ${value === 1 ? one : many}`;
  const otherReports = attention.openReports - attention.urgentReports;

  const needs = [
    attention.urgentReports && html`<li class="urgent"><a href="/admin/reports">${count(attention.urgentReports, "urgent report", "urgent reports")}</a> (safety, age or intimate images)</li>`,
    otherReports > 0 && html`<li><a href="/admin/reports">${count(otherReports, "other open report", "other open reports")}</a></li>`,
    attention.pendingTopics && html`<li><a href="/admin/topics">${count(attention.pendingTopics, "topic", "topics")} awaiting review</a></li>`,
    attention.pendingTakeaways && html`<li><a href="/admin/takeaways">${count(attention.pendingTakeaways, "takeaway", "takeaways")} awaiting review</a></li>`,
    attention.newCrashes && html`<li><a href="/admin/crashes">${count(attention.newCrashes, "new kind", "new kinds")} of app crash</a> in the last day</li>`,
    attention.serverErrors24h && html`<li><a href="/admin/server-errors">${count(attention.serverErrors24h, "server error", "server errors")}</a> in the last day</li>`,
  ].filter(Boolean);

  return html`
    <section class="attention" aria-labelledby="attention-title">
      <h2 id="attention-title">Needs attention</h2>
      ${needs.length ? html`<ul>${needs}</ul>` : html`<p class="muted">Nothing right now: no open reports, topics or takeaways to review, or new errors.</p>`}
    </section>

    <nav class="range" aria-label="Date range">
      <span class="muted">Charts show</span>
      ${RANGES.map((option) => html`<a href="/admin?days=${option}" ${option === days ? html`aria-current="page"` : ""}>${option} days</a>`)}
      <a class="plain" href="/admin/metrics.csv?days=${days}">Download CSV</a>
    </nav>

    <ul class="tiles" aria-label="Key numbers">
      ${tile("meetups that really happened", allTime.met, html`<span class="delta">since the start, of ${n(allTime.confirmed)} confirmed</span>`)}
      ${tile("active in the last 7 days", users.wau, change(users.wau, users.previous.wau, "week"))}
      ${tile("active in the last 30 days", users.mau, change(users.mau, users.previous.mau, "30 days"))}
      ${tile("open accounts", users.active, html`<span class="delta">${n(users.onboarded)} finished setting up</span>`)}
      ${tile("signups in the last 7 days", users.signups.last7, change(users.signups.last7, users.previous.signups7, "week"))}
      ${tile("signups in the last 30 days", users.signups.last30, change(users.signups.last30, users.previous.signups30, "30 days"))}
      ${tile("phones with notifications on", users.pushTokens)}
      ${tile("waiting for an iPhone version", allTime.iphoneWaitlist)}
    </ul>
    <p class="muted">Active means the app made a signed-in request that day (UTC). Today is drawn faded because it isn't over.${
      range.from < COUNTING_SINCE ? ` Counting started on ${COUNTING_SINCE}, so earlier days show no activity.` : ""
    }</p>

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
    <p class="muted">People who signed up in ${rangeText}, not counting deleted accounts. The chat step counts chats where anyone has written.</p>
    ${funnelTable(overview.funnel)}

    <h2>Who</h2>
    <h3>Top cities</h3>
    <p class="muted">People set up in each city, and how many used the app this week. Matching needs enough active people in one place.</p>
    ${rankedTable(
      overview.cities.map((city) => ({ label: city.name, value: city.people, extra: city.active7 })),
      ["City", "People", "Active, 7 days"],
    )}
    <h3>App versions, last 7 days</h3>
    ${rankedTable(
      overview.versions.map((version) => ({ label: version.appVersion || "Unknown (older app)", value: version.people })),
      ["Version", "People"],
    )}

    <h2>Engagement</h2>
    <div class="columns">${charts(ENGAGEMENT)}</div>
    <h3>Most-joined topics in ${rangeText}</h3>
    ${rankedTable(
      overview.topTopics.map((topic) => ({ label: topic.title, value: topic.joins })),
      ["Topic", "Joins"],
    )}

    <h2>Health</h2>
    <p class="muted">Details of each error are under <a href="/admin/crashes">Crashes</a> and <a href="/admin/server-errors">Server errors</a>.</p>
    <div class="columns">${charts(HEALTH)}</div>
  `;
}
