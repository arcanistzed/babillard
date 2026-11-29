import type { Context } from "hono";
import { html, raw } from "hono/html";
import { LEGAL_PATHS, type Language, type LegalPage } from "../legal/content";
import { SOURCE_URL } from "@babillard/shared";
import { FLYER_STYLE } from "./flyer";

/**
 * The frame for every page the API serves to browsers: the policies, invites, and share
 * pages. It borrows the landing page's look (apps/site): the same fonts, colours, header,
 * and footer, so following a link from the app doesn't feel like leaving it.
 */

const LEGAL_NAMES: Record<LegalPage, Record<Language, string>> = {
  privacy: { en: "Privacy", fr: "Confidentialité" },
  terms: { en: "Terms", fr: "Conditions" },
  safety: { en: "Safety", fr: "Sécurité" },
};

/** The app's fonts and colours (apps/mobile/src/theme.ts) for the web. The public pages and the admin pages both start from it. */
export const BRAND_STYLE = `
@font-face { font-family: "Bricolage"; src: url("/site/fonts/bricolage-800.woff2") format("woff2"); font-weight: 800; font-display: swap; }
@font-face { font-family: "Bricolage"; src: url("/site/fonts/bricolage-600.woff2") format("woff2"); font-weight: 600; font-display: swap; }
@font-face { font-family: "Atkinson"; src: url("/site/fonts/atkinson-400.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "Atkinson"; src: url("/site/fonts/atkinson-700.woff2") format("woff2"); font-weight: 700; font-display: swap; }
:root { color-scheme: light dark; --paper: #EEF0F8; --surface: #FFFFFF; --ink: #15173D; --muted: #55597A; --line: #D5D8E8; --control: #777CA0; --accent: #C7146F; --accent-hover: #A80F5C; --on-accent: #FFFFFF; --danger: #B3261E; --good: #0B6B4F; --panel: #15173D; --on-panel: #EEF0F8; --gutter: clamp(16px, 4vw, 40px); }
@media (prefers-color-scheme: dark) { :root { --paper: #13142E; --surface: #1E2045; --ink: #EEF0FA; --muted: #A9ADCB; --line: #34376B; --control: #7F85BD; --accent: #FF6AAE; --accent-hover: #FF8FC2; --on-accent: #15173D; --danger: #FF8A80; --good: #6FE0B8; --panel: #0B0C22; --on-panel: #EEF0FA; } }
`;

const STYLE = `
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 400 1.0625rem/1.65 "Atkinson", system-ui, sans-serif; display: flex; flex-direction: column; min-height: 100vh; }
a { color: inherit; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; border-radius: 4px; }
.bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px var(--gutter); border-bottom: 1px solid var(--line); background: var(--paper); }
.brand { display: flex; align-items: center; gap: 10px; font: 800 1.2rem/1 "Bricolage", system-ui, sans-serif; text-decoration: none; }
.brand img { border-radius: 8px; }
.bar nav { display: flex; align-items: center; gap: 16px; font-weight: 700; font-size: 0.95rem; }
.bar nav a { display: inline-flex; align-items: center; min-height: 44px; text-decoration: none; }
.bar nav a:hover { text-decoration: underline; text-underline-offset: 4px; }
main { flex: 1; width: 100%; max-width: 44rem; margin: 0 auto; padding: clamp(32px, 6vw, 64px) var(--gutter) 72px; }
h1, h2, h3 { font-family: "Bricolage", system-ui, sans-serif; letter-spacing: -0.015em; text-wrap: balance; }
h1 { font-weight: 800; font-size: clamp(2.2rem, 7vw, 3.4rem); line-height: 1; margin: 0 0 16px; }
h2 { font-weight: 800; font-size: clamp(1.35rem, 3.6vw, 1.7rem); line-height: 1.15; margin: 44px 0 10px; }
h3 { font-weight: 600; font-size: 1.15rem; margin: 28px 0 6px; }
p, ul { margin: 0 0 16px; }
ul { padding-left: 1.3rem; }
li { margin: 6px 0; }
li::marker { color: var(--accent); }
strong { font-weight: 700; }
.meta, .muted { color: var(--muted); }
.meta { font-size: 0.95rem; margin-bottom: 8px; }
.tabs { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 28px; padding: 0; list-style: none; }
.tabs a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 16px; border: 2px solid var(--ink); border-radius: 999px; font-weight: 700; font-size: 0.95rem; text-decoration: none; }
.tabs a[aria-current="page"] { background: var(--ink); color: var(--paper); }
.button { display: inline-flex; align-items: center; min-height: 50px; padding: 0 22px; border-radius: 10px; background: var(--accent); color: var(--on-accent); font-weight: 700; text-decoration: none; }
a.on-desktop { display: none !important; }
@media (min-width: 861px) and (not (pointer: coarse)) { .on-phone { display: none !important; } a.on-desktop { display: inline-flex !important; } }
.button:hover { background: var(--accent-hover); }
button.button { border: 0; font: inherit; font-weight: 700; cursor: pointer; }
.form { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; margin: 0 0 20px; }
.form label { display: flex; flex-direction: column; gap: 6px; flex: 1 1 16rem; font-weight: 700; }
.form input[type="email"] { min-height: 50px; padding: 0 14px; border: 2px solid var(--line); border-radius: 10px; background: var(--surface); color: var(--ink); font: inherit; }
.form input[type="email"]:focus-visible, .form input[aria-invalid="true"] { border-color: var(--accent); }
.form .error { flex-basis: 100%; margin: 0; color: var(--accent); font-weight: 700; }
.trap { position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden; }
blockquote { margin: 0 0 14px; padding: 14px 18px; background: var(--surface); border-left: 4px solid var(--accent); border-radius: 0 10px 10px 0; }
.card { background: var(--surface); border: 1px solid var(--line); border-radius: 14px; padding: 20px 22px; margin: 0 0 20px; }
main.wide { max-width: 64rem; display: flex; flex-direction: column; justify-content: center; }
.lead { font-size: 1.1875rem; line-height: 1.55; }
.when { font-weight: 700; font-size: 1.125rem; }
.foot { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px 24px; padding: 24px var(--gutter) 32px; background: var(--panel); color: var(--on-panel); font-size: 0.95rem; }
.foot ul { display: flex; flex-wrap: wrap; gap: 6px 22px; list-style: none; margin: 0; padding: 0; }
.foot li { margin: 0; }
.foot li::marker { content: none; }
.foot a { display: inline-block; padding: 6px 0; text-decoration: none; }
.foot a:hover { text-decoration: underline; text-underline-offset: 4px; }
.foot p { margin: 0; color: #A9ADCB; }
`;

export interface PageOptions {
  /** The same page in the other language, for the header's language link. */
  alternate?: string;
  /** Share pages carry an unguessable link and shouldn't appear in search results. */
  hidden?: boolean;
  /** What search results and link previews say under the title. */
  description?: string;
  /** This page's own path, for search engines. Left out of pages that aren't indexed. */
  path?: string;
  /** Room for a flyer beside the text. */
  wide?: boolean;
}

const ORIGIN = "https://babillard.app";

/**
 * The nonce an inline script needs under the Content-Security-Policy set in index.ts:
 * html`<script nonce="${scriptNonce(c)}">...</script>`. It's new for every request.
 * Inline event handlers (onclick and the like) never run, so wire them up inside a script.
 */
export function scriptNonce(c: Context): string {
  return c.get("secureHeadersNonce") ?? "";
}

/** Downloads the app on a phone. The file is no use on a computer, so there it goes to the home page's QR code. */
export function appLink(language: Language, label: string, style = "") {
  return html`<a class="${style} on-phone" href="/download/android">${label}</a><a class="${style} on-desktop" href="${language === "fr" ? "/fr/#get" : "/#get"}">${label}</a>`;
}

export function page(title: string, body: unknown, language: Language = "en", options: PageOptions = {}) {
  const fr = language === "fr";
  const other: Language = fr ? "en" : "fr";
  const home = fr ? "/fr/" : "/";
  const legal = [
    ...(Object.keys(LEGAL_PATHS) as LegalPage[]).map((name) => html`<li><a href="${LEGAL_PATHS[name][language]}">${LEGAL_NAMES[name][language]}</a></li>`),
    html`<li><a href="${SOURCE_URL}">${fr ? "Code source" : "Source code"}</a></li>`,
    html`<li><a href="mailto:info@babillard.app">Contact</a></li>`,
  ];
  return html`<!doctype html>
    <html lang="${fr ? "fr-CA" : "en-CA"}">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        ${options.hidden ? html`<meta name="robots" content="noindex" />` : ""}
        <title>${title} · Babillard</title>
        ${options.description ? html`<meta name="description" content="${options.description}" /><meta property="og:description" content="${options.description}" />` : ""}
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content="Babillard" />
        <meta property="og:title" content="${title}" />
        <meta property="og:image" content="${ORIGIN}/site/${fr ? "share-fr" : "share"}.png" />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="twitter:card" content="summary_large_image" />
        ${options.path && !options.hidden ? html`<link rel="canonical" href="${ORIGIN}${options.path}" /><meta property="og:url" content="${ORIGIN}${options.path}" />` : ""}
        ${options.path && options.alternate ? html`<link rel="alternate" hreflang="${language}-CA" href="${ORIGIN}${options.path}" /><link rel="alternate" hreflang="${other}-CA" href="${ORIGIN}${options.alternate}" />` : ""}
        <meta name="theme-color" content="#EEF0F8" media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content="#13142E" media="(prefers-color-scheme: dark)" />
        <link rel="icon" href="/site/icon.png" />
        <link rel="apple-touch-icon" href="/site/icon.png" />
        <link rel="preload" href="/site/fonts/bricolage-800.woff2" as="font" type="font/woff2" crossorigin />
        <style>${raw(BRAND_STYLE + STYLE + FLYER_STYLE)}</style>
      </head>
      <body>
        <header class="bar">
          <a class="brand" href="${home}"><img src="/site/icon.png" alt="" width="32" height="32" />Babillard</a>
          <nav>${options.alternate ? html`<a href="${options.alternate}" hreflang="${other}" lang="${other}">${fr ? "English" : "Français"}</a>` : ""}${appLink(language, fr ? "Télécharger" : "Download")}</nav>
        </header>
        <main class="${options.wide ? "wide" : ""}">${body}</main>
        <footer class="foot">
          <ul>${legal}</ul>
          <p>Babillard</p>
        </footer>
      </body>
    </html>`;
}

export function legalTabs(current: LegalPage, language: Language) {
  return html`<ul class="tabs">${(Object.keys(LEGAL_PATHS) as LegalPage[]).map(
    (name) => html`<li><a href="${LEGAL_PATHS[name][language]}" ${name === current ? html`aria-current="page"` : ""}>${LEGAL_NAMES[name][language]}</a></li>`,
  )}</ul>`;
}
