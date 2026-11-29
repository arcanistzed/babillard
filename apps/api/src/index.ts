import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { NONCE, secureHeaders } from "hono/secure-headers";
import { runSweep } from "./cron";
import { getDb } from "./db";
import { recordServerError } from "./lib/metrics";
import admin from "./routes/admin";
import auth from "./routes/auth";
import clientErrors from "./routes/clientErrors";
import conversations from "./routes/conversations";
import deck from "./routes/deck";
import devices from "./routes/devices";
import me from "./routes/me";
import meetups from "./routes/meetups";
import people from "./routes/people";
import publicRoutes, { notFoundPage } from "./routes/public";
import safety from "./routes/safety";
import type { AppEnv } from "./types";

export { ChatRoom } from "./do/ChatRoom";
export { Cohort } from "./do/Cohort";

const app = new Hono<AppEnv>();

app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse();
  console.error(JSON.stringify({ event: "unhandled_error", path: c.req.path, error: String(error), stack: error.stack }));
  // Kept for the admin dashboard. It stores the route pattern rather than the path, so no IDs.
  c.executionCtx.waitUntil(recordServerError(getDb(c.env), { method: c.req.method, routePath: c.req.routePath, path: c.req.path }, error));
  return c.json({ error: "internal_error" }, 500);
});
app.notFound(notFoundPage);

// The app loads avatars natively, and cross-origin rules don't apply to it.
// The policy covers the pages the Worker renders. An inline script runs only with this request's
// nonce, from scriptNonce in lib/page.ts. Inline styles and style attributes are allowed: pages and
// flyers use them, and they can't run code.
const addSecureHeaders = secureHeaders({
  crossOriginResourcePolicy: false,
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'", NONCE],
    styleSrc: ["'self'", "'unsafe-inline'"],
    imgSrc: ["'self'", "data:"],
    objectSrc: ["'none'"],
    baseUri: ["'none'"],
    frameAncestors: ["'none'"],
  },
});
// A WebSocket upgrade response has immutable headers, so setting any would throw.
app.use((c, next) => (c.req.header("upgrade")?.toLowerCase() === "websocket" ? next() : addSecureHeaders(c, next)));

app.route("/", publicRoutes);
app.route("/auth", auth);
// Before /me, so only this router's middleware runs for it.
app.route("/me/devices", devices);
app.route("/me", me);
app.route("/deck", deck);
app.route("/people", people);
app.route("/conversations", conversations);
app.route("/meetups", meetups);
app.route("/safety", safety);
app.route("/admin", admin);
app.route("/client-errors", clientErrors);

export default {
  fetch: app.fetch,
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(runSweep(env));
  },
} satisfies ExportedHandler<Env>;
