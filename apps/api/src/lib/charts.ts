import { html } from "hono/html";

/**
 * Charts for the admin pages, drawn on the server as inline SVG: no scripts, no external files, and no
 * style attributes, so a strict Content-Security-Policy still allows them. Colours come from CSS classes
 * (CHART_STYLE), which follow the page's light and dark palettes. Every chart has a title and description
 * for screen readers, a native tooltip per mark, and the same numbers as a table.
 */

export const CHART_STYLE = `
.chart { margin: 0.5rem 0 1rem; }
.chart svg { display: block; width: 100%; height: auto; overflow: visible; }
.chart figcaption { font-weight: 600; margin-bottom: 0.25rem; }
.chart .grid { stroke: var(--line); stroke-width: 1; }
.chart .axis { fill: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.chart .bar, .meter .bar { fill: var(--accent); pointer-events: none; }
.chart .line { fill: none; stroke: var(--accent); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; pointer-events: none; }
.chart .area { fill: var(--accent); opacity: 0.12; pointer-events: none; }
.chart .dot { fill: var(--accent); stroke: var(--bg); stroke-width: 2; pointer-events: none; }
.chart .hit { fill: transparent; }
.chart .hit:hover { fill: var(--line); opacity: 0.6; }
.chart details { font-size: 0.85rem; }
.meter .track { fill: var(--line); }
.heat td.cell { text-align: center; font-variant-numeric: tabular-nums; }
.heat .h1 { background: color-mix(in srgb, var(--accent) 10%, transparent); }
.heat .h2 { background: color-mix(in srgb, var(--accent) 20%, transparent); }
.heat .h3 { background: color-mix(in srgb, var(--accent) 32%, transparent); }
.heat .h4 { background: color-mix(in srgb, var(--accent) 44%, transparent); }
.heat .h5 { background: color-mix(in srgb, var(--accent) 56%, transparent); }
`;

export interface Point {
  /** A YYYY-MM-DD day. */
  day: string;
  value: number;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function shortDay(day: string): string {
  return `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}`;
}

const formatNumber = (value: number) => value.toLocaleString("en-CA");

/** A round number at or above the largest value, so the top gridline gets a tidy label. */
function niceMax(value: number): number {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * magnitude >= value) return step * magnitude;
  return 10 * magnitude;
}

interface ChartOptions {
  id: string;
  title: string;
  description: string;
  /** What one unit is called in tooltips and the table, such as "people". */
  unit: string;
  kind?: "bar" | "line";
  height?: number;
  /** A small chart in a grid of them: fewer labels. */
  compact?: boolean;
}

const WIDTH = 720;

/** Values over days, as bars (counts) or a line (levels such as daily active people). */
export function timeChart(points: Point[], options: ChartOptions) {
  const { id, title, description, unit, kind = "bar", compact = false } = options;
  const height = options.height ?? (compact ? 90 : 180);
  const left = compact ? 4 : 40;
  const right = 4;
  const top = 8;
  const bottom = 20;
  const plotWidth = WIDTH - left - right;
  const plotHeight = height - top - bottom;
  const max = niceMax(Math.max(0, ...points.map((point) => point.value)));
  const band = plotWidth / Math.max(points.length, 1);
  const gap = band >= 6 ? 2 : 0;
  const y = (value: number) => top + plotHeight - (value / max) * plotHeight;
  const ticks = compact ? [] : [0, max / 2, max];
  const labelEvery = Math.max(1, Math.ceil(points.length / (compact ? 2 : 6)));
  const total = points.reduce((sum, point) => sum + point.value, 0);

  const marks =
    kind === "bar"
      ? points.map((point, index) => {
          const barHeight = (point.value / max) * plotHeight;
          return point.value > 0
            ? html`<rect class="bar" x="${(left + index * band + gap / 2).toFixed(1)}" y="${y(point.value).toFixed(1)}" width="${Math.max(band - gap, 0.5).toFixed(1)}" height="${barHeight.toFixed(1)}" rx="${band >= 6 ? 2 : 0}" />`
            : "";
        })
      : (() => {
          const coords = points.map((point, index) => `${(left + index * band + band / 2).toFixed(1)},${y(point.value).toFixed(1)}`);
          const baseline = (top + plotHeight).toFixed(1);
          const first = (left + band / 2).toFixed(1);
          const last = (left + (points.length - 1) * band + band / 2).toFixed(1);
          return html`<polygon class="area" points="${first},${baseline} ${coords.join(" ")} ${last},${baseline}" /><polyline class="line" points="${coords.join(" ")}" />${
            points.length <= 31 ? points.map((_, index) => html`<circle class="dot" cx="${coords[index]!.split(",")[0]}" cy="${coords[index]!.split(",")[1]}" r="3" />`) : ""
          }`;
        })();

  return html`<figure class="chart">
    <figcaption>${title}${compact ? html` <span class="muted">(${formatNumber(total)})</span>` : ""}</figcaption>
    <svg viewBox="0 0 ${WIDTH} ${height}" role="img" aria-labelledby="${id}-title ${id}-desc">
      <title id="${id}-title">${title}</title>
      <desc id="${id}-desc">${description}</desc>
      ${ticks.map(
        (tick) => html`<line class="grid" x1="${left}" x2="${WIDTH - right}" y1="${y(tick).toFixed(1)}" y2="${y(tick).toFixed(1)}" /><text class="axis" x="${left - 6}" y="${(y(tick) + 4).toFixed(1)}" text-anchor="end">${formatNumber(tick)}</text>`,
      )}
      ${compact ? html`<line class="grid" x1="${left}" x2="${WIDTH - right}" y1="${top + plotHeight}" y2="${top + plotHeight}" />` : ""}
      ${marks}
      ${points.map(
        (point, index) =>
          html`<rect class="hit" x="${(left + index * band).toFixed(1)}" y="${top}" width="${band.toFixed(1)}" height="${plotHeight}"><title>${shortDay(point.day)}: ${formatNumber(point.value)} ${unit}</title></rect>`,
      )}
      ${points.map((point, index) =>
        index % labelEvery === 0 || index === points.length - 1
          ? index !== points.length - 1 && points.length - 1 - index < labelEvery / 2
            ? ""
            : html`<text class="axis" x="${(left + index * band + band / 2).toFixed(1)}" y="${height - 4}" text-anchor="${index === 0 ? "start" : index === points.length - 1 ? "end" : "middle"}">${shortDay(point.day)}</text>`
          : "",
      )}
    </svg>
    <details>
      <summary>Table</summary>
      <table>
        <thead><tr><th scope="col">Day</th><th scope="col">${unit}</th></tr></thead>
        <tbody>${[...points].reverse().map((point) => html`<tr><td>${point.day}</td><td>${formatNumber(point.value)}</td></tr>`)}</tbody>
      </table>
    </details>
  </figure>`;
}

/** A thin horizontal bar for a table row, sized against the row with the largest value. */
export function meter(value: number, max: number) {
  const width = max > 0 ? Math.max((100 * value) / max, value > 0 ? 1 : 0) : 0;
  return html`<svg class="meter" viewBox="0 0 100 8" preserveAspectRatio="none" width="140" height="8" aria-hidden="true"><rect class="track" width="100" height="8" rx="2" /><rect class="bar" width="${width.toFixed(1)}" height="8" rx="2" /></svg>`;
}

/** Ranked rows with a bar each. The numbers are in the table, so the bars need no labels of their own. */
export function rankedTable(rows: { label: unknown; value: number; note?: string }[], headings: [string, string]) {
  if (rows.length === 0) return html`<p class="muted">Nothing yet.</p>`;
  const max = Math.max(...rows.map((row) => row.value));
  return html`<table>
    <thead><tr><th scope="col">${headings[0]}</th><th scope="col">${headings[1]}</th><th scope="col"><span class="visually-hidden">Share</span></th></tr></thead>
    <tbody>${rows.map((row) => html`<tr><td>${row.label}</td><td>${formatNumber(row.value)}${row.note ? html` <span class="muted">${row.note}</span>` : ""}</td><td>${meter(row.value, max)}</td></tr>`)}</tbody>
  </table>`;
}

/** Retention cohorts as a table, shaded by percentage in one hue. */
export function retentionTable(cohorts: { week: string; size: number; rates: (number | null)[] }[]) {
  const columns = cohorts.length;
  const shade = (rate: number) => (rate === 0 ? "" : `h${Math.min(5, Math.ceil(rate / 20))}`);
  return html`<table class="heat">
    <caption class="muted">Share of each signup week's people who used the app 0, 1, 2… weeks later. Weeks start on Monday (UTC); the newest is still in progress.</caption>
    <thead><tr><th scope="col">Signed up</th><th scope="col">People</th>${Array.from({ length: columns }, (_, week) => html`<th scope="col">Wk ${week}</th>`)}</tr></thead>
    <tbody>${cohorts.map(
      (cohort) => html`<tr><th scope="row">${shortDay(cohort.week)}</th><td>${formatNumber(cohort.size)}</td>${Array.from({ length: columns }, (_, week) => {
        const rate = cohort.rates[week];
        return rate === null || rate === undefined ? html`<td class="cell muted">–</td>` : html`<td class="cell ${shade(rate)}">${rate}%</td>`;
      })}</tr>`,
    )}</tbody>
  </table>`;
}

/** Each step as a bar, with its share of the first step and of the one before. */
export function funnelTable(steps: { step: string; people: number }[]) {
  const first = steps[0]?.people ?? 0;
  const percent = (part: number, whole: number) => (whole > 0 ? `${Math.round((100 * part) / whole)}%` : "–");
  return html`<table>
    <thead><tr><th scope="col">Step</th><th scope="col">People</th><th scope="col">Of signups</th><th scope="col">Of previous step</th><th scope="col"><span class="visually-hidden">Share</span></th></tr></thead>
    <tbody>${steps.map(
      (step, index) =>
        html`<tr><td>${step.step}</td><td>${formatNumber(step.people)}</td><td>${percent(step.people, first)}</td><td>${index === 0 ? "" : percent(step.people, steps[index - 1]!.people)}</td><td>${meter(step.people, first)}</td></tr>`,
    )}</tbody>
  </table>`;
}
