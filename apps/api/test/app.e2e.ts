import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LEGAL_VERSION, NEWCOMER_SWIPES, ageOn } from "@babillard/shared";
import { beforeAll, describe, expect, it } from "vitest";
import { ApiError, Client, createPerson, type PersonSeed } from "../scripts/api-client.ts";
import { canLinkInEmail, loginEmailContent } from "../src/lib/loginEmailContent.ts";
import { createHash, randomBytes } from "node:crypto";
import { generateDeviceKey, nearestCity, openMessage, sealMessage, searchCities, type Locality } from "@babillard/shared";

const apiDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT_OFFSET = Number(process.env.E2E_PORT_OFFSET ?? 0);
const BASE = `http://localhost:${8799 + PORT_OFFSET}`;
const PROD = `http://localhost:${8798 + PORT_OFFSET}`;
const DEV_DB = ".wrangler/e2e/dev";
const PROD_DB = ".wrangler/e2e/prod";

let counter = 0;
async function person(cityId: string, overrides: Partial<PersonSeed> = {}): Promise<Client & { email: string }> {
  counter += 1;
  const email = `e2e-${counter}@example.test`;
  const client = await createPerson(BASE, email, { displayName: `Person ${counter}`, cityId, ...overrides });
  return Object.assign(client, { email });
}

async function status(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
    return 200;
  } catch (error) {
    if (error instanceof ApiError) return error.status;
    throw error;
  }
}

interface SesRequest {
  method: string;
  path: string;
  authorization: string;
  amzDate: string;
  body: { FromEmailAddress: string; Destination: { ToAddresses: string[] }; Content: { Simple: { Subject: { Data: string }; Body: { Text: { Data: string }; Html: { Data: string } } } } };
}

function sesRequests(to: string): SesRequest[] {
  const file = readFileSync(join(apiDir, ".wrangler/e2e/ses.jsonl"), { encoding: "utf8", flag: "a+" });
  return file
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as SesRequest)
    .filter((request) => request.body.Destination.ToAddresses.includes(to));
}

/** The topic titles the fake Anthropic server was sent. */
function anthropicTitles(): string[] {
  const file = readFileSync(join(apiDir, ".wrangler/e2e/anthropic.jsonl"), { encoding: "utf8", flag: "a+" });
  return file.split("\n").filter(Boolean).map((line) => JSON.parse(line).title);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, label: string): Promise<T> {
  const deadline = Date.now() + 15_000;
  let last: T;
  do {
    last = await read();
    if (done(last)) return last;
    await sleep(200);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(last)}`);
}

function pushLog(): { userIds: string[]; title: string; body: string; data: { screen: string; id: string } }[] {
  const log = readFileSync(join(apiDir, ".wrangler/e2e/dev.log"), "utf8");
  return [...log.matchAll(/\{"event":"push".*?\}\}/g)].map((match) => JSON.parse(match[0]));
}

async function sweep(): Promise<void> {
  const response = await fetch(`${BASE}/__scheduled?cron=*/5+*+*+*+*`);
  expect(response.status).toBe(200);
  await sleep(500);
}

/** A message only its sender can read, for sends the server should refuse before it looks at who can read it. */
function sealedAlone(sender: Client, conversationId: string) {
  return { envelope: sealMessage({ text: "refused", conversationId, senderId: sender.id, sender: sender.device, readers: [sender.device.publicKey], random: randomBytes }) };
}

/** What the report screen sends: the keys for the reported message and its neighbours. */
async function evidenceNear(reporter: Client, conversationId: string, messageId: string) {
  const nearby = await reporter.read(conversationId, `?around=${messageId}`);
  return nearby.filter((message) => message.contentKey).map((message) => ({ messageId: message.id, contentKey: message.contentKey }));
}

function d1(command: string, database = DEV_DB): void {
  execFileSync(join(apiDir, "../../node_modules/.bin/wrangler"), ["d1", "execute", "babillard", "--local", "--persist-to", database, "--command", command], {
    cwd: apiDir,
    stdio: "pipe",
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
  });
}

/** Runs SQL on the dev database and returns the last statement's rows. */
function d1Rows<T = Record<string, unknown>>(command: string): T[] {
  const output = execFileSync(join(apiDir, "../../node_modules/.bin/wrangler"), ["d1", "execute", "babillard", "--local", "--persist-to", DEV_DB, "--json", "--command", command], {
    cwd: apiDir,
    stdio: "pipe",
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
  });
  const results = JSON.parse(output.toString()) as { results: T[] }[];
  return results.at(-1)?.results ?? [];
}

/**
 * People in Denver who have all blocked each other, so they wait for a topic without forming groups of their own.
 * Written straight to the database, since signing up this many through the API takes too long.
 */
function blockedCrowd(prefix: string, size: number): { id: string; token: string }[] {
  const crowd = Array.from({ length: size }, (_, i) => ({ id: `${prefix}${i}`, token: `${prefix}-token-${i}-${randomBytes(8).toString("hex")}` }));
  const now = Date.now();
  const values = (row: (p: { id: string; token: string }) => string) => crowd.map(row).join(", ");
  d1(
    `INSERT INTO users (id, email, dob, city_id, status, onboarded_at, terms_version, terms_accepted_at, last_active_at, created_at) VALUES ${values((p) => `('${p.id}', '${p.id}@example.test', '1995-01-01', 'denver-co-us', 'active', ${now}, '${LEGAL_VERSION}', ${now}, ${now}, ${now})`)}; ` +
      `INSERT INTO profiles (user_id, display_name, role, fields, looking_for) VALUES ${values((p) => `('${p.id}', 'Crowd', 'grad', '["economics"]', '["learning"]')`)}; ` +
      `INSERT INTO sessions (id, user_id, expires_at) VALUES ${values((p) => `('${createHash("sha256").update(p.token).digest("hex")}', '${p.id}', ${now + 86_400_000})`)}; ` +
      `INSERT INTO blocks (blocker_id, blocked_id, created_at) SELECT a.id, b.id, ${now} FROM users a JOIN users b ON a.id < b.id WHERE a.id LIKE '${prefix}%' AND b.id LIKE '${prefix}%'`,
  );
  return crowd;
}

/** Counts rows in the dev Worker's database, for state no endpoint shows. */
function devDbCount(query: string, ...args: string[]): number {
  const dir = join(apiDir, DEV_DB, "v3/d1/miniflare-D1DatabaseObject");
  const file = readdirSync(dir).find((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite");
  const db = new DatabaseSync(join(dir, file!), { readOnly: true });
  try {
    return Number((db.prepare(query).get(...args) as { n: number }).n);
  } finally {
    db.close();
  }
}

/** How many places in any cohort's storage still hold this person: waiting or grouped, left groups, and group rosters. */
function cohortRowsFor(userId: string): number {
  const dir = join(apiDir, DEV_DB, "v3/do/babillard-Cohort");
  let found = 0;
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".sqlite"))) {
    const db = new DatabaseSync(join(dir, file), { readOnly: true });
    try {
      const count = (query: string, ...args: string[]) => {
        try {
          return Number((db.prepare(query).get(...args) as { n: number }).n);
        } catch {
          // A cohort started before a table was added doesn't have it yet.
          return 0;
        }
      };
      found += count("SELECT count(*) AS n FROM members WHERE user_id = ?", userId);
      found += count("SELECT count(*) AS n FROM left_groups WHERE user_id = ?", userId);
      found += count("SELECT count(*) AS n FROM groups WHERE member_ids LIKE ?", `%${userId}%`);
    } finally {
      db.close();
    }
  }
  return found;
}

async function match(a: Client, b: Client, topicId: string): Promise<string> {
  await a.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
  await b.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
  await a.post(`/people/${b.id}/swipe`, { direction: "right" });
  const result = await b.post(`/people/${a.id}/swipe`, { direction: "right" });
  expect(result.matched).toBe(true);
  return result.conversationId;
}

function openSocket(client: Client, conversationId: string): Promise<{ socket: WebSocket; events: any[] }> {
  const url = `${BASE.replace("http", "ws")}/conversations/${conversationId}/ws`;
  const socket = new (WebSocket as any)(url, { headers: { authorization: `Bearer ${client.token}` } }) as WebSocket;
  const events: any[] = [];
  socket.addEventListener("message", (event) => events.push(String(event.data) === "pong" ? "pong" : JSON.parse(String(event.data))));
  return new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve({ socket, events }));
    socket.addEventListener("error", () => reject(new Error("socket failed")));
  });
}

describe("sign-in", () => {
  it("rejects protected routes without a session", async () => {
    expect(await status(new Client(BASE).get("/me"))).toBe(401);
  });

  it("signs in with a code, once", async () => {
    const client = new Client(BASE);
    const { devCode } = await client.post("/auth/start", { email: "code@example.test" });
    expect(devCode).toMatch(/^\d{6}$/);
    expect((await client.post("/auth/verify", { email: "code@example.test", code: devCode })).token).toBeTruthy();
    expect(await status(client.post("/auth/verify", { email: "code@example.test", code: devCode }))).toBe(401);
  });

  it("signs in with an emailed link token, once", async () => {
    const client = new Client(BASE);
    const { devToken } = await client.post("/auth/start", { email: "link@example.test" });
    expect((await client.post("/auth/verify", { token: devToken })).token).toBeTruthy();
    expect(await status(client.post("/auth/verify", { token: devToken }))).toBe(401);
  });

  it("does not use up the token when a mail scanner fetches the link", async () => {
    const client = new Client(BASE);
    const { devToken } = await client.post("/auth/start", { email: "scanner@example.test" });
    const page = await fetch(`${BASE}/auth/link?token=${devToken}`);
    expect(page.status).toBe(200);
    expect((await client.post("/auth/verify", { token: devToken })).token).toBeTruthy();
  });

  it("locks a code after five wrong guesses", async () => {
    const client = new Client(BASE);
    const email = "guess@example.test";
    const { devCode } = await client.post("/auth/start", { email });
    const wrong = devCode === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i += 1) expect(await status(client.post("/auth/verify", { email, code: wrong }))).toBe(401);
    expect(await status(client.post("/auth/verify", { email, code: devCode }))).toBe(401);
  });

  it("badges institution email without gating anyone else", async () => {
    const edu = await new Client(BASE).signIn("sam@cs.stanford.edu");
    const open = await new Client(BASE).signIn("sam@gmail.com");
    const canadian = await new Client(BASE).signIn("sam@uottawa.ca");
    expect((await canadian.get("/me")).verifiedInstitution).toBe(true);
    const eduMe = await edu.get("/me");
    expect(eduMe.verifiedInstitution).toBe(true);
    expect(eduMe.institutionDomain).toBe("cs.stanford.edu");
    expect((await open.get("/me")).verifiedInstitution).toBe(false);
  });

  it("logs out", async () => {
    const client = await new Client(BASE).signIn("logout@example.test");
    await client.post("/auth/logout");
    expect(await status(client.get("/me"))).toBe(401);
  });

  it("counts code guesses sent all at once, and stops taking codes for an address after twenty wrong ones in a day", async () => {
    const client = new Client(BASE);
    const email = "daily-guesses@example.test";
    const wrongFor = (code: string) => (code === "000000" ? "111111" : "000000");
    // Three links, each sent eight wrong guesses at once. Only five count on each, so that's fifteen.
    for (let link = 0; link < 3; link += 1) {
      const { devCode } = await client.post("/auth/start", { email });
      const guesses = await Promise.all(Array.from({ length: 8 }, () => status(client.post("/auth/verify", { email, code: wrongFor(devCode) }))));
      expect(guesses.every((code) => code === 401)).toBe(true);
    }
    // Nineteen wrong, so the right code still works, and doesn't count as a wrong one.
    const fourth = await client.post("/auth/start", { email });
    for (let i = 0; i < 4; i += 1) expect(await status(client.post("/auth/verify", { email, code: wrongFor(fourth.devCode) }))).toBe(401);
    expect((await client.post("/auth/verify", { email, code: fourth.devCode })).token).toBeTruthy();
    // The twentieth wrong guess closes codes for the day. The emailed link still signs in.
    const fifth = await client.post("/auth/start", { email });
    expect(await status(client.post("/auth/verify", { email, code: wrongFor(fifth.devCode) }))).toBe(401);
    await expect(client.post("/auth/verify", { email, code: fifth.devCode })).rejects.toMatchObject({ status: 401, body: { error: "use_link" } });
    expect((await client.post("/auth/verify", { token: fifth.devToken })).token).toBeTruthy();
  });

  it("only signs in with a link on the phone that asked for it, and still takes links from older apps", async () => {
    const client = new Client(BASE);
    const verifier = randomBytes(32).toString("base64url");
    const verifierHash = createHash("sha256").update(verifier).digest("hex");
    const bound = await client.post("/auth/start", { email: "bound-link@example.test", verifierHash });
    // Someone else's phone has no secret, or a different one.
    await expect(client.post("/auth/verify", { token: bound.devToken })).rejects.toMatchObject({ status: 401, body: { error: "use_code" } });
    await expect(client.post("/auth/verify", { token: bound.devToken, verifier: randomBytes(32).toString("base64url") })).rejects.toMatchObject({ status: 401, body: { error: "use_code" } });
    expect((await client.post("/auth/verify", { token: bound.devToken, verifier })).token).toBeTruthy();

    // The code still works anywhere.
    const byCode = await client.post("/auth/start", { email: "bound-code@example.test", verifierHash });
    expect((await client.post("/auth/verify", { email: "bound-code@example.test", code: byCode.devCode })).token).toBeTruthy();

    // An older app sends no secret either way. A current app offering one for such a link didn't ask for it.
    const old = await client.post("/auth/start", { email: "old-app-link@example.test" });
    await expect(client.post("/auth/verify", { token: old.devToken, verifier })).rejects.toMatchObject({ status: 401, body: { error: "use_code" } });
    expect((await client.post("/auth/verify", { token: old.devToken })).token).toBeTruthy();
  });

  it("closes the chat sockets and push token of the session signing out, and leaves the person's other phones alone", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "walkable-cities");
    const otherPhone = await new Client(BASE).signIn(a.email);
    await a.post("/me/push-token", { token: "ExponentPushToken[signing-out-phone]", platform: "android" });
    await otherPhone.post("/me/push-token", { token: "ExponentPushToken[staying-phone]", platform: "android" });
    const leaving = await openSocket(a, conversationId);
    const staying = await openSocket(otherPhone, conversationId);
    const closed = new Promise<number>((resolve) => leaving.socket.addEventListener("close", (event) => resolve(event.code)));

    await a.post("/auth/logout");
    expect(await closed).toBe(4001);
    expect(staying.socket.readyState).toBe(WebSocket.OPEN);
    expect(devDbCount("SELECT count(*) AS n FROM push_tokens WHERE token = ?", "ExponentPushToken[signing-out-phone]")).toBe(0);
    expect(devDbCount("SELECT count(*) AS n FROM push_tokens WHERE token = ?", "ExponentPushToken[staying-phone]")).toBe(1);
    staying.socket.close();
  });

  it("closes a retired phone's chat sockets", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "walkable-cities");
    const lost = await new Client(BASE).signIn(a.email);
    const lostSocket = await openSocket(lost, conversationId);
    const closed = new Promise<number>((resolve) => lostSocket.socket.addEventListener("close", (event) => resolve(event.code)));
    await a.post("/me/devices/retire", { publicKey: lost.device.publicKey, thisDevice: a.device.publicKey });
    expect(await closed).toBe(4001);
  });
});

describe("production settings", () => {
  it("never returns login secrets", async () => {
    const response = await fetch(`${PROD}/auth/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "prod@example.test" }),
    });
    const body = await response.json();
    expect(body).not.toHaveProperty("devCode");
    expect(body).not.toHaveProperty("devToken");
  });

  it("stops sending after three login emails in the window, without saying so", async () => {
    const send = () =>
      fetch(`${PROD}/auth/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "flood@example.test" }) });
    for (let i = 0; i < 5; i += 1) expect((await send()).status).toBe(200);
    expect(sesRequests("flood@example.test")).toHaveLength(3);
  });

  it("sends a correctly signed SES request with a working code and link", async () => {
    const email = "real-mail@example.test";
    const start = await fetch(`${PROD}/auth/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
    expect(start.status).toBe(200);

    const [request] = sesRequests(email);
    expect(request?.method).toBe("POST");
    expect(request?.path).toBe("/v2/email/outbound-emails");
    expect(request?.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAE2EFAKEKEY\/\d{8}\/ca-central-1\/ses\/aws4_request, SignedHeaders=\S+, Signature=[0-9a-f]{64}$/);
    expect(request?.amzDate).toMatch(/^\d{8}T\d{6}Z$/);
    expect(JSON.stringify(request)).not.toContain("e2e-fake-secret-value");
    expect(request?.body.FromEmailAddress).toBe("Babillard <login@example.test>");

    const text = request!.body.Content.Simple.Body.Text.Data;
    const code = /code is (\d{6})/.exec(text)?.[1];
    const link = /(http\S+\/auth\/link\?token=\S+)/.exec(text)?.[1];
    expect(code).toBeTruthy();
    expect(request!.body.Content.Simple.Subject.Data).toBe(`${code} is your Babillard code`);
    expect(request!.body.Content.Simple.Body.Html.Data).toContain(code);
    expect(link?.startsWith(PROD)).toBe(true);

    const landing = await fetch(link!);
    expect(await landing.text()).toContain("babillard://auth/link?token=");

    const client = new Client(PROD);
    const session = await client.post("/auth/verify", { email, code });
    expect(session.me.email).toBe(email);
    expect(await status(client.post("/auth/verify", { token: new URL(link!).searchParams.get("token") }))).toBe(401);
  });

  it("reports a clear error when SES refuses, without leaking details", async () => {
    const response = await fetch(`${PROD}/auth/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "ses-reject@example.test" }) });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "email_unavailable" });
    const log = await waitFor(
      async () => readFileSync(join(apiDir, ".wrangler/e2e/prod.log"), "utf8"),
      (text) => text.includes("SES returned 400 MessageRejected"),
      "SES failure in the log",
    );
    expect(log).not.toContain("e2e-fake-secret-value");
    expect(log).not.toMatch(/is your Babillard code/);
  });

  it("slows one network requesting codes for many different addresses", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const response = await fetch(`${PROD}/auth/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `limited-${i}@example.test` }) });
      statuses.push(response.status);
    }
    expect(statuses).toContain(429);
    expect(statuses.lastIndexOf(200)).toBeLessThan(statuses.indexOf(429));
    expect(sesRequests("limited-11@example.test")).toHaveLength(0);
  });

  it("caps the links one network can ask for in an hour, counting an IPv6 /64 as one network", async () => {
    const start = (email: string, ip: string) =>
      fetch(`${PROD}/auth/start`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify({ email }) });
    // Every address here is new to the per-minute limit, which counts them one by one.
    const statuses: number[] = [];
    for (let i = 1; i <= 21; i += 1) statuses.push((await start(`network-${i}@example.test`, `2001:db8:5:6::${i.toString(16)}`)).status);
    expect(statuses.slice(0, 20).every((code) => code === 200)).toBe(true);
    expect(statuses[20]).toBe(429);
    expect(sesRequests("network-21@example.test")).toHaveLength(0);
    expect((await start("other-network@example.test", "2001:db8:5:7::1")).status).toBe(200);
  });

  it("closes admin pages when Access is not configured", async () => {
    expect((await fetch(`${PROD}/admin`)).status).toBe(403);
    expect((await fetch(`${PROD}/admin/reports`, { headers: { "cf-access-jwt-assertion": "forged" } })).status).toBe(403);
    expect((await fetch(`${PROD}/admin/topics`, { method: "POST" })).status).toBe(403);
    expect((await fetch(`${PROD}/admin/users`)).status).toBe(403);
    expect((await fetch(`${PROD}/admin/users/anyone/unban`, { method: "POST" })).status).toBe(403);
  });
});

describe("sign-in email content", () => {
  it("leaves out workers.dev links, which mail filters treat as phishing", () => {
    const email = loginEmailContent("123456", "https://babillard.babillard.workers.dev/auth/link?token=abc");
    expect(email.subject).toBe("123456 is your Babillard code");
    for (const body of [email.text, email.html]) {
      expect(body).toContain("123456");
      expect(body).not.toContain("workers.dev");
      expect(body).not.toContain("token=");
      expect(body).not.toContain("Both expire");
    }
  });

  it("only allows links on the API's own domain", () => {
    expect(canLinkInEmail("https://babillard.babillard.workers.dev/admin/reports")).toBe(false);
    expect(canLinkInEmail("https://api.example.org/admin/reports")).toBe(true);
    expect(canLinkInEmail("https://babillard.babillard.workers.dev/auth/link", true)).toBe(true);
  });

  it("includes the link on the API's own domain", () => {
    const email = loginEmailContent("123456", "https://api.example.org/auth/link?token=abc");
    expect(email.text).toContain("https://api.example.org/auth/link?token=abc");
    expect(email.html).toContain('href="https://api.example.org/auth/link?token=abc"');
    expect(email.text).toContain("Both expire");
  });
});

describe("city data", () => {
  const localities: Locality[] = JSON.parse(readFileSync(join(apiDir, "seed/localities.json"), "utf8"));
  const nearest = (latitude: number, longitude: number) => nearestCity(localities, latitude, longitude)?.name;

  it("puts suburbs in their metro area when using location", () => {
    expect(nearest(45.394, -75.85)).toBe("Ottawa"); // Aylmer
    expect(nearest(45.477, -75.701)).toBe("Ottawa"); // Gatineau
    expect(nearest(45.31, -75.91)).toBe("Ottawa"); // Kanata
    expect(nearest(43.59, -79.64)).toBe("Toronto"); // Mississauga
    expect(nearest(45.57, -73.69)).toBe("Montréal"); // Laval
    expect(nearest(45.52, -73.58)).toBe("Montréal"); // The Plateau
    expect(nearest(49.19, -122.85)).toBe("Vancouver"); // Surrey
  });

  it("finds a metro area by searching a suburb or borough", () => {
    for (const [query, city] of [["aylmer", "Ottawa"], ["gatineau", "Ottawa"], ["stittsville", "Ottawa"], ["mississauga", "Toronto"], ["ville-marie", "Montréal"], ["laval", "Montréal"]] as const) {
      expect(searchCities(localities, query)[0]?.name, query).toBe(city);
    }
  });

  it("keeps separate Canadian cities separate", () => {
    expect(nearest(43.25, -79.87)).toBe("Hamilton");
    expect(nearest(43.46, -80.52)).toBe("Waterloo");
    expect(nearest(43.55, -80.25)).toBe("Guelph");
  });

  it("has no merged place left as its own row, and every move points at a real city", () => {
    const merged: Record<string, string> = JSON.parse(readFileSync(join(apiDir, "seed/merged-cities.json"), "utf8"));
    const ids = new Set(localities.map((locality) => locality.id));
    for (const [from, to] of Object.entries(merged)) {
      expect(ids.has(from), from).toBe(false);
      expect(ids.has(to), to).toBe(true);
    }
    expect(ids.has("aylmer-10-ca")).toBe(false);
    // Hand-merged suburbs need a move recorded too, or their old rows stay behind in production.
    expect(merged["aylmer-10-ca"]).toBe("ottawa-08-ca");
    expect(merged["gatineau-10-ca"]).toBe("ottawa-08-ca");
  });
});

describe("onboarding", () => {
  const profile = { displayName: "Test", bio: "", role: "grad", fields: ["law"], lookingFor: ["learning"], cityId: "london", campusId: null };

  it("keeps people out of the deck until they finish", async () => {
    const client = await new Client(BASE).signIn("unfinished@example.test");
    expect(await status(client.get("/deck/topics"))).toBe(403);
  });

  it("turns away under-18s and stores nothing", async () => {
    const client = await new Client(BASE).signIn("minor@example.test");
    const year = new Date().getUTCFullYear() - 17;
    expect(await status(client.put("/me/onboarding", { acceptedTerms: true, ...profile, dob: `${year}-01-01` }))).toBe(403);
    const me = await client.get("/me");
    expect(me.onboarded).toBe(false);
    expect(me.profile).toBeNull();
  });

  it("rejects a campus from another city", async () => {
    const client = await new Client(BASE).signIn("wrongcampus@example.test");
    expect(await status(client.put("/me/onboarding", { ...profile, dob: "1999-01-01", campusId: "mit" }))).toBe(400);
  });

  it("does not let someone rewrite their date of birth afterwards", async () => {
    const client = await person("london");
    expect(await status(client.put("/me/onboarding", { ...profile, dob: "2000-01-01" }))).toBe(409);
  });

  it("serves all seeded localities", async () => {
    const client = await person("london");
    const localities = await client.get("/me/localities");
    const cities = localities.filter((l: any) => l.kind === "city");
    expect(cities.length).toBeGreaterThan(1500);
    const ottawa = cities.find((l: any) => l.name === "Ottawa" && l.countryCode === "CA");
    expect(ottawa.region).toBe("Ontario");
    expect(ottawa.aliases).toContain("Gatineau");
    expect(ottawa.latitude).toBeCloseTo(45.4, 0);
    expect(ottawa.longitude).toBeCloseTo(-75.7, 0);
    expect(localities.find((l: any) => l.id === "uottawa").parentId).toBe(ottawa.id);
    expect(cities.map((l: any) => l.population)).toEqual([...cities.map((l: any) => l.population)].sort((a: number, b: number) => b - a));
  });

  it("lets someone change their city later, and scopes people to the new one", async () => {
    const mover = await person("boston");
    const local = await person("toronto");
    const topicId = "urban-history";
    for (const client of [mover, local]) await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
    expect((await mover.get("/people")).map((card: any) => card.id)).not.toContain(local.id);

    const moved = await mover.put("/me/location", { cityId: "toronto", campusId: "u-of-t" });
    expect(moved.cityId).toBe("toronto");
    expect(moved.campusId).toBe("u-of-t");
    expect((await mover.get("/people")).map((card: any) => card.id)).toContain(local.id);

    expect(await status(mover.put("/me/location", { cityId: "toronto", campusId: "mit" }))).toBe(400);
    expect(await status(mover.put("/me/location", { cityId: "harvard", campusId: null }))).toBe(400);
    expect((await mover.get("/me")).cityId).toBe("toronto");

    const groupTopic = "game-theory-in-everyday-life";
    const carried = await person("boston");
    await carried.post(`/deck/topics/${groupTopic}/swipe`, { direction: "right" });
    const locals = await Promise.all(Array.from({ length: 3 }, () => person("toronto")));
    for (const client of locals) await client.post(`/deck/topics/${groupTopic}/swipe`, { direction: "right" });
    await carried.put("/me/location", { cityId: "toronto", campusId: null });
    const inbox = await waitFor(() => carried.get("/conversations"), (rows: any[]) => rows.some((row) => row.kind === "group"), "group after moving city");
    expect(inbox.find((row: any) => row.kind === "group").memberCount).toBe(4);

    const saver = await person("boston");
    const saved = await saver.put("/me/profile", { displayName: "Moved Together", bio: "", role: "other", fields: ["law"], lookingFor: ["friends"], cityId: "toronto", campusId: "u-of-t" });
    expect(saved.profile.displayName).toBe("Moved Together");
    expect(saved.cityId).toBe("toronto");
    expect(saved.campusId).toBe("u-of-t");
    expect(await status(saver.put("/me/profile", { displayName: "Half Saved", bio: "", role: "other", fields: ["law"], lookingFor: ["friends"], cityId: "not-a-city" }))).toBe(400);
    expect((await saver.get("/me")).profile.displayName).toBe("Moved Together");
    const profileOnly = await saver.put("/me/profile", { displayName: "Stayed Put", bio: "", role: "other", fields: ["law"], lookingFor: ["friends"] });
    expect(profileOnly.cityId).toBe("toronto");

    const noConsent = await new Client(BASE).signIn("no-consent@example.test");
    const onboarding = { displayName: "No Consent", bio: "", role: "other", fields: ["law"], lookingFor: ["friends"], dob: "1999-01-01", cityId: "toronto", campusId: null };
    expect(await status(noConsent.put("/me/onboarding", onboarding))).toBe(400);
    expect((await noConsent.put("/me/onboarding", { ...onboarding, acceptedTerms: true })).termsAccepted).toBe(true);
    // Someone who agreed to an older version is asked again, and agreeing records the current one.
    d1(`UPDATE users SET terms_version = '2026-11-13' WHERE id = '${noConsent.id}'`);
    expect((await noConsent.get("/me")).termsAccepted).toBe(false);
    expect((await noConsent.post("/me/accept-terms")).termsAccepted).toBe(true);
    expect(d1Rows<{ terms_version: string }>(`SELECT terms_version FROM users WHERE id = '${noConsent.id}'`)[0]!.terms_version).toBe(LEGAL_VERSION);

    const unfinished = await new Client(BASE).signIn("no-location@example.test");
    expect(await status(unfinished.put("/me/location", { cityId: "toronto", campusId: null }))).toBe(403);
  });
});

describe("topic deck", () => {
  it("serves twenty topics and favours the viewer's fields", async () => {
    const client = await person("london", { fields: ["physics"] });
    const cards = await client.get("/deck/topics");
    expect(cards).toHaveLength(20);
    const physics = cards.filter((card: any) => card.fieldTags.includes("physics")).length;
    expect(physics).toBeGreaterThan(5);
  });

  it("starts newcomers on the shared starter topics, then stops once they've swiped enough", async () => {
    // A city no other test uses. In Toronto, a topic outside physics with a near-full cohort
    // scores the same as a physics one, and the random tie-break made this test flaky.
    const client = await person("kingston-08-ca", { fields: ["physics"] });
    const [first, second] = await client.get("/deck/topics");
    expect([first.id, second.id]).toEqual(["should-a-four-day-work-week-become-standard", "walkable-cities"]);
    for (const card of (await client.get("/deck/topics")).slice(0, NEWCOMER_SWIPES)) await client.post(`/deck/topics/${card.id}/swipe`, { direction: "left" });
    const later = await client.get("/deck/topics");
    // If another test ever gathers people here, say so rather than flake.
    expect(later.filter((card: any) => card.nearbyCount > 0)).toEqual([]);
    expect(later[0].fieldTags).toContain("physics");
  });

  it("keeps local questions in their place", async () => {
    const ottawa = await person("ottawa-08-ca");
    const toronto = await person("toronto");
    const london = await person("london");
    const swipe = (client: any, id: string) => status(client.post(`/deck/topics/${id}/swipe`, { direction: "left" }));
    expect(await swipe(ottawa, "should-ottawa-and-gatineau-run-one-transit-system")).toBe(200);
    expect(await swipe(toronto, "should-ottawa-and-gatineau-run-one-transit-system")).toBe(404);
    expect(await swipe(toronto, "should-organ-donation-be-opt-out-by-default")).toBe(200);
    expect(await swipe(london, "should-organ-donation-be-opt-out-by-default")).toBe(404);
    expect(await swipe(london, "should-a-four-day-work-week-become-standard")).toBe(200);
  });

  it("does not show a swiped topic again", async () => {
    const client = await person("london");
    const [first] = await client.get("/deck/topics");
    await client.post(`/deck/topics/${first.id}/swipe`, { direction: "left" });
    const next = await client.get("/deck/topics");
    expect(next.map((card: any) => card.id)).not.toContain(first.id);
  });

  it("counts nearby people, per city", async () => {
    const here = await person("san-francisco");
    const topicId = "beautiful-proofs";
    await here.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
    const neighbour = await person("san-francisco", { fields: ["mathematics"] });
    const elsewhere = await person("toronto", { fields: ["mathematics"] });
    const find = (cards: any[]) => cards.find((card) => card.id === topicId);
    expect(find(await neighbour.get("/deck/topics"))?.nearbyCount).toBe(1);
    expect(find(await elsewhere.get("/deck/topics"))?.nearbyCount ?? 0).toBe(0);
  });

  it("keeps the first swipe when one is retried", async () => {
    const a = await person("london");
    await a.post("/deck/topics/poetry/swipe", { direction: "left" });
    await a.post("/deck/topics/poetry/swipe", { direction: "right" });
    const b = await person("london");
    await b.post("/deck/topics/poetry/swipe", { direction: "right" });
    expect((await b.get("/people")).map((card: any) => card.id)).not.toContain(a.id);
  });

  it("404s an unknown topic", async () => {
    const client = await person("london");
    expect(await status(client.post("/deck/topics/nope/swipe", { direction: "right" }))).toBe(404);
  });
});

describe("topic links", () => {
  const city = "chicago-il-us";
  const question = "should-citizens-assemblies-make-binding-decisions";
  const interest = "electoral-systems-and-voting-reform";

  it("shows a topic with whether someone joined or passed on it, and the group they're in", async () => {
    const [me, b, c] = await Promise.all(Array.from({ length: 3 }, () => person(city)));
    expect(await me!.get(`/deck/topics/${question}`)).toEqual({
      topic: expect.objectContaining({ id: question, kind: "question", pending: false, nearbyCount: 0, lean: null }),
      mine: null,
      stance: null,
      groupConversationId: null,
    });

    await me!.post(`/deck/topics/${question}/swipe`, { direction: "right", stance: "for" });
    const joined = await me!.get(`/deck/topics/${question}`);
    expect(joined).toMatchObject({ mine: "joined", stance: "for", groupConversationId: null });
    // Like the deck, the count is the other people nearby who are in.
    expect(joined.topic.nearbyCount).toBe(0);
    expect((await b!.get(`/deck/topics/${question}`)).topic.nearbyCount).toBe(1);

    await me!.post(`/deck/topics/${interest}/swipe`, { direction: "left" });
    expect(await me!.get(`/deck/topics/${interest}`)).toMatchObject({ topic: { id: interest, kind: "interest" }, mine: "passed", stance: null, groupConversationId: null });
    await me!.post(`/deck/topics/${interest}/join`, {});
    expect((await me!.get(`/deck/topics/${interest}`)).mine).toBe("joined");

    await b!.post(`/deck/topics/${question}/swipe`, { direction: "right" });
    const { groupConversationId } = await c!.post(`/deck/topics/${question}/swipe`, { direction: "right" });
    expect(groupConversationId).toBeTruthy();
    await waitFor(() => me!.get(`/deck/topics/${question}`), (link) => link.groupConversationId === groupConversationId, "the group on the topic link");
    expect((await b!.get(`/deck/topics/${question}`)).groupConversationId).toBe(groupConversationId);
  });

  it("404s a topic someone can't see, and needs a finished account", async () => {
    const me = await person(city);
    expect(await status(me.get("/deck/topics/nope"))).toBe(404);
    expect(await status(me.get("/deck/topics/should-ottawa-and-gatineau-run-one-transit-system"))).toBe(404);

    const submitter = await person(city, { fields: ["law"] });
    const { id } = await submitter.post("/deck/topics", { kind: "interest", title: "Small claims court in practice", blurb: "", fieldTags: ["law"] });
    expect((await submitter.get(`/deck/topics/${id}`)).topic.pending).toBe(true);
    expect(await status(me.get(`/deck/topics/${id}`))).toBe(404);

    expect(await status(new Client(BASE).get(`/deck/topics/${question}`))).toBe(401);
    const unfinished = await new Client(BASE).signIn("topic-link-unfinished@example.test");
    expect(await status(unfinished.get(`/deck/topics/${question}`))).toBe(403);
  });
});

describe("people and matching", () => {
  it("only shows people in the same city who share a topic", async () => {
    const viewer = await person("new-york");
    const shared = await person("new-york");
    const noTopic = await person("new-york");
    const otherCity = await person("london");
    const topicId = "film-as-an-art-form";
    for (const client of [viewer, shared, otherCity]) await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
    await noTopic.post("/deck/topics/poetry/swipe", { direction: "right" });

    const ids = (await viewer.get("/people")).map((card: any) => card.id);
    expect(ids).toContain(shared.id);
    expect(ids).not.toContain(noTopic.id);
    expect(ids).not.toContain(otherCity.id);
  });

  it("does not leak email or date of birth on a card", async () => {
    const viewer = await person("new-york");
    const other = await person("new-york", { displayName: "Private" });
    for (const client of [viewer, other]) await client.post("/deck/topics/music-theory-and-listening/swipe", { direction: "right" });
    const card = (await viewer.get("/people")).find((entry: any) => entry.id === other.id);
    expect(JSON.stringify(card)).not.toContain("@example.test");
    expect(card).not.toHaveProperty("dob");
    expect(card).not.toHaveProperty("email");
  });

  it("shows age on a card and in /me, never the date of birth", async () => {
    const viewer = await person("new-york");
    const other = await person("new-york", { dob: "2001-03-15" });
    for (const client of [viewer, other]) await client.post("/deck/topics/film-as-an-art-form/swipe", { direction: "right" });
    const card = (await viewer.get("/people")).find((entry: any) => entry.id === other.id);
    expect(card.age).toBe(ageOn("2001-03-15"));
    expect(JSON.stringify(card)).not.toContain("2001-03-15");
    const me = await other.get("/me");
    expect(me.age).toBe(ageOn("2001-03-15"));
    expect(me.profile).toMatchObject({ ageMin: null, ageMax: null });
  });

  it("only suggests people when each is in the other's age range, and refuses swipes outside it", async () => {
    const thisYear = new Date().getUTCFullYear();
    const young = await person("new-york", { dob: `${thisYear - 22}-01-01` });
    const older = await person("new-york", { dob: `${thisYear - 40}-01-01` });
    const topicId = "photography-and-visual-culture";
    for (const client of [young, older]) await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
    const sees = async (viewer: Client, target: Client) => (await viewer.get("/people")).some((card: any) => card.id === target.id);
    expect(await sees(young, older)).toBe(true);

    const profile = { displayName: "Young", bio: "", role: "undergrad", fields: ["law"], lookingFor: ["friends"] };
    const saved = await young.put("/me/profile", { ...profile, ageMin: 20, ageMax: 30 });
    expect(saved.profile).toMatchObject({ ageMin: 20, ageMax: 30 });
    expect(await sees(young, older)).toBe(false);
    expect(await sees(older, young)).toBe(false);
    expect(await status(older.post(`/people/${young.id}/swipe`, { direction: "right" }))).toBe(404);

    // A save from a build without age ranges leaves the range alone.
    await young.put("/me/profile", profile);
    expect((await young.get("/me")).profile).toMatchObject({ ageMin: 20, ageMax: 30 });

    await young.put("/me/profile", { ...profile, ageMin: 20, ageMax: null });
    expect(await sees(older, young)).toBe(true);
  });

  it("shows a match's age on their profile, not their date of birth", async () => {
    const a = await person("new-york");
    const b = await person("new-york", { dob: "1998-07-20" });
    const conversationId = await match(a, b, "music-theory-and-listening");
    const profile = await a.get(`/conversations/${conversationId}/members/${b.id}`);
    expect(profile.age).toBe(ageOn("1998-07-20"));
    expect(JSON.stringify(profile)).not.toContain("1998-07-20");
  });

  it("rejects an age range that is upside down or under 18", async () => {
    const someone = await person("new-york");
    const profile = { displayName: "Range", bio: "", role: "undergrad", fields: ["law"], lookingFor: ["friends"] };
    expect(await status(someone.put("/me/profile", { ...profile, ageMin: 30, ageMax: 25 }))).toBe(400);
    expect(await status(someone.put("/me/profile", { ...profile, ageMin: 17 }))).toBe(400);
  });

  it("shows more-than-friends only when both people set it", async () => {
    const open = await person("new-york", { lookingFor: ["friends", "more_than_friends"] });
    const alsoOpen = await person("new-york", { lookingFor: ["more_than_friends"] });
    const notLooking = await person("new-york", { lookingFor: ["friends"] });
    const topicId = "photography-and-visual-culture";
    for (const client of [open, alsoOpen, notLooking]) await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });

    const seenBy = async (viewer: Client) => (await viewer.get("/people")).find((card: any) => card.id === open.id).lookingFor;
    expect(await seenBy(alsoOpen)).toContain("more_than_friends");
    expect(await seenBy(notLooking)).not.toContain("more_than_friends");
    expect(await seenBy(notLooking)).toContain("friends");
  });

  it("refuses a swipe on someone with no shared topic", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    expect(await status(a.post(`/people/${b.id}/swipe`, { direction: "right" }))).toBe(409);
  });

  it("makes no match on a one-sided or declined swipe", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const topicId = "contemporary-art";
    for (const client of [a, b]) await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
    expect((await a.post(`/people/${b.id}/swipe`, { direction: "right" })).matched).toBe(false);
    expect((await b.post(`/people/${a.id}/swipe`, { direction: "left" })).matched).toBe(false);
    expect(await a.get("/conversations")).toEqual([]);
  });

  it("opens a chat with a topic opener and pushes both people on a mutual swipe", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "literary-theory");

    const messages = await a.get(`/conversations/${conversationId}/messages`);
    expect(messages[0].kind).toBe("system");
    expect(messages[0].body).toMatch(/^You both want to dig into Literary theory\. /);

    const detail = await b.get(`/conversations/${conversationId}`);
    expect(detail.suggestedOpeners.length).toBeGreaterThan(0);
    expect(detail.expiresAt).toBeGreaterThan(Date.now() - 10_000);

    const pushes = await waitFor(
      async () => pushLog().filter((push) => push.data.id === conversationId),
      (rows) => rows.length > 0,
      "match push",
    );
    expect(pushes[0]?.userIds.sort()).toEqual([a.id, b.id].sort());
  });

  it("creates one match when both people swipe at the same moment", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const topicId = "rhetoric-and-persuasion";
    for (const client of [a, b]) await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
    const [left, right] = await Promise.all([a.post(`/people/${b.id}/swipe`, { direction: "right" }), b.post(`/people/${a.id}/swipe`, { direction: "right" })]);
    const conversationId = left.conversationId ?? right.conversationId;
    expect(conversationId).toBeTruthy();
    const systemMessages = (await a.get(`/conversations/${conversationId}/messages`)).filter((m: any) => m.kind === "system");
    expect(systemMessages).toHaveLength(1);
    expect((await a.get("/conversations")).filter((c: any) => c.kind === "direct")).toHaveLength(1);
  });
});

describe("chat", () => {
  it("delivers over WebSocket in both directions, without pushing someone who is connected", async () => {
    const a = await person("new-york", { displayName: "Sender" });
    const b = await person("new-york");
    const conversationId = await match(a, b, "sociolinguistics");
    const [socketA, socketB] = await Promise.all([openSocket(a, conversationId), openSocket(b, conversationId)]);

    const received = (events: any[], from: Client, reader: Client, text: string) =>
      events.some((e) => e.message?.envelope && openMessage({ envelope: e.message.envelope, conversationId, senderId: from.id, me: reader.device })?.text === text);
    socketA.socket.send(JSON.stringify({ type: "send", envelope: await a.seal(conversationId, "hello from a"), clientId: "c1" }));
    await waitFor(async () => socketB.events, (events) => received(events, a, b, "hello from a"), "b receiving");
    socketB.socket.send(JSON.stringify({ type: "send", envelope: await b.seal(conversationId, "hello from b") }));
    await waitFor(async () => socketA.events, (events) => received(events, b, a, "hello from b"), "a receiving");

    await sleep(300);
    expect(pushLog().filter((push) => push.title === "Sender" && push.data.id === conversationId)).toHaveLength(0);
    socketA.socket.close();
    socketB.socket.close();
  });

  it("answers a heartbeat ping without treating it as a message", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "sociolinguistics");
    const { socket, events } = await openSocket(a, conversationId);
    socket.send("ping");
    await waitFor(async () => events, (seen) => seen.includes("pong"), "pong");
    expect(events.filter((event) => event !== "pong")).toEqual([]);
    socket.close();
  });

  it("never gives the server or push services the text of a message", async () => {
    const a = await person("new-york", { displayName: "Secret Keeper" });
    const b = await person("new-york");
    const conversationId = await match(a, b, "sociolinguistics");
    await a.say(conversationId, "my private words");

    const raw = await b.get(`/conversations/${conversationId}/messages`);
    const text = raw.find((message: any) => message.kind === "text");
    expect(text.body).toBe("");
    expect(JSON.stringify(raw)).not.toContain("my private words");
    expect(JSON.stringify(await b.get("/conversations"))).not.toContain("my private words");
    const pushed = await waitFor(async () => pushLog().filter((push) => push.title === "Secret Keeper"), (rows) => rows.length > 0, "the push");
    expect(pushed[0]!.body).toBe("New message");
    expect((await b.read(conversationId)).some((message) => message.body === "my private words")).toBe(true);
  });

  it("refuses plain text, and a message some devices couldn't read", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "sociolinguistics");
    expect(await status(a.post(`/conversations/${conversationId}/messages`, { body: "plain text" }))).toBe(400);

    const sealedEarlier = await a.seal(conversationId, "for the old list");
    const secondPhone = generateDeviceKey(randomBytes);
    await b.post("/me/device-key", { publicKey: secondPhone.publicKey });
    expect(await status(a.post(`/conversations/${conversationId}/messages`, { envelope: sealedEarlier }))).toBe(409);

    await a.say(conversationId, "for both phones");
    const opened = (await b.get(`/conversations/${conversationId}/messages`)).filter((message: any) => message.envelope).map((message: any) => openMessage({ envelope: message.envelope, conversationId, senderId: a.id, me: secondPhone })?.text);
    expect(opened).toEqual(["for both phones"]);

    const stranger = await person("new-york");
    expect(await status(stranger.post("/me/device-key", { publicKey: secondPhone.publicKey }))).toBe(409);
    const fromUnknownDevice = sealMessage({ text: "spoofed", conversationId, senderId: a.id, sender: generateDeviceKey(randomBytes), readers: [a.device.publicKey, b.device.publicKey, secondPhone.publicKey], random: randomBytes });
    expect(await status(a.post(`/conversations/${conversationId}/messages`, { envelope: fromUnknownDevice }))).toBe(409);
  });

  it("can't show a new phone older messages, and lets it read new ones", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "sociolinguistics");
    await a.say(conversationId, "before the new phone");
    const newPhone = await new Client(BASE).signIn(b.email);
    await a.say(conversationId, "after the new phone");
    const seen = await newPhone.read(conversationId);
    expect(seen.find((message) => message.envelope && message.unreadable)).toBeTruthy();
    expect(seen.some((message) => message.body === "before the new phone")).toBe(false);
    expect(seen.some((message) => message.body === "after the new phone")).toBe(true);
  });

  it("retires the oldest key after five phones, so its owner stops receiving there", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "sociolinguistics");
    const phones = Array.from({ length: 6 }, () => generateDeviceKey(randomBytes));
    for (const phone of phones) {
      await b.post("/me/device-key", { publicKey: phone.publicKey });
      await sleep(5);
    }
    const member = (await a.get(`/conversations/${conversationId}`)).members.find((row: any) => row.id === b.id);
    expect(member.deviceKeys).toHaveLength(5);
    expect(member.retiredDeviceKeys).toHaveLength(2);
    expect(member.deviceKeys).toContain(phones[5]!.publicKey);
  });

  it("does not store a retried message twice", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "language-learning");
    await a.say(conversationId, "once", "retry-1");
    await a.say(conversationId, "once", "retry-1");
    const texts = (await b.get(`/conversations/${conversationId}/messages`)).filter((m: any) => m.kind === "text");
    expect(texts).toHaveLength(1);
  });

  it("pushes someone offline and tracks their unread count", async () => {
    const a = await person("new-york", { displayName: "Offline Sender" });
    const b = await person("new-york");
    const conversationId = await match(a, b, "endangered-languages");
    await a.say(conversationId, "are you there");

    const pushes = await waitFor(
      async () => pushLog().filter((push) => push.title === "Offline Sender"),
      (rows) => rows.length > 0,
      "offline push",
    );
    expect(pushes[0]?.userIds).toEqual([b.id]);

    const item = (await b.get("/conversations")).find((c: any) => c.id === conversationId);
    // The new match counts too.
    expect(item.unreadCount).toBe(2);
    expect(item.lastMessagePreview).toBeNull();
    expect(openMessage({ envelope: item.lastMessageEnvelope, conversationId, senderId: a.id, me: b.device })?.text).toBe("are you there");
    expect(item.expiresAt).toBeNull();

    await b.post(`/conversations/${conversationId}/read`);
    expect((await b.get("/conversations")).find((c: any) => c.id === conversationId).unreadCount).toBe(0);
  });

  it("keeps strangers out over HTTP and WebSocket", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const stranger = await person("new-york");
    const conversationId = await match(a, b, "language-and-ai");
    expect(await status(stranger.get(`/conversations/${conversationId}`))).toBe(404);
    expect(await status(stranger.get(`/conversations/${conversationId}/messages`))).toBe(404);
    expect(await status(stranger.post(`/conversations/${conversationId}/messages`, sealedAlone(stranger, conversationId)))).toBe(403);
    await expect(openSocket(stranger, conversationId)).rejects.toThrow();
  });

  it("pages back through history", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "translation-and-world-literature");
    for (let i = 0; i < 3; i += 1) await a.say(conversationId, `m${i}`);
    const all = await a.get(`/conversations/${conversationId}/messages`);
    const older = await a.get(`/conversations/${conversationId}/messages?before=${all[all.length - 1].seq}`);
    expect(older.length).toBe(all.length - 1);
  });

  it("pages forward from the newest message a phone has", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "translation-and-world-literature");
    await a.say(conversationId, "before the gap");
    const seen = await b.get(`/conversations/${conversationId}/messages`);
    const newest = seen[seen.length - 1].seq;
    expect(await b.get(`/conversations/${conversationId}/messages?after=${newest}`)).toEqual([]);

    for (let i = 0; i < 3; i += 1) await a.say(conversationId, `gap ${i}`);
    const missed = await b.get(`/conversations/${conversationId}/messages?after=${newest}`);
    expect(missed.length).toBe(3);
    expect(missed.map((message: any) => message.seq)).toEqual([...missed.map((message: any) => message.seq)].sort((x, y) => x - y));
    expect(missed.every((message: any) => message.seq > newest)).toBe(true);
    expect((await b.get(`/conversations/${conversationId}/messages?after=0`)).length).toBe(seen.length + 3);
  });
});

describe("automatic groups", () => {
  it("forms exactly one group of three from three simultaneous swipes", async () => {
    const people = await Promise.all(Array.from({ length: 3 }, () => person("toronto")));
    const topicId = "contemporary-fiction";
    const results = await Promise.all(people.map((client) => client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" })));
    const ids = new Set(results.map((result) => result.groupConversationId).filter(Boolean));
    expect(ids.size).toBe(1);

    const groupId = [...ids][0];
    const detail = await people[0]!.get(`/conversations/${groupId}`);
    expect(detail.kind).toBe("group");
    expect(detail.members).toHaveLength(3);
    expect(detail.title).toBe("Contemporary fiction");

    const messages = await people[1]!.get(`/conversations/${groupId}/messages`);
    expect(messages[0].body).toContain("A group on Contemporary fiction just opened in Toronto");

    const pushes = await waitFor(async () => pushLog().filter((push) => push.data.id === groupId), (rows) => rows.length > 0, "group push");
    expect(pushes[0]?.userIds.sort()).toEqual(people.map((client) => client.id).sort());
  });

  it("puts simultaneous swipers in one group, with nobody lost or split off", async () => {
    const topicIds = ["clinical-psychology-and-therapy-research", "history-of-science", "medieval-history", "ethics-and-moral-philosophy", "cognitive-psychology", "public-health"];
    for (const topicId of topicIds) {
      const people = await Promise.all(Array.from({ length: 8 }, () => person("boston")));
      const results = await Promise.all(people.map((client) => client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" })));
      const groupIds = new Set(results.map((result) => result.groupConversationId).filter(Boolean));
      expect(groupIds.size, topicId).toBe(1);
      const detail = await people[0]!.get(`/conversations/${[...groupIds][0]}`);
      expect(detail.members.map((member: any) => member.id).sort(), topicId).toEqual(people.map((client) => client.id).sort());
    }
  });

  it("waits at two, adds latecomers to eight, then starts a new list", async () => {
    const topicId = "the-nineteenth-century-novel";
    const people = [];
    for (let i = 0; i < 12; i += 1) people.push(await person("toronto"));

    const results = [];
    for (const client of people) results.push(await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" }));

    expect(results.slice(0, 2).every((result) => result.groupConversationId === null)).toBe(true);
    const firstGroup = results[2].groupConversationId;
    expect(firstGroup).toBeTruthy();
    for (const result of results.slice(3, 8)) expect(result.groupConversationId).toBe(firstGroup);

    expect((await people[0]!.get(`/conversations/${firstGroup}`)).members).toHaveLength(8);
    expect(results.slice(8, 10).every((result) => result.groupConversationId === null)).toBe(true);

    const secondGroup = results[10].groupConversationId;
    expect(secondGroup).toBeTruthy();
    expect(secondGroup).not.toBe(firstGroup);
    expect(results[11].groupConversationId).toBe(secondGroup);
    expect((await people[8]!.get(`/conversations/${secondGroup}`)).members).toHaveLength(4);
  });

  it("forms a group when more than 50 people are waiting", async () => {
    const topicId = "existentialism";
    const waiting = blockedCrowd("queue_u", 55);
    const joined = await Promise.all(waiting.map((p) => fetch(`${BASE}/deck/topics/${topicId}/swipe`, { method: "POST", headers: { authorization: `Bearer ${p.token}`, "content-type": "application/json" }, body: JSON.stringify({ direction: "right" }) })));
    expect(joined.every((response) => response.status === 200)).toBe(true);

    // Two newcomers nobody has blocked can join any one person from the crowd.
    const [first, second] = await Promise.all([person("denver-co-us"), person("denver-co-us")]);
    expect((await first.post(`/deck/topics/${topicId}/swipe`, { direction: "right" })).groupConversationId).toBeNull();
    const { groupConversationId } = await second.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
    expect(groupConversationId).toBeTruthy();
    const { members } = await second.get(`/conversations/${groupConversationId}`);
    expect(members).toHaveLength(3);
  }, 120_000);

  it("forms a group behind more than a page of banned people at the front of the waiting list", async () => {
    const topicId = "bilingualism-and-the-brain";
    const crowd = blockedCrowd("crowd_u", 92);
    for (const p of crowd) {
      const response = await fetch(`${BASE}/deck/topics/${topicId}/swipe`, { method: "POST", headers: { authorization: `Bearer ${p.token}`, "content-type": "application/json" }, body: JSON.stringify({ direction: "right" }) });
      expect(response.status).toBe(200);
    }
    d1("UPDATE users SET status = 'banned' WHERE id LIKE 'crowd_u%'; DELETE FROM blocks WHERE blocker_id LIKE 'crowd_u%'");

    const locals = await Promise.all(Array.from({ length: 3 }, () => person("denver-co-us")));
    let groupId: string | null = null;
    for (const client of locals) groupId = (await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" })).groupConversationId ?? groupId;
    expect(groupId).not.toBeNull();
    expect((await locals[0]!.get(`/conversations/${groupId}`)).members).toHaveLength(3);
  }, 240_000);

  it("keeps cities apart", async () => {
    const topicId = "science-fiction-as-philosophy";
    const toronto = await Promise.all(Array.from({ length: 2 }, () => person("toronto")));
    const london = await Promise.all(Array.from({ length: 2 }, () => person("london")));
    const results = [];
    for (const client of [...toronto, ...london]) results.push(await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" }));
    expect(results.every((result) => result.groupConversationId === null)).toBe(true);
  });

  it("never groups people with a block between them", async () => {
    const topicId = "existentialism";
    const [a, b, c, d, e] = await Promise.all(Array.from({ length: 5 }, () => person("toronto")));
    await a!.post(`/safety/blocks/${b!.id}`);
    const swipe = (client: Client) => client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
    await swipe(a!);
    await swipe(b!);
    // A and B can't be together, so three swipes aren't enough yet.
    expect((await swipe(c!)).groupConversationId).toBeNull();
    const formed = (await swipe(d!)).groupConversationId;
    expect(formed).toBeTruthy();
    const ids = (await d!.get(`/conversations/${formed}`)).members.map((member: any) => member.id);
    expect(ids).toHaveLength(3);
    expect(ids.includes(a!.id) && ids.includes(b!.id)).toBe(false);
    // Someone with no blocks joins the open group.
    expect((await swipe(e!)).groupConversationId).toBe(formed);
  });

  it("keeps a group within the size everyone in it chose", async () => {
    const topicId = "philosophy-of-mind";
    const profile = { displayName: "Small", bio: "", role: "other", fields: ["philosophy"], lookingFor: ["friends"], groupSize: "small" };
    const small = await Promise.all(Array.from({ length: 3 }, () => person("toronto")));
    for (const client of small) expect((await client.put("/me/profile", profile)).profile.groupSize).toBe("small");
    const results = [];
    for (const client of small) results.push(await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" }));
    const group = results[2].groupConversationId;
    expect(group).toBeTruthy();
    const fourth = await person("toronto");
    expect((await fourth.post(`/deck/topics/${topicId}/swipe`, { direction: "right" })).groupConversationId).toBe(group);
    const fifth = await person("toronto");
    expect((await fifth.post(`/deck/topics/${topicId}/swipe`, { direction: "right" })).groupConversationId).toBeNull();
    expect((await small[0]!.get(`/conversations/${group}`)).members).toHaveLength(4);
  });

  it("does not add someone to an open group with a person they blocked", async () => {
    const topicId = "ancient-philosophy";
    const members = await Promise.all(Array.from({ length: 4 }, () => person("toronto")));
    for (const client of members) await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
    const latecomer = await person("toronto");
    await latecomer.post(`/safety/blocks/${members[0]!.id}`);
    expect((await latecomer.post(`/deck/topics/${topicId}/swipe`, { direction: "right" })).groupConversationId).toBeNull();
  });

  it("hides a question group's stances when someone is alone on a side", async () => {
    const topicId = "should-voting-be-mandatory";
    const stances = ["for", "for", "against", "unsure"];
    const people = await Promise.all(stances.map(() => person("london")));
    let groupId: string | null = null;
    for (const [index, client] of people.entries()) {
      const result = await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right", stance: stances[index] });
      groupId ??= result.groupConversationId;
    }
    const detail = await people[0]!.get(`/conversations/${groupId}`);
    expect(detail.stanceSpread).toBeNull();
    expect(JSON.stringify(detail.members)).not.toContain("against");
  });

  it("shows a question group the stances it formed with, which joins, leaves and changed answers don't move", async () => {
    const topicId = "should-public-transit-be-free";
    const medium = { displayName: "Medium", bio: "", role: "other", fields: ["philosophy"], lookingFor: ["friends"], groupSize: "medium" };
    const stances = ["for", "for", "against", "unsure", null];
    const founders = await Promise.all(stances.map(() => person("london")));
    for (const client of founders) await client.put("/me/profile", medium);
    for (const [index, client] of founders.slice(0, 4).entries()) {
      expect((await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right", stance: stances[index] })).groupConversationId).toBeNull();
    }
    // Changing an answer while waiting changes the cohort's copy too.
    await founders[3]!.post(`/deck/topics/${topicId}/stance`, { stance: "against" });
    const groupId = (await founders[4]!.post(`/deck/topics/${topicId}/swipe`, { direction: "right", stance: null })).groupConversationId;
    expect(groupId).toBeTruthy();
    const spread = { for: 2, against: 2, unsure: 0 };
    expect((await founders[0]!.get(`/conversations/${groupId}`)).stanceSpread).toEqual(spread);

    const latecomer = await person("london");
    expect((await latecomer.post(`/deck/topics/${topicId}/swipe`, { direction: "right", stance: "for" })).groupConversationId).toBe(groupId);
    await founders[1]!.post(`/deck/topics/${topicId}/stance`, { stance: "against" });
    await founders[2]!.post(`/conversations/${groupId}/leave`);
    const detail = await latecomer.get(`/conversations/${groupId}`);
    expect(detail.members).toHaveLength(5);
    expect(detail.stanceSpread).toEqual(spread);
  });

  it("lets someone leave a group", async () => {
    const people = await Promise.all(Array.from({ length: 4 }, () => person("london")));
    let groupId: string | null = null;
    for (const client of people) groupId = (await client.post("/deck/topics/oral-history-and-memory/swipe", { direction: "right" })).groupConversationId ?? groupId;
    await people[0]!.post(`/conversations/${groupId}/leave`);
    expect(await status(people[0]!.get(`/conversations/${groupId}`))).toBe(404);
    const detail = await people[1]!.get(`/conversations/${groupId}`);
    expect(detail.members).toHaveLength(3);
    expect(await status(people[0]!.post(`/conversations/${groupId!}/messages`, sealedAlone(people[0]!, groupId!)))).toBe(403);
  });

  it("puts someone who left a group back on the waiting list, and never back in that group", async () => {
    const topicId = "sociology-of-class";
    const swipe = (client: Client) => client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
    const [leaver, stays, other] = await Promise.all(Array.from({ length: 3 }, () => person("london")));
    await swipe(leaver!);
    await swipe(stays!);
    const groupId = (await swipe(other!)).groupConversationId;
    expect(groupId).toBeTruthy();

    await leaver!.post(`/conversations/${groupId}/leave`);
    const mine = await leaver!.get("/deck/mine");
    expect(mine.joined.find((topic: any) => topic.id === topicId)).toMatchObject({ groupConversationId: null });
    // The group has room, but not for someone who left it.
    expect((await leaver!.post(`/deck/topics/${topicId}/join`, {})).groupConversationId).toBeNull();
    expect(await status(leaver!.get(`/conversations/${groupId}`))).toBe(404);

    // Two newcomers who can't join that group form a new one with the person who left.
    const [first, second] = await Promise.all(Array.from({ length: 2 }, () => person("london")));
    for (const newcomer of [first!, second!]) await newcomer.post(`/safety/blocks/${stays!.id}`);
    expect((await swipe(first!)).groupConversationId).toBeNull();
    const newGroup = (await swipe(second!)).groupConversationId;
    expect(newGroup).toBeTruthy();
    expect(newGroup).not.toBe(groupId);
    const members = (await leaver!.get(`/conversations/${newGroup}`)).members.map((member: any) => member.id).sort();
    expect(members).toEqual([leaver!.id, first!.id, second!.id].sort());
  });

  it("frees someone who left a group before leaving was recorded", async () => {
    const topicId = "oral-history-and-memory";
    const people = await Promise.all(Array.from({ length: 3 }, () => person("london")));
    let groupId: string | null = null;
    for (const client of people) groupId = (await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" })).groupConversationId ?? groupId;
    // What leaving used to do: only the membership went.
    d1(`DELETE FROM conversation_members WHERE conversation_id = '${groupId}' AND user_id = '${people[0]!.id}'`);
    expect((await people[0]!.post(`/deck/topics/${topicId}/join`, {})).groupConversationId).toBeNull();
    expect(await status(people[0]!.get(`/conversations/${groupId}`))).toBe(404);
  });
});

describe("your topics", () => {
  const question = "should-cars-be-banned-from-city-centers";
  const interest = "labor-markets-and-the-future-of-work";

  it("lists joined and passed topics, changes and clears an answer, and lets someone leave or join", async () => {
    const me = await person("boston");
    await me.post(`/deck/topics/${question}/swipe`, { direction: "right", stance: "for" });
    await me.post(`/deck/topics/${interest}/swipe`, { direction: "left" });

    let mine = await me.get("/deck/mine");
    expect(mine.joined).toEqual([expect.objectContaining({ id: question, kind: "question", stance: "for", groupConversationId: null, pending: false })]);
    expect(mine.passed).toEqual([expect.objectContaining({ id: interest, kind: "interest", stance: null })]);

    expect((await me.post(`/deck/topics/${question}/stance`, { stance: "against" })).stance).toBe("against");
    expect((await me.get("/deck/mine")).joined[0].stance).toBe("against");
    await me.post(`/deck/topics/${question}/stance`, { stance: null });
    expect((await me.get("/deck/mine")).joined[0].stance).toBeNull();
    expect(await status(me.post(`/deck/topics/${interest}/stance`, { stance: "for" }))).toBe(404);

    await me.post(`/deck/topics/${question}/leave`);
    await me.post(`/deck/topics/${interest}/join`, {});
    mine = await me.get("/deck/mine");
    expect(mine.joined.map((topic: any) => topic.id)).toEqual([interest]);
    expect(mine.passed.map((topic: any) => topic.id)).toEqual([question]);
    // A topic left stays out of the deck, like a pass.
    expect((await me.get("/deck/topics")).map((topic: any) => topic.id)).not.toContain(question);
    expect(await status(me.post(`/deck/topics/${question}/leave`))).toBe(404);
  });

  it("takes someone who leaves a topic off its waiting list, and puts them back when they join again", async () => {
    const topicId = "monetary-policy-and-central-banks";
    const [leaver, b, c] = await Promise.all(Array.from({ length: 3 }, () => person("boston")));
    await leaver!.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
    await leaver!.post(`/deck/topics/${topicId}/leave`);
    expect((await b!.post(`/deck/topics/${topicId}/swipe`, { direction: "right" })).groupConversationId).toBeNull();
    expect((await c!.post(`/deck/topics/${topicId}/swipe`, { direction: "right" })).groupConversationId).toBeNull();

    const groupId = (await leaver!.post(`/deck/topics/${topicId}/join`, {})).groupConversationId;
    expect(groupId).toBeTruthy();
    expect((await leaver!.get("/deck/mine")).joined.find((topic: any) => topic.id === topicId).groupConversationId).toBe(groupId);
    // Someone in a group leaves it from the chat, not from their topics.
    expect(await status(leaver!.post(`/deck/topics/${topicId}/leave`))).toBe(409);
  });
});

describe("moving city", () => {
  it("takes someone off the old city's waiting lists, and puts them on the new city's", async () => {
    const topicId = "international-relations-theory";
    const mover = await person("boston");
    await mover.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
    expect(cohortRowsFor(mover.id)).toBe(1);
    await mover.put("/me/location", { cityId: "toronto", campusId: null });
    // The move rejoins in the background.
    await sleep(1500);

    const locals = await Promise.all(Array.from({ length: 2 }, () => person("toronto")));
    let groupId: string | null = null;
    for (const client of locals) groupId = (await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" })).groupConversationId ?? groupId;
    expect((await mover.get(`/conversations/${groupId}`)).members).toHaveLength(3);
    // Toronto's row and its group roster. Nothing left in Boston.
    expect(cohortRowsFor(mover.id)).toBe(2);
  });

  it("moves more topics than the request does, and the sweep moves the rest", async () => {
    // In ID order, which is the order a move takes. The last two are past what the request itself moves.
    const topicIds = ["aging-and-longevity-science", "ai-safety-and-governance", "algorithms-and-complexity", "alternative-schools", "ancient-philosophy", "animal-cognition", "architecture-and-the-built-environment", "astronomy-for-amateurs", "astrophysics-and-cosmology", "batteries-and-the-materials-they-need"];
    const mover = await person("chicago-il-us");
    for (const topicId of topicIds) await mover.post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
    expect(cohortRowsFor(mover.id)).toBe(topicIds.length);
    await mover.put("/me/location", { cityId: "seattle-wa-us", campusId: null });
    await sleep(1500);
    await sweep();

    const locals = await Promise.all(Array.from({ length: 2 }, () => person("seattle-wa-us")));
    let groupId: string | null = null;
    for (const client of locals) groupId = (await client.post(`/deck/topics/${topicIds.at(-1)}/swipe`, { direction: "right" })).groupConversationId ?? groupId;
    expect((await mover.get(`/conversations/${groupId}`)).members).toHaveLength(3);
    // Seattle's rows and one group roster. Nothing left in Chicago.
    expect(cohortRowsFor(mover.id)).toBe(topicIds.length + 1);
  });
});

describe("deleted accounts in cohorts", () => {
  it("removes a deleted person, and their answer, from the cohorts they waited in and the groups they were in", async () => {
    const leaving = await person("boston");
    await leaving.post("/deck/topics/should-cities-charge-for-congestion/swipe", { direction: "right", stance: "against" });
    const others = await Promise.all(Array.from({ length: 2 }, () => person("boston")));
    let groupId: string | null = null;
    for (const client of [leaving, ...others]) groupId = (await client.post("/deck/topics/comparative-politics/swipe", { direction: "right" })).groupConversationId ?? groupId;
    expect(groupId).toBeTruthy();
    // Waiting in one cohort, and in a group and its roster in another.
    expect(cohortRowsFor(leaving.id)).toBeGreaterThanOrEqual(3);

    await leaving.delete("/me");
    await waitFor(async () => cohortRowsFor(leaving.id), (rows) => rows === 0, "cohort removal");
  });

  it("removes someone deleted before cohorts were told, the next time anyone joins that cohort", async () => {
    const topicId = "should-college-be-tuition-free";
    const earlier = await person("boston");
    await earlier.post(`/deck/topics/${topicId}/swipe`, { direction: "right", stance: "for" });
    // What deleting an account used to leave behind: the account emptied, but still in the cohort.
    d1(`UPDATE users SET status = 'deleted', city_id = NULL WHERE id = '${earlier.id}'; DELETE FROM topic_swipes WHERE user_id = '${earlier.id}'`);
    expect(cohortRowsFor(earlier.id)).toBe(1);

    await (await person("boston")).post(`/deck/topics/${topicId}/swipe`, { direction: "right" });
    await waitFor(async () => cohortRowsFor(earlier.id), (rows) => rows === 0, "cohort cleanup");
  });
});

describe("meetups", () => {
  const proposal = (overrides = {}) => ({ startsAt: Date.now() + 60 * 60 * 1000, endsAt: Date.now() + 2 * 60 * 60 * 1000, venueKind: "cafe", venueNote: "Blue Door, Main St", ...overrides });

  it("confirms a direct-chat meetup when both say yes", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "walkable-cities");
    const meetup = await a.post(`/meetups?conversationId=${conversationId}`, proposal());
    expect(meetup.state).toBe("proposed");
    expect(meetup.myResponse).toBe("yes");

    const messages = await b.get(`/conversations/${conversationId}/messages`);
    expect(messages[messages.length - 1].kind).toBe("meetup");
    expect(messages[messages.length - 1].meetupId).toBe(meetup.id);
    expect(messages[messages.length - 1].body).toBe(`Person ${counter - 1} proposed a meetup at Blue Door, Main St.`);

    const beforeYes = Date.now();
    expect((await b.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");
    const item = (await a.get("/conversations")).find((c: any) => c.id === conversationId);
    expect(item.nextMeetupAt).toBe(meetup.startsAt);
    // The dashboard counts it on the day it was agreed, not the day it happens.
    const confirmed_at = d1Rows<{ confirmed_at: number }>(`SELECT confirmed_at FROM meetups WHERE id = '${meetup.id}'`)[0]!.confirmed_at;
    expect(confirmed_at).toBeGreaterThanOrEqual(beforeYes - 1000);
    expect(confirmed_at).toBeLessThanOrEqual(Date.now());
  });

  it("needs three yeses in a group", async () => {
    const people = await Promise.all(Array.from({ length: 5 }, () => person("london")));
    let groupId: string | null = null;
    for (const client of people) groupId = (await client.post("/deck/topics/third-places-and-community-spaces/swipe", { direction: "right" })).groupConversationId ?? groupId;
    const meetup = await people[0]!.post(`/meetups?conversationId=${groupId}`, proposal());
    expect(meetup.requiredYes).toBe(3);
    expect((await people[1]!.post(`/meetups/${meetup.id}/respond`, { response: "no" })).state).toBe("proposed");
    expect((await people[2]!.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("proposed");
    expect((await people[3]!.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");
  });

  async function groupOf(size: number, topicId: string): Promise<{ people: Client[]; groupId: string }> {
    const people = await Promise.all(Array.from({ length: size }, () => person("london")));
    let groupId: string | null = null;
    for (const client of people) groupId = (await client.post(`/deck/topics/${topicId}/swipe`, { direction: "right" })).groupConversationId ?? groupId;
    expect((await people[0]!.get(`/conversations/${groupId}`)).members).toHaveLength(size);
    return { people, groupId: groupId! };
  }

  async function groupOfFour(topicId: string): Promise<{ people: [Client, Client, Client, Client]; groupId: string }> {
    const { people, groupId } = await groupOf(4, topicId);
    const [p0, p1, p2, p3] = people;
    return { people: [p0!, p1!, p2!, p3!], groupId };
  }

  // The e2e server waits four seconds between announcements about one meetup instead of ten minutes.
  const afterCooldown = () => sleep(4100);

  const meetupMessages = async (client: Client, conversationId: string, meetupId: string) =>
    (await client.get(`/conversations/${conversationId}/messages`)).filter((message: any) => message.kind === "meetup" && message.meetupId === meetupId);

  const pushesFor = (meetupId: string, title: string) => pushLog().filter((push) => push.data.id === meetupId && push.title === title);

  it("un-confirms a group meetup when yeses drop below three, tells the others, and confirms again", async () => {
    const { people, groupId } = await groupOfFour("existentialism");
    const [p0, p1, p2, p3] = people;
    const meetup = await p0.post(`/meetups?conversationId=${groupId}`, proposal());
    await p1.post(`/meetups/${meetup.id}/respond`, { response: "yes" });
    expect((await p2.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");
    await p3.post(`/meetups/${meetup.id}/respond`, { response: "yes" });
    await afterCooldown();

    // One of four backs out: still on, and everyone else hears about it.
    const stillOn = await p3.post(`/meetups/${meetup.id}/respond`, { response: "no" });
    expect(stillOn).toMatchObject({ state: "confirmed", yesCount: 3, requiredYes: 3, myResponse: "no" });
    let messages = await meetupMessages(p0, groupId, meetup.id);
    expect(messages.at(-1).body).toBe(`Person ${counter} can't make it anymore. The meetup at Blue Door, Main St is still on.`);
    expect(messages.at(-1).bodyFr).toBe(`Person ${counter} ne peut plus venir. La rencontre est toujours confirmée: Blue Door, Main St.`);
    const change = await waitFor(async () => pushesFor(meetup.id, "A change to your meetup"), (rows) => rows.length > 0, "still-on push");
    expect(change[0]!.userIds.sort()).toEqual([p0.id, p1.id, p2.id].sort());

    // The person who declined isn't shown a meetup in the inbox. Someone still going is.
    const inboxOf = async (client: Client) => (await client.get("/conversations")).find((item: any) => item.id === groupId);
    expect((await inboxOf(p3)).nextMeetupAt).toBeNull();
    expect((await inboxOf(p0)).nextMeetupAt).toBe(meetup.startsAt);

    // A second backs out: below three, so it goes back to proposed.
    const off = await p1.post(`/meetups/${meetup.id}/respond`, { response: "no" });
    expect(off).toMatchObject({ state: "proposed", yesCount: 2, requiredYes: 3 });
    messages = await meetupMessages(p0, groupId, meetup.id);
    expect(messages.at(-1).body).toBe(`Person ${counter - 2} can't make it anymore. The meetup at Blue Door, Main St isn't confirmed anymore: 1 more yes is needed.`);
    expect(messages.at(-1).bodyFr).toBe(`Person ${counter - 2} ne peut plus venir. La rencontre n'est plus confirmée (Blue Door, Main St): il manque 1 oui.`);
    const offPush = await waitFor(async () => pushesFor(meetup.id, "Your meetup isn't confirmed anymore"), (rows) => rows.length > 0, "un-confirmed push");
    expect(offPush[0]!.userIds.sort()).toEqual([p0.id, p2.id].sort());
    expect((await p2.get(`/meetups/${meetup.id}`)).state).toBe("proposed");
    expect((await inboxOf(p0)).nextMeetupAt).toBeNull();

    // A third backs out while it's already off: nothing new to announce.
    const before = messages.length;
    expect((await p2.post(`/meetups/${meetup.id}/respond`, { response: "maybe" })).state).toBe("proposed");
    expect(await meetupMessages(p0, groupId, meetup.id)).toHaveLength(before);

    // Yeses come back and it confirms again.
    await afterCooldown();
    await p1.post(`/meetups/${meetup.id}/respond`, { response: "yes" });
    expect((await p2.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");
    messages = await meetupMessages(p0, groupId, meetup.id);
    expect(messages.at(-1).body).toBe("It's on! Meetup confirmed at Blue Door, Main St.");
    expect(messages.filter((message: any) => message.body.startsWith("It's on!"))).toHaveLength(2);
    expect((await inboxOf(p0)).nextMeetupAt).toBe(meetup.startsAt);
  });

  it("un-confirms a one-on-one meetup when the other person declines, and tells the proposer", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "ancient-philosophy");
    const meetup = await a.post(`/meetups?conversationId=${conversationId}`, proposal());
    expect((await b.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");
    await afterCooldown();
    expect((await b.post(`/meetups/${meetup.id}/respond`, { response: "no" })).state).toBe("proposed");

    const seen = await a.get(`/meetups/${meetup.id}`);
    expect(seen).toMatchObject({ state: "proposed", yesCount: 1, requiredYes: 2, myResponse: "yes" });
    const messages = await meetupMessages(a, conversationId, meetup.id);
    expect(messages.at(-1).body).toBe(`Person ${counter} can't make it anymore. The meetup at Blue Door, Main St isn't confirmed anymore: 1 more yes is needed.`);
    const pushes = await waitFor(async () => pushesFor(meetup.id, "Your meetup isn't confirmed anymore"), (rows) => rows.length > 0, "push to proposer");
    expect(pushes[0]!.userIds).toEqual([a.id]);
    expect((await a.get("/conversations")).find((item: any) => item.id === conversationId).nextMeetupAt).toBeNull();

    // A repeated "no" isn't announced twice.
    await b.post(`/meetups/${meetup.id}/respond`, { response: "no" });
    expect(await meetupMessages(a, conversationId, meetup.id)).toHaveLength(messages.length);
  });

  it("un-confirms straight away when someone who said yes leaves the group, and tells the others", async () => {
    const { people, groupId } = await groupOfFour("economic-history");
    const [p0, p1, p2] = people;
    const meetup = await p0.post(`/meetups?conversationId=${groupId}`, proposal());
    await p1.post(`/meetups/${meetup.id}/respond`, { response: "yes" });
    expect((await p2.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");
    await afterCooldown();

    // No sweep: leaving settles the meetup and tells the chat in the same request.
    await p2.post(`/conversations/${groupId}/leave`);
    expect(await p0.get(`/meetups/${meetup.id}`)).toMatchObject({ state: "proposed", yesCount: 2, requiredYes: 3 });
    const messages = await meetupMessages(p0, groupId, meetup.id);
    expect(messages.at(-1).body).toBe("The meetup at Blue Door, Main St isn't confirmed anymore: 1 more yes is needed.");
    const pushes = await waitFor(async () => pushesFor(meetup.id, "Your meetup isn't confirmed anymore"), (rows) => rows.length > 0, "push after leaving");
    expect(pushes[0]!.userIds.sort()).toEqual([p0.id, p1.id].sort());
  });

  it("un-confirms when someone who said yes leaves inside the cooldown, and the sweep announces it after", async () => {
    const { people, groupId } = await groupOfFour("medieval-history");
    const [p0, p1, p2] = people;
    const meetup = await p0.post(`/meetups?conversationId=${groupId}`, proposal());
    await p1.post(`/meetups/${meetup.id}/respond`, { response: "yes" });
    expect((await p2.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");

    await p2.post(`/conversations/${groupId}/leave`);
    // The state changes straight away, but "It's on!" was just announced, so the chat hears about it after the cooldown.
    expect(await p0.get(`/meetups/${meetup.id}`)).toMatchObject({ state: "proposed", yesCount: 2, requiredYes: 3 });
    const offMessages = async () => (await meetupMessages(p0, groupId, meetup.id)).filter((message: any) => message.body.includes("isn't confirmed anymore"));
    expect(await offMessages()).toHaveLength(0);
    await afterCooldown();
    await sweep();
    await waitFor(offMessages, (rows) => rows.length === 1, "announcement after the cooldown");
    expect((await offMessages())[0].body).toBe("The meetup at Blue Door, Main St isn't confirmed anymore: 1 more yes is needed.");
    const pushes = await waitFor(async () => pushesFor(meetup.id, "Your meetup isn't confirmed anymore"), (rows) => rows.length > 0, "push after leaving");
    expect(pushes[0]!.userIds.sort()).toEqual([p0.id, p1.id].sort());
  });

  it("un-confirms straight away when someone who said yes deletes their account", async () => {
    const { people, groupId } = await groupOfFour("comparative-politics");
    const [p0, p1, p2] = people;
    const meetup = await p0.post(`/meetups?conversationId=${groupId}`, proposal());
    await p1.post(`/meetups/${meetup.id}/respond`, { response: "yes" });
    expect((await p2.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");
    await afterCooldown();

    await p2.delete("/me");
    expect(await p0.get(`/meetups/${meetup.id}`)).toMatchObject({ state: "proposed", yesCount: 2, requiredYes: 3 });
    expect((await meetupMessages(p0, groupId, meetup.id)).at(-1).body).toBe("The meetup at Blue Door, Main St isn't confirmed anymore: 1 more yes is needed.");
    const pushes = await waitFor(async () => pushesFor(meetup.id, "Your meetup isn't confirmed anymore"), (rows) => rows.length > 0, "push after deleting");
    expect(pushes[0]!.userIds.sort()).toEqual([p0.id, p1.id].sort());
  });

  it("announces a meetup once while someone flips between yes and no, then catches up after the cooldown", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "philosophy-of-science");
    const meetup = await a.post(`/meetups?conversationId=${conversationId}`, proposal());
    await b.post(`/meetups/${meetup.id}/respond`, { response: "yes" });
    await afterCooldown();

    for (const response of ["no", "yes", "no", "yes"] as const) await b.post(`/meetups/${meetup.id}/respond`, { response });
    // The state follows every answer, but the chat and phones heard only the first change.
    expect((await a.get(`/meetups/${meetup.id}`)).state).toBe("confirmed");
    const onMessages = async () => (await meetupMessages(a, conversationId, meetup.id)).filter((message: any) => message.body.startsWith("It's on!"));
    const offMessages = async () => (await meetupMessages(a, conversationId, meetup.id)).filter((message: any) => message.body.includes("isn't confirmed anymore"));
    expect(await onMessages()).toHaveLength(1);
    expect(await offMessages()).toHaveLength(1);
    expect(pushesFor(meetup.id, "Your meetup is on")).toHaveLength(1);

    // Once the cooldown passes, the sweep tells everyone it's back on.
    await afterCooldown();
    await sweep();
    await waitFor(onMessages, (rows) => rows.length === 2, "catch-up announcement");
    await waitFor(async () => pushesFor(meetup.id, "Your meetup is on"), (rows) => rows.length === 2, "catch-up push");
    expect(await offMessages()).toHaveLength(1);
  });

  it("doesn't tell someone who said no that the meetup is on", async () => {
    const { people, groupId } = await groupOfFour("ethics-and-moral-philosophy");
    const [p0, p1, p2, p3] = people;
    const meetup = await p0.post(`/meetups?conversationId=${groupId}`, proposal());
    await p1.post(`/meetups/${meetup.id}/respond`, { response: "no" });
    await p2.post(`/meetups/${meetup.id}/respond`, { response: "yes" });
    expect((await p3.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");
    const pushes = await waitFor(async () => pushesFor(meetup.id, "Your meetup is on"), (rows) => rows.length > 0, "confirmation push");
    expect(pushes[0]!.userIds.sort()).toEqual([p0.id, p2.id, p3.id].sort());
  });

  it("doesn't push the proposer's venue to someone with a block with them", async () => {
    const { people, groupId } = await groupOfFour("social-movements");
    const [p0, p1, p2, p3] = people;
    const meetup = await p0.post(`/meetups?conversationId=${groupId}`, proposal());
    await p3.post(`/safety/blocks/${p0.id}`);
    await p1.post(`/meetups/${meetup.id}/respond`, { response: "yes" });
    expect((await p2.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");
    const on = await waitFor(async () => pushesFor(meetup.id, "Your meetup is on"), (rows) => rows.length > 0, "confirmation push");
    expect(on[0]!.userIds.sort()).toEqual([p0.id, p1.id, p2.id].sort());

    await p3.post(`/meetups/${meetup.id}/respond`, { response: "yes" });
    await afterCooldown();
    expect((await p1.post(`/meetups/${meetup.id}/respond`, { response: "no" })).state).toBe("confirmed");
    const change = await waitFor(async () => pushesFor(meetup.id, "A change to your meetup"), (rows) => rows.length > 0, "still-on push");
    expect(change[0]!.userIds.sort()).toEqual([p0.id, p2.id].sort());
  });

  it("confirms straight away when the group shrinks to the people who said yes", async () => {
    const { people, groupId } = await groupOf(3, "philosophy-of-mind");
    const [p0, p1, p2] = people as [Client, Client, Client];
    const meetup = await p0.post(`/meetups?conversationId=${groupId}`, proposal());
    expect((await p1.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("proposed");
    await p2.post(`/meetups/${meetup.id}/respond`, { response: "no" });

    await p2.post(`/conversations/${groupId}/leave`);
    expect(await p0.get(`/meetups/${meetup.id}`)).toMatchObject({ state: "confirmed", yesCount: 2, requiredYes: 2 });
    expect((await meetupMessages(p0, groupId, meetup.id)).at(-1).body).toBe("It's on! Meetup confirmed at Blue Door, Main St.");
    const pushes = await waitFor(async () => pushesFor(meetup.id, "Your meetup is on"), (rows) => rows.length > 0, "confirmation push after leaving");
    expect(pushes[0]!.userIds.sort()).toEqual([p0.id, p1.id].sort());
  });

  it("keeps a meetup confirmed when someone joins the group, and still un-confirms it when someone backs out", async () => {
    const topicId = "development-economics";
    const { people, groupId } = await groupOf(3, topicId);
    const [p0, p1, p2] = people as [Client, Client, Client];
    await p2.post(`/conversations/${groupId}/leave`);
    const meetup = await p0.post(`/meetups?conversationId=${groupId}`, proposal());
    expect((await p1.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");
    await afterCooldown();

    // A newcomer joins the group of two. Confirming would now take three yeses, but the two who agreed are still going.
    const newcomer = await person("london");
    expect((await newcomer.post(`/deck/topics/${topicId}/swipe`, { direction: "right" })).groupConversationId).toBe(groupId);
    expect((await p0.get(`/conversations/${groupId}`)).members).toHaveLength(3);
    await sweep();
    await sweep();
    expect(await p0.get(`/meetups/${meetup.id}`)).toMatchObject({ state: "confirmed", yesCount: 2 });
    expect((await meetupMessages(p0, groupId, meetup.id)).some((message: any) => message.body.includes("isn't confirmed anymore"))).toBe(false);

    // One of the two backing out still takes it off.
    expect((await p1.post(`/meetups/${meetup.id}/respond`, { response: "no" })).state).toBe("proposed");
    expect((await meetupMessages(p0, groupId, meetup.id)).at(-1).body).toBe(`Person ${counter - 2} can't make it anymore. The meetup at Blue Door, Main St isn't confirmed anymore: 2 more yeses are needed.`);
  });

  it("counts new chats and meetup news as unread, but not someone's own actions", async () => {
    const unread = async (client: Client, conversationId: string) => (await client.get("/conversations")).find((item: any) => item.id === conversationId).unreadCount;
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "constitutional-law");
    // The new match counts for both people.
    expect([await unread(a, conversationId), await unread(b, conversationId)]).toEqual([1, 1]);
    for (const client of [a, b]) await client.post(`/conversations/${conversationId}/read`);

    // A proposal counts for the other person, not the one who proposed.
    const meetup = await a.post(`/meetups?conversationId=${conversationId}`, proposal());
    expect([await unread(a, conversationId), await unread(b, conversationId)]).toEqual([0, 1]);
    await b.post(`/conversations/${conversationId}/read`);

    // The confirmation counts for the proposer, not the person whose yes confirmed it.
    expect((await b.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");
    expect([await unread(a, conversationId), await unread(b, conversationId)]).toEqual([1, 0]);
    await a.post(`/conversations/${conversationId}/read`);

    // A cancellation counts for everyone but the person who cancelled.
    await a.post(`/meetups/${meetup.id}/cancel`);
    expect([await unread(a, conversationId), await unread(b, conversationId)]).toEqual([0, 1]);

    // A new group counts for everyone in it. People joining or leaving don't.
    const { people, groupId } = await groupOf(3, "international-law");
    const [p0, p1, p2] = people as [Client, Client, Client];
    expect(await Promise.all(people.map((client) => unread(client, groupId)))).toEqual([1, 1, 1]);
    await p2.post(`/conversations/${groupId}/leave`);
    expect([await unread(p0, groupId), await unread(p1, groupId)]).toEqual([1, 1]);
  });

  it("leaves a meetup alone once a block closes the one-on-one chat", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "political-philosophy");
    const meetup = await a.post(`/meetups?conversationId=${conversationId}`, proposal());
    expect((await b.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");
    await afterCooldown();

    await a.post(`/safety/blocks/${b.id}`);
    await sweep();
    await sweep();
    expect((await b.get(`/meetups/${meetup.id}`)).state).toBe("confirmed");
    expect(pushesFor(meetup.id, "Your meetup isn't confirmed anymore")).toHaveLength(0);
  });

  it("tells the people still going when a meetup that had been on lapses at its start time", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "non-western-philosophy");
    const now = Date.now();
    const meetup = await a.post(`/meetups?conversationId=${conversationId}`, proposal({ startsAt: now + 12_000, endsAt: now + 13_000 }));
    expect((await b.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");
    await afterCooldown();
    expect((await b.post(`/meetups/${meetup.id}/respond`, { response: "maybe" })).state).toBe("proposed");

    await sleep(Math.max(0, meetup.startsAt - Date.now()) + 200);
    await sweep();
    await waitFor(() => a.get(`/meetups/${meetup.id}`), (row: any) => row.state === "cancelled", "lapsed meetup");
    const last = (await meetupMessages(a, conversationId, meetup.id)).at(-1);
    expect(last.body).toBe("The meetup at Blue Door, Main St is off: it didn't have enough yeses when it was due to start.");
    expect(last.bodyFr).toBe("La rencontre est annulée (Blue Door, Main St): il n'y avait pas assez de oui à l'heure prévue.");
    const pushes = await waitFor(async () => pushesFor(meetup.id, "Your meetup is off"), (rows) => rows.length > 0, "lapse push");
    expect(pushes[0]!.userIds.sort()).toEqual([a.id, b.id].sort());
  });

  it("keeps non-members out and rejects bad proposals", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const stranger = await person("new-york");
    const conversationId = await match(a, b, "urban-history");
    const meetup = await a.post(`/meetups?conversationId=${conversationId}`, proposal());
    expect(await status(stranger.get(`/meetups/${meetup.id}`))).toBe(404);
    expect(await status(stranger.post(`/meetups/${meetup.id}/respond`, { response: "yes" }))).toBe(404);
    expect(await status(stranger.post(`/meetups?conversationId=${conversationId}`, proposal()))).toBe(404);
    expect(await status(a.post(`/meetups?conversationId=${conversationId}`, proposal({ startsAt: Date.now() - 3_600_000 })))).toBe(400);
    expect(await status(a.post(`/meetups?conversationId=${conversationId}`, proposal({ endsAt: Date.now() - 1 })))).toBe(400);
  });

  it("lets only the proposer cancel", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "journalism-and-the-news");
    const meetup = await a.post(`/meetups?conversationId=${conversationId}`, proposal());
    expect(await status(b.post(`/meetups/${meetup.id}/cancel`))).toBe(403);
    expect((await a.post(`/meetups/${meetup.id}/cancel`)).state).toBe("cancelled");
    expect(await status(b.post(`/meetups/${meetup.id}/respond`, { response: "yes" }))).toBe(409);
  });

  it("serves a share page and calendar file with no names, and escapes the venue", async () => {
    const a = await person("new-york", { displayName: "Hidden Name" });
    const b = await person("new-york");
    const conversationId = await match(a, b, "sleep-science");
    const meetup = await a.post(`/meetups?conversationId=${conversationId}`, proposal({ venueNote: "<script>alert(1)</script>, Room; 2\r\nX-EVIL:1\u0007" }));

    const response = await fetch(meetup.shareUrl);
    const page = await response.text();
    // The page's own script carries this response's nonce, so the policy lets it run and nothing else.
    const nonce = /<script nonce="([^"]+)">/.exec(page)?.[1];
    expect(nonce).toBeTruthy();
    expect(response.headers.get("content-security-policy")).toContain(`'nonce-${nonce}'`);
    expect(page).not.toContain("<script>alert(1)");
    expect(page).toContain("&lt;script&gt;");
    expect(page).not.toContain("Hidden Name");

    const ics = await fetch(`${meetup.shareUrl}.ics`);
    expect(ics.headers.get("content-type")).toContain("text/calendar");
    const text = await ics.text();
    expect(text).toContain("BEGIN:VEVENT");
    // The note is one line by the time it's saved, and the calendar file escapes what's left.
    expect(text).toContain("Room\\; 2 X-EVIL:1\r\n");
    expect(text).not.toMatch(/^X-EVIL/m);
    expect((await fetch(`${BASE}/m/not-a-real-token`)).status).toBe(404);
  });

  it("shows the share page's topic and venue in French to French visitors", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "sleep-science");
    const meetup = await a.post(`/meetups?conversationId=${conversationId}`, proposal({ venueKind: "library", venueNote: "" }));
    const french = { headers: { "accept-language": "fr-CA" } };

    const page = await (await fetch(meetup.shareUrl, french)).text();
    expect(page).toContain(">Science du sommeil</h1>");
    expect(page).toContain("<p>Bibliothèque</p>");
    expect(page).not.toContain("Sleep science");
    expect(await (await fetch(`${meetup.shareUrl}.ics`, french)).text()).toContain("SUMMARY:Rencontre Babillard: Science du sommeil");

    const english = await (await fetch(meetup.shareUrl)).text();
    expect(english).toContain(">Sleep science</h1>");
    expect(english).toContain("<p>Library</p>");
  });

  it("reminds before, asks did-you-meet after, and records the answer", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "philosophy-of-sport-and-play");
    const now = Date.now();
    // The app starts asking shortly after the end (half a second here), so leave room to check it isn't open yet.
    const meetup = await a.post(`/meetups?conversationId=${conversationId}`, proposal({ startsAt: now + 8000, endsAt: now + 9000 }));
    await b.post(`/meetups/${meetup.id}/respond`, { response: "yes" });
    expect(await status(a.post(`/meetups/${meetup.id}/did-meet`, { didMeet: true }))).toBe(409);

    await sweep();
    const reminders = await waitFor(
      async () => pushLog().filter((push) => push.title === "Your meetup is coming up" && push.data.id === meetup.id),
      (rows) => rows.length > 0,
      "reminder",
    );
    expect(reminders[0]?.userIds.sort()).toEqual([a.id, b.id].sort());
    await sweep();
    expect(pushLog().filter((push) => push.title === "Your meetup is coming up" && push.data.id === meetup.id)).toHaveLength(1);

    await sleep(Math.max(0, meetup.endsAt - Date.now()) + 800);
    await sweep();
    await waitFor(
      async () => pushLog().filter((push) => push.title === "Did you meet?" && push.data.id === meetup.id),
      (rows) => rows.length > 0,
      "check-in",
    );
    const done = await a.get(`/meetups/${meetup.id}`);
    expect(done.state).toBe("done");
    expect(done.checkinOpen).toBe(true);
    expect((await a.post(`/meetups/${meetup.id}/did-meet`, { didMeet: true })).myDidMeet).toBe(true);
  });

  it("asks in the Chats tab whether people met before the push, and stops showing a passed meetup as on", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "law-and-technology");
    const now = Date.now();
    // Room for a slow machine to confirm it and read the inbox before it ends.
    const meetup = await a.post(`/meetups?conversationId=${conversationId}`, proposal({ startsAt: now + 9000, endsAt: now + 10_000 }));
    expect((await b.post(`/meetups/${meetup.id}/respond`, { response: "yes" })).state).toBe("confirmed");
    const inboxOf = async (client: Client, language = "en") =>
      ((await (await fetch(`${BASE}/conversations`, { headers: { authorization: `Bearer ${client.token}`, "accept-language": language } })).json()) as any[]).find((item) => item.id === conversationId);
    expect(await inboxOf(a)).toMatchObject({ checkin: null, lastMessagePreview: "It's on! Meetup confirmed at Blue Door, Main St." });

    // Shortly after it ends (half a second on the test server, two hours for real), before any sweep has sent the push.
    await sleep(Math.max(0, meetup.endsAt - Date.now()) + 700);
    expect(await a.get(`/meetups/${meetup.id}`)).toMatchObject({ state: "confirmed", checkinOpen: true, myDidMeet: null });
    expect(await inboxOf(a)).toMatchObject({ checkin: { meetupId: meetup.id, startsAt: meetup.startsAt }, lastMessagePreview: "Did you meet?" });
    expect((await inboxOf(a, "fr")).lastMessagePreview).toBe("La rencontre a-t-elle eu lieu?");

    // Answering in the app clears the question, and the push later only goes to whoever hasn't answered.
    expect((await a.post(`/meetups/${meetup.id}/did-meet`, { didMeet: true })).myDidMeet).toBe(true);
    expect(await inboxOf(a)).toMatchObject({ checkin: null, lastMessagePreview: "The meetup has passed." });
    expect((await inboxOf(a, "fr")).lastMessagePreview).toBe("La rencontre est passée.");
    await sweep();
    const pushes = await waitFor(async () => pushLog().filter((push) => push.title === "Did you meet?" && push.data.id === meetup.id), (rows) => rows.length > 0, "check-in push");
    expect(pushes[0]!.userIds).toEqual([b.id]);
    expect((await inboxOf(b)).checkin).toMatchObject({ meetupId: meetup.id });
  });

  it("lets group members invite a guest, tells the chat once, and welcomes guests on the share page", async () => {
    const people = await Promise.all(Array.from({ length: 3 }, () => person("london")));
    let groupId: string | null = null;
    for (const client of people) groupId = (await client.post("/deck/topics/board-game-design/swipe", { direction: "right" })).groupConversationId ?? groupId;
    const meetup = await people[0]!.post(`/meetups?conversationId=${groupId}`, proposal());
    expect(meetup.inviteOpen).toBe(true);

    await people[1]!.post(`/meetups/${meetup.id}/invite`);
    await people[1]!.post(`/meetups/${meetup.id}/invite`);
    const notes = (await people[2]!.get(`/conversations/${groupId}/messages`)).filter((message: any) => message.body?.endsWith("is inviting a guest to the meetup."));
    expect(notes).toHaveLength(1);
    expect(await (await fetch(meetup.shareUrl)).text()).toContain("Guests are welcome");

    const closed = await people[0]!.post(`/meetups?conversationId=${groupId}`, proposal({ guestsWelcome: false }));
    expect(closed.inviteOpen).toBe(false);
    expect(await status(people[1]!.post(`/meetups/${closed.id}/invite`))).toBe(409);
    expect(await (await fetch(closed.shareUrl)).text()).not.toContain("Guests are welcome");

    const a = await person("london");
    const b = await person("london");
    const direct = await a.post(`/meetups?conversationId=${await match(a, b, "chess-and-strategy-games")}`, proposal());
    expect(direct.inviteOpen).toBe(false);
  });

  it("proposes the next date after a repeating meetup ends, and lets any member stop the series", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "home-cooking");
    const now = Date.now();
    const first = await a.post(`/meetups?conversationId=${conversationId}`, proposal({ startsAt: now + 200, endsAt: now + 400, repeat: "weekly" }));
    expect(first.repeat).toBe("weekly");
    await b.post(`/meetups/${first.id}/respond`, { response: "yes" });
    expect(await status(b.post(`/meetups/${first.id}/repeat`, { repeat: "biweekly" }))).toBe(403);

    await sleep(500);
    await sweep();
    const proposed = await waitFor(
      () => b.get(`/conversations/${conversationId}/messages`),
      (messages: any[]) => messages.some((message) => message.body === "Next week's meetup is proposed, same time and place. Are you in?"),
      "next date",
    );
    const nextId = proposed.find((message: any) => message.body?.startsWith("Next week's meetup")).meetupId;
    const next = await b.get(`/meetups/${nextId}`);
    expect(next.state).toBe("proposed");
    expect(next.startsAt).toBe(first.startsAt + 7 * 24 * 60 * 60 * 1000);
    expect(next.repeat).toBe("weekly");

    // Stopping from the first date's screen still reaches the series' latest date.
    await sweep();
    expect((await b.post(`/meetups/${first.id}/repeat`, { repeat: "none" })).repeat).toBe("none");
    expect((await a.get(`/meetups/${nextId}`)).repeat).toBe("none");
    const messages = await a.get(`/conversations/${conversationId}/messages`);
    expect(messages.filter((message: any) => message.body?.startsWith("Next week's meetup"))).toHaveLength(1);
    expect(messages[messages.length - 1].body).toBe(`Person ${counter} stopped the meetup from repeating.`);
  });

  it("cancels a proposal nobody confirmed before it started", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "design-and-how-things-work");
    const now = Date.now();
    const meetup = await a.post(`/meetups?conversationId=${conversationId}`, proposal({ startsAt: now + 200, endsAt: now + 400 }));
    await sleep(400);
    await sweep();
    await waitFor(() => a.get(`/meetups/${meetup.id}`), (row: any) => row.state === "cancelled", "stale proposal");
    // It was never on, so there's nothing to call off.
    expect(pushesFor(meetup.id, "Your meetup is off")).toHaveLength(0);
  });
});

describe("silent matches", () => {
  it("nudges once, then expires and hides the chat", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "ecology-and-biodiversity");

    await sleep(2300);
    await sweep();
    await waitFor(
      async () => pushLog().filter((push) => push.title === "Your match is about to expire" && push.data.id === conversationId),
      (rows) => rows.length > 0,
      "nudge",
    );
    await sweep();
    expect(pushLog().filter((push) => push.title === "Your match is about to expire" && push.data.id === conversationId)).toHaveLength(1);
    const messages = await a.get(`/conversations/${conversationId}/messages`);
    expect(messages[messages.length - 1].body).toMatch(/^Still curious\?/);

    await sleep(2000);
    await sweep();
    await waitFor(() => a.get("/conversations"), (rows: any[]) => !rows.some((row) => row.id === conversationId), "expiry");
    expect(await status(a.post(`/conversations/${conversationId}/messages`, sealedAlone(a, conversationId)))).toBe(403);
    expect(await status(a.get(`/conversations/${conversationId}`))).toBe(410);
    const startsAt = Date.now() + 3_600_000;
    expect(await status(a.post(`/meetups?conversationId=${conversationId}`, { startsAt, endsAt: startsAt + 3_600_000, venueKind: "cafe" }))).toBe(410);
  });

  it("lets two people whose match expired find each other again, and match only if both say yes again", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "constitutional-law");
    const ids = async (client: Client) => (await client.get("/people")).map((card: any) => card.id);
    expect(await ids(a)).not.toContain(b.id);

    await sleep(4300);
    await sweep();
    await waitFor(() => a.get("/conversations"), (rows: any[]) => !rows.some((row) => row.id === conversationId), "expiry");
    await sweep();
    expect(await ids(a)).toContain(b.id);
    expect(await ids(b)).toContain(a.id);

    // The old yes doesn't count: one swipe isn't a match.
    expect((await a.post(`/people/${b.id}/swipe`, { direction: "right" })).matched).toBe(false);
    expect(await status(a.get(`/conversations/${conversationId}`))).toBe(410);
    const again = await b.post(`/people/${a.id}/swipe`, { direction: "right" });
    expect(again).toEqual({ matched: true, conversationId });

    const detail = await a.get(`/conversations/${conversationId}`);
    expect(detail.expiresAt).toBeGreaterThan(Date.now());
    expect((await b.get("/conversations")).map((row: any) => row.id)).toContain(conversationId);
    // The expired chat was cleared, so only the new match's opener is there.
    expect(await a.get(`/conversations/${conversationId}/messages`)).toHaveLength(1);
    await a.say(conversationId, "hello again");
    await waitFor(async () => pushLog().filter((push) => push.title === "It's a match" && push.data.id === conversationId), (rows) => rows.length === 2, "second match push");
  });

  it("nudges and expires a due match even when more than a batch of older silent matches aren't due", async () => {
    // Older than any real match, already nudged, and far from expiring, so neither job is due for them.
    const rows = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 250)";
    d1(
      `${rows} INSERT INTO conversations (id, kind, created_at) SELECT 'starve_c' || i, 'direct', 1 FROM n; ` +
        `${rows} INSERT INTO matches (id, user_a, user_b, conversation_id, state, expires_at, nudged_at, created_at) SELECT 'starve_m' || i, 'starve_a' || i, 'starve_b' || i, 'starve_c' || i, 'active', 9000000000000000, 1, 1 FROM n`,
    );
    try {
      const a = await person("new-york");
      const b = await person("new-york");
      const conversationId = await match(a, b, "urban-history");
      await sleep(2300);
      await sweep();
      await waitFor(async () => pushLog().filter((push) => push.title === "Your match is about to expire" && push.data.id === conversationId), (rows) => rows.length === 1, "nudge");
      await sleep(2000);
      await sweep();
      await waitFor(() => a.get("/conversations"), (rows: any[]) => !rows.some((row) => row.id === conversationId), "expiry");
    } finally {
      d1("DELETE FROM matches WHERE id LIKE 'starve_m%'; DELETE FROM conversations WHERE id LIKE 'starve_c%'");
    }
  });

  it("leaves a match alone once someone has written", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "animal-cognition");
    await a.say(conversationId, "hi");
    await sleep(4300);
    await sweep();
    await sleep(500);
    expect((await a.get("/conversations")).map((row: any) => row.id)).toContain(conversationId);
  });
});

/** The error body of a refused request, for telling apart refusals that share a status. */
async function refusal(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error.body;
    throw error;
  }
  return null;
}

describe("undoing a swipe", () => {
  it("puts a passed topic back, and takes a joined one off its waiting list", async () => {
    const me = await person("seoul-11-kr");
    await me.post("/deck/topics/poetry/swipe", { direction: "left" });
    expect((await me.get("/deck/topics/poetry")).mine).toBe("passed");
    await me.post("/deck/topics/poetry/undo");
    expect((await me.get("/deck/topics/poetry")).mine).toBeNull();

    await me.post("/deck/topics/poetry/swipe", { direction: "right" });
    expect(cohortRowsFor(me.id)).toBe(1);
    await me.post("/deck/topics/poetry/undo");
    expect((await me.get("/deck/topics/poetry")).mine).toBeNull();
    expect(cohortRowsFor(me.id)).toBe(0);
    expect(await status(me.post("/deck/topics/poetry/undo"))).toBe(404);

    // Two others joining after the undo don't make a group with someone who took their join back.
    const [b, c] = await Promise.all([person("seoul-11-kr"), person("seoul-11-kr")]);
    await b!.post("/deck/topics/poetry/swipe", { direction: "right" });
    expect((await c!.post("/deck/topics/poetry/swipe", { direction: "right" })).groupConversationId).toBeNull();
  });

  it("only undoes someone's latest swipe, and only for a short while", async () => {
    const me = await person("seoul-11-kr");
    await me.post("/deck/topics/existentialism/swipe", { direction: "left" });
    await sleep(5);
    await me.post("/deck/topics/ancient-philosophy/swipe", { direction: "left" });
    expect(await refusal(me.post("/deck/topics/existentialism/undo"))).toMatchObject({ error: "undo_expired" });
    d1(`UPDATE topic_swipes SET created_at = created_at - 60000 WHERE user_id = '${me.id}'`);
    expect(await refusal(me.post("/deck/topics/ancient-philosophy/undo"))).toMatchObject({ error: "undo_expired" });
    expect((await me.get("/deck/topics/ancient-philosophy")).mine).toBe("passed");
  });

  it("keeps a join that opened a group", async () => {
    const [a, b, c] = await Promise.all(Array.from({ length: 3 }, () => person("tokyo-40-jp")));
    await a!.post("/deck/topics/medieval-history/swipe", { direction: "right" });
    await b!.post("/deck/topics/medieval-history/swipe", { direction: "right" });
    expect((await c!.post("/deck/topics/medieval-history/swipe", { direction: "right" })).groupConversationId).toBeTruthy();
    expect(await refusal(c!.post("/deck/topics/medieval-history/undo"))).toMatchObject({ error: "already_matched" });
    expect((await c!.get("/deck/topics/medieval-history")).mine).toBe("joined");
  });

  it("puts a person back after a pass or a one-sided yes, but keeps a match", async () => {
    const [a, b] = await Promise.all([person("mumbai-16-in"), person("mumbai-16-in")]);
    for (const client of [a!, b!]) await client.post("/deck/topics/urban-history/swipe", { direction: "right" });
    const ids = async (client: Client) => (await client.get("/people")).map((card: any) => card.id);

    await a!.post(`/people/${b!.id}/swipe`, { direction: "left" });
    expect(await ids(a!)).not.toContain(b!.id);
    await a!.post(`/people/${b!.id}/undo`);
    expect(await ids(a!)).toContain(b!.id);

    await a!.post(`/people/${b!.id}/swipe`, { direction: "right" });
    await a!.post(`/people/${b!.id}/undo`);
    // The yes is gone, so their yes alone isn't a match.
    expect((await b!.post(`/people/${a!.id}/swipe`, { direction: "right" })).matched).toBe(false);
    expect(await status(a!.post(`/people/${b!.id}/undo`))).toBe(404);

    expect((await a!.post(`/people/${b!.id}/swipe`, { direction: "right" })).matched).toBe(true);
    expect(await refusal(a!.post(`/people/${b!.id}/undo`))).toMatchObject({ error: "already_matched" });
  });
});

describe("ending a chat", () => {
  it("closes a one-on-one chat for both people, and keeps them apart in People for 30 days", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "history-of-science");

    await a.post(`/conversations/${conversationId}/end`);
    for (const client of [a, b]) expect((await client.get("/conversations")).map((row: any) => row.id)).not.toContain(conversationId);
    expect(await status(b.post(`/conversations/${conversationId}/messages`, sealedAlone(b, conversationId)))).toBe(403);
    expect(await status(b.get(`/conversations/${conversationId}`))).toBe(410);
    // Safe to retry, from either side.
    await b.post(`/conversations/${conversationId}/end`);

    // Unlike a match that expired in silence, sweeps don't bring them back, and swiping again opens nothing.
    await sweep();
    await sweep();
    expect((await a.get("/people")).map((card: any) => card.id)).not.toContain(b.id);
    expect((await b.get("/people")).map((card: any) => card.id)).not.toContain(a.id);
    expect(await b.post(`/people/${a.id}/swipe`, { direction: "right" })).toEqual({ matched: false, conversationId: null });
    expect(pushLog().filter((push) => push.data.id === conversationId && push.title !== "It's a match")).toHaveLength(0);

    // Chats ended before end dates were recorded were promised to stay apart for good, so they never come back.
    d1(`UPDATE matches SET ended_at = NULL WHERE conversation_id = '${conversationId}'`);
    await sweep();
    expect((await a.get("/people")).map((card: any) => card.id)).not.toContain(b.id);
  });

  it("lets the pair find each other again 30 days after the chat was ended, in an emptied chat", async () => {
    const a = await person("oslo-12-no");
    const b = await person("oslo-12-no");
    const conversationId = await match(a, b, "history-of-science");
    expect(await status(a.post(`/conversations/${conversationId}/messages`, { envelope: await a.seal(conversationId, "before the end") }))).toBe(200);
    await b.post(`/conversations/${conversationId}/end`);

    // Thirty days on, the sweep clears their old yeses and they appear in each other's People again.
    d1(`UPDATE matches SET ended_at = ended_at - ${31 * 24 * 60 * 60 * 1000} WHERE conversation_id = '${conversationId}'`);
    await sweep();
    expect((await a.get("/people")).map((card: any) => card.id)).toContain(b.id);
    expect((await b.get("/people")).map((card: any) => card.id)).toContain(a.id);

    // One yes isn't enough: both have to say yes again.
    expect((await a.post(`/people/${b.id}/swipe`, { direction: "right" })).matched).toBe(false);
    expect(await b.post(`/people/${a.id}/swipe`, { direction: "right" })).toEqual({ matched: true, conversationId });

    // The same chat opens with only the new match's message, no unread leftovers, and a fresh countdown.
    const messages = await a.get(`/conversations/${conversationId}/messages`);
    expect(messages).toHaveLength(1);
    expect(messages[0].senderId).toBeNull();
    const item = (await b.get("/conversations")).find((row: any) => row.id === conversationId);
    expect(item.unreadCount).toBeLessThanOrEqual(1);
    expect(item.expiresAt).toBeGreaterThan(Date.now());
  });

  it("only ends one-on-one chats, and only for the people in them", async () => {
    const [a, b, c] = await Promise.all(Array.from({ length: 3 }, () => person("tokyo-40-jp")));
    await a!.post("/deck/topics/game-theory-in-everyday-life/swipe", { direction: "right" });
    await b!.post("/deck/topics/game-theory-in-everyday-life/swipe", { direction: "right" });
    const groupId = (await c!.post("/deck/topics/game-theory-in-everyday-life/swipe", { direction: "right" })).groupConversationId;
    expect(await status(a!.post(`/conversations/${groupId}/end`))).toBe(400);

    const conversationId = await match(a!, b!, "economic-history");
    const stranger = await person("tokyo-40-jp");
    expect(await status(stranger.post(`/conversations/${conversationId}/end`))).toBe(404);
    expect((await b!.get("/conversations")).map((row: any) => row.id)).toContain(conversationId);
  });
});

describe("safety", () => {
  it("block hides people from each other's cards and ends their direct chat", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "neuroscience");
    await a.post(`/safety/blocks/${b.id}`);
    expect((await a.get("/conversations")).map((row: any) => row.id)).not.toContain(conversationId);
    expect((await b.get("/conversations")).map((row: any) => row.id)).not.toContain(conversationId);
    expect(await status(b.post(`/conversations/${conversationId}/messages`, sealedAlone(b, conversationId)))).toBe(403);

    const c = await person("new-york");
    const d = await person("new-york");
    for (const client of [c, d]) await client.post("/deck/topics/genetics-and-crispr/swipe", { direction: "right" });
    expect((await c.get("/people")).map((card: any) => card.id)).toContain(d.id);
    await c.post(`/safety/blocks/${d.id}`);
    expect((await c.get("/people")).map((card: any) => card.id)).not.toContain(d.id);
    expect((await d.get("/people")).map((card: any) => card.id)).not.toContain(c.id);
    expect((await c.get("/safety/blocks")).map((row: any) => row.id)).toEqual([d.id]);
    expect(await status(d.post(`/people/${c.id}/swipe`, { direction: "right" }))).toBe(404);
  });

  it("hides a blocked person's messages from the blocker in a shared group", async () => {
    const people = await Promise.all(Array.from({ length: 4 }, () => person("san-francisco", { displayName: "Group Person" })));
    let groupId: string | null = null;
    for (const client of people) groupId = (await client.post("/deck/topics/open-source-communities/swipe", { direction: "right" })).groupConversationId ?? groupId;
    const [a, b, c] = people;
    for (const client of people) await client.post(`/conversations/${groupId}/read`);
    await a!.post(`/safety/blocks/${b!.id}`);
    await b!.say(groupId!, "visible to some");

    expect((await a!.read(groupId!)).some((m: any) => m.body === "visible to some")).toBe(false);
    expect((await c!.read(groupId!)).some((m: any) => m.body === "visible to some")).toBe(true);
    expect((await a!.get("/conversations")).find((row: any) => row.id === groupId).unreadCount).toBe(0);
  });

  it("keeps both sides of a block apart in a shared group, and lists the groups they share", async () => {
    const a = await person("san-francisco", { displayName: "Blocker Person" });
    const [b, c, d] = [await person("san-francisco"), await person("san-francisco"), await person("san-francisco")];
    let groupId: string | null = null;
    for (const client of [a, b, c, d]) groupId = (await client.post("/deck/topics/philosophy-of-mind/swipe", { direction: "right" })).groupConversationId ?? groupId;
    for (const client of [a, b, c, d]) await client.post(`/conversations/${groupId}/read`);
    const [aSocket, bSocket, cSocket] = [await openSocket(a, groupId!), await openSocket(b, groupId!), await openSocket(c, groupId!)];

    const blocked = await a.post(`/safety/blocks/${b.id}`);
    expect(blocked).toMatchObject({ ok: true, sharedGroups: [{ id: groupId, title: "Philosophy of mind" }] });
    const fromSocket = (events: any[], text: string) => events.some((event) => event.type === "message" && event.message.id === text);

    // The blocker's messages don't reach the person they blocked, live or later.
    const fromA = await a.say(groupId!, "I'll be at the window seat");
    await waitFor(async () => cSocket.events, (events) => fromSocket(events, fromA.id), "the message reaching a third member");
    expect(fromSocket(bSocket.events, fromA.id)).toBe(false);
    expect((await b.read(groupId!)).some((m: any) => m.senderId === a.id)).toBe(false);
    expect((await b.read(groupId!, `?around=${fromA.id}`)).some((m: any) => m.senderId === a.id)).toBe(false);
    const bInbox = (await b.get("/conversations")).find((row: any) => row.id === groupId);
    expect(bInbox).toMatchObject({ unreadCount: 0, lastMessageEnvelope: null, lastMessagePreview: null, lastMessageSenderId: null });
    expect((await c.get("/conversations")).find((row: any) => row.id === groupId).lastMessageSenderId).toBe(a.id);

    // And the other way round.
    const fromB = await b.say(groupId!, "where are you sitting?");
    await waitFor(async () => cSocket.events, (events) => fromSocket(events, fromB.id), "the reply reaching a third member");
    expect(fromSocket(aSocket.events, fromB.id)).toBe(false);
    expect((await a.read(groupId!)).some((m: any) => m.senderId === b.id)).toBe(false);
    expect((await a.get("/conversations")).find((row: any) => row.id === groupId)).toMatchObject({ unreadCount: 0, lastMessageEnvelope: null, lastMessageSenderId: null });
    expect((await c.read(groupId!)).filter((m: any) => m.senderId === a.id || m.senderId === b.id)).toHaveLength(2);

    // With the sockets closed, the person on the other side of the block isn't sent a push either.
    for (const { socket } of [aSocket, bSocket, cSocket]) socket.close();
    await sleep(500);
    const fromBlocker = (push: { title: string; data: { id: string } }) => push.title === "Blocker Person" && push.data.id === groupId;
    const before = pushLog().filter((push) => fromBlocker(push) && push.userIds.includes(d.id)).length;
    await a.say(groupId!, "running late");
    await waitFor(async () => pushLog().filter((push) => fromBlocker(push) && push.userIds.includes(d.id)), (rows) => rows.length > before, "a push to a member who never connected");
    expect(pushLog().some((push) => fromBlocker(push) && push.userIds.includes(b.id))).toBe(false);

    // Neither can open the other's profile, and the roster says who the blocker blocked.
    expect(await status(a.get(`/conversations/${groupId}/members/${b.id}`))).toBe(404);
    expect(await status(b.get(`/conversations/${groupId}/members/${a.id}`))).toBe(404);
    expect(await status(c.get(`/conversations/${groupId}/members/${a.id}`))).toBe(200);
    const aView = (await a.get(`/conversations/${groupId}`)).members.find((member: any) => member.id === b.id);
    const bView = (await b.get(`/conversations/${groupId}`)).members.find((member: any) => member.id === a.id);
    expect(aView.blockedByMe).toBe(true);
    expect(bView.blockedByMe).toBeUndefined();
    expect(bView.avatarUrl).toBeNull();
    expect(bView.deviceKeys).toEqual([a.device.publicKey]);

    // Unblocking restores delivery.
    await a.delete(`/safety/blocks/${b.id}`);
    await b.say(groupId!, "after unblocking");
    expect((await a.read(groupId!)).some((m: any) => m.body === "after unblocking")).toBe(true);
    expect(await status(b.get(`/conversations/${groupId}/members/${a.id}`))).toBe(200);
  });

  it("doesn't pass a meetup proposal, its note, or its push across a block in a shared group", async () => {
    const a = await person("san-francisco", { displayName: "Careful Blocker" });
    const b = await person("san-francisco", { displayName: "Blocked Proposer" });
    const [c, d] = [await person("san-francisco"), await person("san-francisco")];
    let groupId: string | null = null;
    for (const client of [a, b, c, d]) groupId = (await client.post("/deck/topics/philosophy-of-science/swipe", { direction: "right" })).groupConversationId ?? groupId;
    await a.post(`/safety/blocks/${b.id}`);
    const aSocket = await openSocket(a, groupId!);
    const cSocket = await openSocket(c, groupId!);

    const startsAt = Date.now() + 3_600_000;
    const proposal = await b.post(`/meetups?conversationId=${groupId}`, { startsAt, endsAt: startsAt + 3_600_000, venueKind: "cafe", venueNote: "a note only bystanders should get" });
    const isProposal = (m: any) => m.meetupId === proposal.id;
    await waitFor(async () => cSocket.events, (events) => events.some((event) => event.type === "message" && isProposal(event.message)), "the proposal reaching a bystander");
    expect(aSocket.events.some((event) => event.type === "message" && isProposal(event.message))).toBe(false);
    expect((await a.read(groupId!)).some(isProposal)).toBe(false);
    expect((await c.read(groupId!)).some(isProposal)).toBe(true);
    expect((await a.get("/conversations")).find((row: any) => row.id === groupId)).toMatchObject({ lastMessagePreview: null, lastMessageSenderId: null });
    expect((await c.get("/conversations")).find((row: any) => row.id === groupId).lastMessagePreview).toContain("a note only bystanders should get");
    const pushes = await waitFor(async () => pushLog().filter((push) => push.title === "Blocked Proposer wants to meet" && push.data.id === proposal.id), (rows) => rows.length > 0, "the proposal push");
    expect(pushes.every((push) => !push.userIds.includes(a.id) && push.userIds.includes(d.id))).toBe(true);

    // The other way round, the blocked person isn't told about the blocker's meetup or that they're inviting a guest.
    const bSocket = await openSocket(b, groupId!);
    const mine = await a.post(`/meetups?conversationId=${groupId}`, { startsAt, endsAt: startsAt + 3_600_000, venueKind: "park", venueNote: "by the fountain" });
    await a.post(`/meetups/${mine.id}/invite`);
    await waitFor(async () => cSocket.events, (events) => events.some((event) => event.type === "message" && event.message.body === "Careful Blocker is inviting a guest to the meetup."), "the invite note reaching a bystander");
    expect(bSocket.events.some((event) => event.type === "message" && (event.message.meetupId === mine.id || event.message.body.startsWith("Careful Blocker")))).toBe(false);
    expect((await b.read(groupId!)).some((m: any) => m.meetupId === mine.id || m.body.startsWith("Careful Blocker"))).toBe(false);
    const theirs = await waitFor(async () => pushLog().filter((push) => push.title === "Careful Blocker wants to meet" && push.data.id === mine.id), (rows) => rows.length > 0, "the blocker's proposal push");
    expect(theirs.some((push) => push.userIds.includes(b.id))).toBe(false);
    for (const { socket } of [aSocket, bSocket, cSocket]) socket.close();
  });

  it("shares a blocked person's messages as report evidence only when the reporter asks for them, and never bystanders' alone", async () => {
    const a = await person("san-francisco");
    const b = await person("san-francisco", { displayName: "Evidence Target" });
    const [c, d] = [await person("san-francisco"), await person("san-francisco")];
    let groupId: string | null = null;
    for (const client of [a, b, c, d]) groupId = (await client.post("/deck/topics/origins-of-life/swipe", { direction: "right" })).groupConversationId ?? groupId;
    await a.post(`/safety/blocks/${b.id}`);
    await b.say(groupId!, "what the target said");
    await c.say(groupId!, "what a bystander said");

    const keys = (messages: any[]) => messages.filter((message) => message.contentKey).map((message) => ({ messageId: message.id, contentKey: message.contentKey }));
    // Without asking, the target's messages stay hidden, and bystanders' alone aren't kept.
    const hidden = await a.read(groupId!, "?around=");
    expect(hidden.some((m: any) => m.senderId === b.id)).toBe(false);
    await a.post("/safety/reports", { targetUserId: b.id, conversationId: groupId, reason: "harassment", evidence: keys(hidden) });
    let article = (await adminPage("/admin/reports")).split("<article>").find((part) => part.includes("Evidence Target"))!;
    expect(article).not.toContain("what a bystander said");
    await adminPost(`/admin/reports/${await openReportId("Evidence Target")}`, { action: "resolved" });

    // The report screen asks for the person it's about, and only a blocker gets their messages back that way.
    const nearby = await a.read(groupId!, `?around=&reporting=${b.id}`);
    expect(nearby.some((m: any) => m.body === "what the target said")).toBe(true);
    expect((await c.read(groupId!, `?around=&reporting=${d.id}`)).length).toBeGreaterThan(0);
    expect((await b.read(groupId!, `?around=&reporting=${a.id}`)).some((m: any) => m.senderId === a.id)).toBe(false);
    await a.post("/safety/reports", { targetUserId: b.id, conversationId: groupId, reason: "harassment", evidence: keys(nearby) });
    article = (await adminPage("/admin/reports")).split("<article>").find((part) => part.includes("Evidence Target"))!;
    expect(article).toContain("what the target said");
    await adminPost(`/admin/reports/${await openReportId("Evidence Target")}`, { action: "resolved" });

    // Blocking back doesn't undo the first block: the blocked person can't use `reporting` to read the blocker.
    await a.say(groupId!, "what the blocker said");
    await b.post(`/safety/blocks/${a.id}`);
    expect((await b.read(groupId!, `?around=&reporting=${a.id}`)).some((m: any) => m.senderId === a.id)).toBe(false);
  });

  it("lists no shared groups when the two people share none", async () => {
    const a = await person("san-francisco");
    const b = await person("san-francisco");
    expect(await a.post(`/safety/blocks/${b.id}`)).toEqual({ ok: true, sharedGroups: [] });
  });

  it("keeps a blocked person blocked after they delete their account and sign up again", async () => {
    const topic = "/deck/topics/evolutionary-biology/swipe";
    const a = await person("san-francisco");
    const b = await person("san-francisco", { displayName: "Returning Person" });
    for (const client of [a, b]) await client.post(topic, { direction: "right" });
    expect((await a.get("/people")).map((card: any) => card.id)).toContain(b.id);
    await a.post(`/safety/blocks/${b.id}`);
    // A block this person made goes with their account.
    const someone = await person("san-francisco");
    await someone.post(topic, { direction: "right" });
    await b.post(`/safety/blocks/${someone.id}`);

    await b.delete("/me");
    const tombstone = await adminPage(`/admin/users/${b.id}`);
    expect(tombstone).toMatch(/blocked-[0-9a-f]{64}@deleted\.invalid/);
    expect(tombstone).not.toContain(b.email);

    const back = await createPerson(BASE, b.email, { displayName: "Back Again", cityId: "san-francisco" });
    expect(back.id).not.toBe(b.id);
    await back.post(topic, { direction: "right" });
    expect((await a.get("/people")).map((card: any) => card.id)).not.toContain(back.id);
    expect((await back.get("/people")).map((card: any) => card.id)).not.toContain(a.id);
    expect(await status(back.post(`/people/${a.id}/swipe`, { direction: "right" }))).toBe(404);
    expect(await status(a.post(`/people/${back.id}/swipe`, { direction: "right" }))).toBe(404);
    expect((await a.get("/safety/blocks")).map((row: any) => row.id)).toEqual([back.id]);
    expect((await someone.get("/people")).map((card: any) => card.id)).toContain(back.id);
    // The hash went once the blocks moved.
    expect(await adminPage(`/admin/users/${b.id}`)).toContain(`deleted-${b.id}@deleted.invalid`);
  });

  it("keeps no email hash for a deleted account nobody blocked, or once the last blocker leaves", async () => {
    const unblocked = await person("san-francisco");
    await unblocked.delete("/me");
    const page = await adminPage(`/admin/users/${unblocked.id}`);
    expect(page).toContain(`deleted-${unblocked.id}@deleted.invalid`);
    expect(page).not.toMatch(/blocked-[0-9a-f]{64}/);

    const blocker = await person("san-francisco");
    const blockedPerson = await person("san-francisco");
    await blocker.post(`/safety/blocks/${blockedPerson.id}`);
    await blockedPerson.delete("/me");
    expect(await adminPage(`/admin/users/${blockedPerson.id}`)).toMatch(/blocked-[0-9a-f]{64}@deleted\.invalid/);
    await blocker.delete("/me");
    expect(await adminPage(`/admin/users/${blockedPerson.id}`)).toContain(`deleted-${blockedPerson.id}@deleted.invalid`);
  });

  it("carries a report through the admin queue to a ban that ends the session", async () => {
    const reporter = await person("new-york");
    const target = await person("new-york", { displayName: "Reported Person" });
    const conversationId = await match(reporter, target, "microbiome-research");
    const message = await target.say(conversationId, "<b>rude message</b>");
    await reporter.post("/safety/reports", { targetUserId: target.id, conversationId, messageId: message.id, reason: "harassment", note: "Please look", evidence: await evidenceNear(reporter, conversationId, message.id) });

    const queue = await (await fetch(`${BASE}/admin/reports`)).text();
    expect(queue).toContain("Reported Person");
    expect(queue).toContain("&lt;b&gt;rude message&lt;/b&gt;");
    expect(queue).not.toContain("<b>rude message</b>");

    const reportId = /Reported Person[^]*?\/admin\/reports\/([0-9a-f-]+)"/.exec(queue)?.[1];
    expect(reportId).toBeTruthy();
    const ban = await adminPost(`/admin/reports/${reportId}`, { action: "banned", confirm: "yes" });
    expect(ban.status).toBe(302);
    expect(await status(target.get("/me"))).toBe(401);

    expect(await status(new Client(BASE).signIn(target.email))).toBe(403);
  });

  it("rejects a cross-site admin form post", async () => {
    const response = await fetch(`${BASE}/admin/topics/poetry`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example" },
      body: new URLSearchParams({ action: "rejected" }),
    });
    expect(response.status).toBe(403);
  });
});

async function adminPost(path: string, fields: Record<string, string>) {
  return fetch(`${BASE}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: BASE },
    body: new URLSearchParams(fields),
  });
}

const adminPage = async (path: string) => (await fetch(`${BASE}${path}`)).text();

/** The id of the open report about this person, read from the page the way a moderator would see it. */
async function openReportId(name: string): Promise<string> {
  const queue = await adminPage("/admin/reports");
  const article = queue.split("<article>").find((part) => part.includes(name));
  const id = article && /action="\/admin\/reports\/([0-9a-f-]+)"/.exec(article)?.[1];
  if (!id) throw new Error(`No open report about ${name}`);
  return id;
}

describe("moderation", () => {
  it("alerts the admin about a report, flags urgent ones, and keeps private details out of the email", async () => {
    const before = sesRequests("admin@example.test").length;
    const reporter = await person("toronto");
    const target = await person("toronto", { displayName: "Secret Name" });
    await reporter.post("/safety/reports", { targetUserId: target.id, reason: "safety", note: "private note text" });
    const alerts = await waitFor(async () => sesRequests("admin@example.test"), (rows) => rows.length > before, "report alert");
    const alert = alerts[alerts.length - 1]!;
    expect(alert.body.Content.Simple.Subject.Data).toBe("[Urgent] New Babillard report: Feels unsafe");
    const content = JSON.stringify(alert.body.Content);
    expect(content).toContain("/admin/reports");
    expect(content).not.toContain("Secret Name");
    expect(content).not.toContain("private note text");
    await adminPost(`/admin/reports/${await openReportId("Secret Name")}`, { action: "resolved" });
  });

  it("does not mark ordinary reports urgent", async () => {
    const before = sesRequests("admin@example.test").length;
    const reporter = await person("toronto");
    const target = await person("toronto", { displayName: "Spammy Person" });
    await reporter.post("/safety/reports", { targetUserId: target.id, reason: "spam" });
    const alerts = await waitFor(async () => sesRequests("admin@example.test"), (rows) => rows.length > before, "report alert");
    expect(alerts[alerts.length - 1]!.body.Content.Simple.Subject.Data).toBe("New Babillard report: Spam");
    await adminPost(`/admin/reports/${await openReportId("Spammy Person")}`, { action: "resolved" });
  });

  it("limits how many reports one person can file in a day", async () => {
    const reporter = await person("toronto");
    const target = await person("toronto", { displayName: "Often Reported" });
    for (let i = 0; i < 10; i += 1) await reporter.post("/safety/reports", { targetUserId: target.id, reason: "other" });
    expect(await status(reporter.post("/safety/reports", { targetUserId: target.id, reason: "other" }))).toBe(429);
    for (let i = 0; i < 10; i += 1) await adminPost(`/admin/reports/${await openReportId("Often Reported")}`, { action: "resolved" });
  });

  it("emails a warning, then closes the report as warned", async () => {
    const reporter = await person("toronto");
    const target = await createPerson(BASE, "warn-me@example.test", { displayName: "Warned Person", cityId: "toronto" });
    const conversationId = await match(reporter, target, "literary-theory");
    await reporter.post("/safety/reports", { targetUserId: target.id, conversationId, reason: "harassment" });
    const response = await adminPost(`/admin/reports/${await openReportId("Warned Person")}`, { action: "warned" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/admin/reports");
    const [warning] = sesRequests("warn-me@example.test");
    expect(warning?.body.Content.Simple.Subject.Data).toBe("A note about your conduct on Babillard");
    // In a one-on-one chat, a push that opened the reported chat would name the reporter.
    const [push] = await waitFor(
      async () => pushLog().filter((row) => row.userIds.includes(target.id) && row.title === "A note about your conduct"),
      (rows) => rows.length > 0,
      "the warning push",
    );
    expect(push?.data).toEqual({});
    expect(await adminPage("/admin/reports")).not.toContain("Warned Person");
    expect(await adminPage(`/admin/users/${target.id}`)).toContain("warned");
  });

  it("keeps the report open and says so when the warning can't be sent", async () => {
    const reporter = await person("toronto");
    const target = await createPerson(BASE, "ses-reject-warn@example.test", { displayName: "Undeliverable Person", cityId: "toronto" });
    await reporter.post("/safety/reports", { targetUserId: target.id, reason: "harassment" });
    const response = await adminPost(`/admin/reports/${await openReportId("Undeliverable Person")}`, { action: "warned" });
    expect(response.headers.get("location")).toBe("/admin/reports?error=warning_failed");
    const queue = await adminPage("/admin/reports?error=warning_failed");
    expect(queue).toContain("the report is still open");
    expect(queue).toContain("Undeliverable Person");
    await adminPost(`/admin/reports/${await openReportId("Undeliverable Person")}`, { action: "resolved" });
  });

  it("shows who reported, earlier reports, and the messages around the reported one, escaped", async () => {
    const reporter = await person("toronto", { displayName: "Careful Reporter" });
    const target = await person("toronto", { displayName: "Context Person" });
    const conversationId = await match(reporter, target, "statistics-and-causal-inference");
    for (let i = 1; i <= 7; i += 1) await target.say(conversationId, `before ${i}`);
    const message = await target.say(conversationId, "<b>the bad message</b>");
    await reporter.say(conversationId, "after it");

    await reporter.post("/safety/reports", { targetUserId: target.id, reason: "spam" });
    await adminPost(`/admin/reports/${await openReportId("Context Person")}`, { action: "resolved" });
    await reporter.post("/safety/reports", { targetUserId: target.id, conversationId, messageId: message.id, reason: "harassment", evidence: await evidenceNear(reporter, conversationId, message.id) });

    const queue = await adminPage("/admin/reports");
    const article = queue.split("<article>").find((part) => part.includes("Context Person"))!;
    expect(article).toContain("Careful Reporter");
    expect(article).toContain("1 earlier report");
    expect(article).toContain("filed 2 reports");
    expect(article).toContain('class="reported"');
    expect(article).toContain("&lt;b&gt;the bad message&lt;/b&gt;");
    expect(article).not.toContain("<b>the bad message</b>");
    expect(article).toContain("after it");
    expect(article).toContain("before 7");
    expect(article).toContain("before 3");
    expect(article).not.toContain("before 2");
    await adminPost(`/admin/reports/${await openReportId("Context Person")}`, { action: "resolved" });
  });

  it("only shows moderators text that matches what was stored", async () => {
    const reporter = await person("toronto");
    const target = await person("toronto", { displayName: "Framed Person" });
    const conversationId = await match(reporter, target, "statistics-and-causal-inference");
    const real = await target.say(conversationId, "what they really said");
    const otherKey = (await target.say(conversationId, "a different message"), (await reporter.read(conversationId)).at(-1).contentKey);
    await reporter.post("/safety/reports", { targetUserId: target.id, conversationId, messageId: real.id, reason: "spam", evidence: [{ messageId: real.id, contentKey: otherKey }] });
    const article = (await adminPage("/admin/reports")).split("<article>").find((part) => part.includes("Framed Person"))!;
    expect(article).not.toContain("what they really said");
    expect(article).not.toContain("a different message");
    await adminPost(`/admin/reports/${await openReportId("Framed Person")}`, { action: "resolved" });

    const outsider = await person("toronto");
    expect(await status(outsider.post("/safety/reports", { targetUserId: target.id, conversationId, messageId: real.id, reason: "spam", evidence: [{ messageId: real.id, contentKey: otherKey }] }))).toBe(404);
  });

  it("puts urgent reports first", async () => {
    const reporter = await person("toronto");
    const urgent = await person("toronto", { displayName: "Urgent Target" });
    const ordinary = await person("toronto", { displayName: "Ordinary Target" });
    await reporter.post("/safety/reports", { targetUserId: urgent.id, reason: "underage" });
    await reporter.post("/safety/reports", { targetUserId: ordinary.id, reason: "spam" });
    const queue = await adminPage("/admin/reports");
    expect(queue.indexOf("Urgent Target")).toBeLessThan(queue.indexOf("Ordinary Target"));
    await adminPost(`/admin/reports/${await openReportId("Urgent Target")}`, { action: "resolved" });
    await adminPost(`/admin/reports/${await openReportId("Ordinary Target")}`, { action: "resolved" });
  });

  it("asks before banning from a report, and only bans once confirmed", async () => {
    const reporter = await person("toronto");
    const target = await person("toronto", { displayName: "Maybe Banned" });
    await reporter.post("/safety/reports", { targetUserId: target.id, reason: "spam" });
    const id = await openReportId("Maybe Banned");

    const unconfirmed = await adminPost(`/admin/reports/${id}`, { action: "banned" });
    expect(await unconfirmed.text()).toContain("Yes, ban Maybe Banned");
    expect((await target.get("/me")).id).toBe(target.id);
    expect(await adminPage("/admin/reports")).toContain("Maybe Banned");

    await adminPost(`/admin/reports/${id}`, { action: "banned", confirm: "yes" });
    expect(await status(target.get("/me"))).toBe(401);
    expect(await adminPage("/admin/reports")).not.toContain("Maybe Banned");
  });

  it("undoes a ban, so the person can sign back in", async () => {
    const target = await createPerson(BASE, "unban-me@example.test", { displayName: "Unbanned Person", cityId: "toronto" });
    expect((await adminPost(`/admin/users/${target.id}/ban`, {})).status).toBe(200);
    expect((await target.get("/me")).id).toBe(target.id);

    await adminPost(`/admin/users/${target.id}/ban`, { confirm: "yes" });
    expect(await status(target.get("/me"))).toBe(401);
    expect(await status(new Client(BASE).signIn("unban-me@example.test"))).toBe(403);
    expect(await adminPage(`/admin/users/${target.id}`)).toContain("Unban");

    await adminPost(`/admin/users/${target.id}/unban`, {});
    const back = await new Client(BASE).signIn("unban-me@example.test");
    expect(back.id).toBe(target.id);
    expect((await back.get("/me")).profile.displayName).toBe("Unbanned Person");
  });

  it("does not bring back a deleted account through unban", async () => {
    const target = await person("toronto");
    await target.delete("/me");
    await adminPost(`/admin/users/${target.id}/unban`, {});
    expect(await adminPage(`/admin/users/${target.id}`)).toContain("deleted");
  });

  it("finds people by name or email, treats wildcards literally, and escapes what it shows", async () => {
    const target = await createPerson(BASE, "findable-person@example.test", { displayName: "<i>Zebra</i> Findable", cityId: "toronto" });
    const byName = await adminPage("/admin/users?q=zebra");
    expect(byName).toContain("findable-person@example.test");
    expect(byName).toContain("&lt;i&gt;Zebra&lt;/i&gt;");
    expect(byName).not.toContain("<i>Zebra</i>");
    expect(await adminPage("/admin/users?q=FINDABLE-person")).toContain(target.id);
    expect(await adminPage("/admin/users?q=nobody-has-this-name")).toContain("Nobody found");
    const injected = await adminPage(`/admin/users?q=${encodeURIComponent('"><script>x</script>')}`);
    expect(injected).not.toContain("<script>x");
  });

  it("records who did what in the history", async () => {
    const reporter = await person("toronto");
    const target = await person("toronto", { displayName: "History Person" });
    await reporter.post("/safety/reports", { targetUserId: target.id, reason: "spam" });
    await adminPost(`/admin/reports/${await openReportId("History Person")}`, { action: "resolved" });
    await adminPost(`/admin/users/${target.id}/ban`, { confirm: "yes" });
    await adminPost(`/admin/users/${target.id}/unban`, {});
    const history = await adminPage("/admin/history");
    expect(history).toContain("local development");
    expect(history).toContain("resolved");
    expect(history).toContain("unbanned");
    expect(history).toContain(`/admin/users/${target.id}`);
  });

  it("drops push tickets too old to have a receipt, and keeps ones whose receipt isn't ready", async () => {
    const day = 24 * 60 * 60 * 1000;
    d1(`INSERT INTO push_tickets (id, token, created_at) VALUES ('ticket-stale', 'ExponentPushToken[stale]', ${Date.now() - 2 * day}), ('ticket-fresh', 'ExponentPushToken[fresh]', ${Date.now()})`);
    await sweep();
    const left = d1Rows<{ id: string }>("SELECT id FROM push_tickets WHERE id LIKE 'ticket-%' ORDER BY id").map((row) => row.id);
    d1("DELETE FROM push_tickets WHERE id LIKE 'ticket-%'");
    expect(left).toEqual(["ticket-fresh"]);
  });

  it("removes closed reports and moderation history after two years, and keeps open reports", async () => {
    const reporter = await person("toronto");
    const closed = await person("toronto", { displayName: "Old Closed Case" });
    const open = await person("toronto", { displayName: "Old Open Case" });
    await reporter.post("/safety/reports", { targetUserId: closed.id, reason: "spam" });
    await reporter.post("/safety/reports", { targetUserId: open.id, reason: "spam" });
    await adminPost(`/admin/reports/${await openReportId("Old Closed Case")}`, { action: "resolved" });
    expect(await adminPage("/admin/history")).toContain("Reason: spam");

    const threeYearsAgo = Date.now() - 3 * 365 * 24 * 60 * 60 * 1000;
    execFileSync(
      join(apiDir, "../../node_modules/.bin/wrangler"),
      ["d1", "execute", "babillard", "--local", "--persist-to", DEV_DB, "--command", `UPDATE reports SET created_at = ${threeYearsAgo}, resolved_at = CASE WHEN resolved_at IS NULL THEN NULL ELSE ${threeYearsAgo} END WHERE target_user_id IN ('${closed.id}', '${open.id}'); UPDATE moderation_log SET created_at = ${threeYearsAgo} WHERE detail LIKE '%Reason: spam%';`],
      { cwd: apiDir, stdio: "pipe", env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" } },
    );
    await sweep();

    expect(await adminPage(`/admin/users/${closed.id}`)).not.toContain("Reason: spam");
    expect((await adminPage("/admin/reports"))).toContain("Old Open Case");
    expect((await adminPage("/admin/history"))).not.toContain("Reason: spam");
  }, 60_000);

  it("warns about, then deletes, an account unused for two years, unless its owner comes back", async () => {
    const wrangler = (command: string) =>
      execFileSync(join(apiDir, "../../node_modules/.bin/wrangler"), ["d1", "execute", "babillard", "--local", "--persist-to", DEV_DB, "--command", command], { cwd: apiDir, stdio: "pipe", env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" } });
    const day = 24 * 60 * 60 * 1000;
    const longAgo = Date.now() - 800 * day;
    const leaving = await person("toronto", { displayName: "Long Gone" });
    const returning = await person("toronto", { displayName: "Came Back" });
    wrangler(`UPDATE users SET last_active_at = ${longAgo}, created_at = ${longAgo} WHERE id IN ('${leaving.id}', '${returning.id}')`);
    await sweep();
    expect(await adminPage(`/admin/users/${leaving.id}`)).toContain("Long Gone");

    wrangler(`UPDATE users SET inactivity_warned_at = ${Date.now() - 31 * day}, last_active_at = ${longAgo} WHERE id IN ('${leaving.id}', '${returning.id}')`);
    await returning.get("/me");
    await sleep(300);
    await sweep();
    expect(await status(leaving.get("/me"))).toBe(401);
    expect(await adminPage(`/admin/users/${leaving.id}`)).toContain("deleted");
    expect((await returning.get("/me")).profile.displayName).toBe("Came Back");
  }, 90_000);

  it("lets a moderator remove one photo without touching the rest of the account", async () => {
    const target = await person("toronto", { displayName: "Photo Person" });
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const upload = await fetch(`${BASE}/me/avatar`, { method: "PUT", headers: { authorization: `Bearer ${target.token}`, "content-type": "image/png" }, body: png });
    expect(upload.status).toBe(200);
    const avatarUrl = (await target.get("/me")).profile.avatarUrl;
    expect((await fetch(avatarUrl)).status).toBe(200);
    expect(await adminPage(`/admin/users/${target.id}`)).toContain("Remove photo");

    await adminPost(`/admin/users/${target.id}/remove-photo`, {});
    const me = await target.get("/me");
    expect(me.profile.avatarUrl).toBeNull();
    expect(me.profile.displayName).toBe("Photo Person");
    expect((await fetch(avatarUrl)).status).toBe(404);
    expect(await adminPage("/admin/history")).toContain("removed photo");
  });

  it("rejects cross-site posts to the new actions", async () => {
    const target = await person("toronto");
    for (const path of [`/admin/users/${target.id}/ban`, `/admin/users/${target.id}/unban`]) {
      const response = await fetch(`${BASE}${path}`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example" },
        body: new URLSearchParams({ confirm: "yes" }),
      });
      expect(response.status).toBe(403);
    }
    expect((await target.get("/me")).id).toBe(target.id);
  });
});

describe("submitted topics", () => {
  it("shows only to the submitter until approved, then counts their swipe", async () => {
    const submitter = await person("san-francisco", { fields: ["law"] });
    const { id } = await submitter.post("/deck/topics", { kind: "question", title: "Should jury duty be paid at a living wage?", blurb: "<i>Fair pay.</i>", fieldTags: ["law"] });
    const other = await person("san-francisco", { fields: ["law"] });

    expect((await submitter.get("/deck/topics")).find((card: any) => card.id === id)?.pending).toBe(true);
    expect(await status(other.post(`/deck/topics/${id}/swipe`, { direction: "right" }))).toBe(404);

    const reviewPage = await (await fetch(`${BASE}/admin/topics`)).text();
    expect(reviewPage).toContain("Should jury duty");
    expect(reviewPage).toContain("&lt;i&gt;Fair pay.");

    await submitter.post(`/deck/topics/${id}/swipe`, { direction: "right", stance: "for" });
    const approve = await fetch(`${BASE}/admin/topics/${id}`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: BASE },
      body: new URLSearchParams({ action: "approved" }),
    });
    expect(approve.status).toBe(302);

    const card = (await other.get("/deck/topics")).find((entry: any) => entry.id === id);
    expect(card?.pending).toBe(false);
    // Approval keeps a suggestion in the city it came from.
    expect(await status((await person("toronto", { fields: ["law"] })).post(`/deck/topics/${id}/swipe`, { direction: "right" }))).toBe(404);

    const joiners = await Promise.all(Array.from({ length: 3 }, () => person("san-francisco")));
    const results = [];
    for (const client of joiners) results.push(await client.post(`/deck/topics/${id}/swipe`, { direction: "right", stance: "against" }));
    const groupId = results[2].groupConversationId;
    expect(groupId).toBeTruthy();
    expect((await submitter.get(`/conversations/${groupId}`)).members).toHaveLength(4);
  });

  it("offers clearer wording, and says so when the AI doesn't answer", async () => {
    const client = await person("toronto");
    const suggestion = await client.post("/deck/topics/wording", { kind: "question", title: "jury duty pay??", blurb: "" });
    expect(suggestion).toEqual({ title: "Clearer: jury duty pay??", blurb: "A tidier line." });
    expect(await status(client.post("/deck/topics/wording", { kind: "question", title: "fail-ai please", blurb: "" }))).toBe(503);
    expect(await status(client.post("/deck/topics/wording", { kind: "question", title: "bad-ai please", blurb: "" }))).toBe(503);
    // An Anthropic key is set on this server too. Workers AI is selected, so nothing may reach Anthropic, not even after a failure.
    expect(anthropicTitles().filter((title) => ["jury duty pay??", "fail-ai please", "bad-ai please"].includes(title))).toEqual([]);
  });

  it("asks Claude instead when Anthropic is the selected provider, with no fallback", async () => {
    const now = Date.now();
    const token = randomBytes(16).toString("hex");
    d1(
      `INSERT INTO users (id, email, dob, city_id, status, onboarded_at, terms_version, terms_accepted_at, last_active_at, created_at) VALUES ('claude_user', 'claude@example.test', '1995-01-01', 'toronto', 'active', ${now}, '${LEGAL_VERSION}', ${now}, ${now}, ${now}); ` +
        `INSERT INTO profiles (user_id, display_name, role, fields, looking_for) VALUES ('claude_user', 'Claude tester', 'grad', '["law"]', '["learning"]'); ` +
        `INSERT INTO sessions (id, user_id, expires_at) VALUES ('${createHash("sha256").update(token).digest("hex")}', 'claude_user', ${now + 86_400_000})`,
      PROD_DB,
    );
    const ask = (title: string) => fetch(`${PROD}/deck/topics/wording`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ kind: "question", title, blurb: "" }) });
    expect(await (await ask("condo fees??")).json()).toEqual({ title: "Claude: condo fees??", blurb: "A tidier line." });
    expect((await ask("fail-ai condo")).status).toBe(503);
    expect(anthropicTitles()).toContain("condo fees??");
    expect(readFileSync(join(apiDir, ".wrangler/e2e/prod.log"), "utf8")).not.toContain("fake_ai_asked");
    expect(readFileSync(join(apiDir, ".wrangler/e2e/dev.log"), "utf8")).toContain("fake_ai_asked");
  });

  it("drafts French and a place for the moderator, and approval widens the topic", async () => {
    const submitter = await person("toronto", { fields: ["law"] });
    const { id } = await submitter.post("/deck/topics", { kind: "question", title: "Should provinces fund legal aid properly?", fieldTags: ["law"] });
    const plain = await (await fetch(`${BASE}/admin/topics`)).text();
    expect(plain).toContain(`draft=${id}`);
    expect(plain).toContain("Only Toronto");

    const drafted = await (await fetch(`${BASE}/admin/topics?draft=${id}`)).text();
    expect(drafted).toContain("Plus clair: Should provinces fund legal aid properly?");
    // The draft arrives with French-from-France spacing, and is tidied to Canadian usage.
    expect(drafted).toContain("Première amorce?");
    expect(drafted).not.toContain(" ?");
    expect(drafted).toContain("Suggested place: All of Canada");

    const approve = await fetch(`${BASE}/admin/topics/${id}`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: BASE },
      body: new URLSearchParams({ action: "approved", title: "Should provinces fund legal aid properly?", fieldTags: "law", openers: "Have you needed a lawyer?", frTitle: "Les provinces devraient-elles mieux financer l'aide juridique?", frBlurb: "", frOpeners: "Avez-vous déjà eu besoin d'un avocat?", place: "CA" }),
    });
    expect(approve.status).toBe(302);
    const swipe = (client: any) => status(client.post(`/deck/topics/${id}/swipe`, { direction: "left" }));
    expect(await swipe(await person("montreal-10-ca"))).toBe(200);
    expect(await swipe(await person("london"))).toBe(404);
  });

  it("always puts someone's own suggestion in the first page, even with many ranked above it", async () => {
    const client = await person("san-francisco", { fields: ["economics", "politics", "law", "history", "philosophy", "sociology", "psychology", "medicine"] });
    const { id } = await client.post("/deck/topics", { kind: "interest", title: "A very niche corner of chemistry", fieldTags: ["chemistry"] });
    for (let i = 0; i < 5; i += 1) {
      const cards = await client.get("/deck/topics");
      expect(cards).toHaveLength(20);
      expect(cards[0].id).toBe(id);
      expect(cards[0].pending).toBe(true);
    }
  });

  it("lets a moderator edit a suggestion and set its openers before approving", async () => {
    const submitter = await person("new-york");
    const { id } = await submitter.post("/deck/topics", { kind: "interest", title: "Birdwatchng in citys", fieldTags: ["biology"] });
    const reviewPage = await adminPage("/admin/topics");
    expect(reviewPage).toContain("What got you interested in Birdwatchng in citys?");

    expect((await adminPost(`/admin/topics/${id}`, { action: "approved", title: "Birdwatching in cities", blurb: "Urban species", kind: "interest", fieldTags: "environment", openers: "" })).headers.get("location")).toBe("/admin/topics?error=invalid");

    await adminPost(`/admin/topics/${id}`, { action: "approved", title: "Birdwatching in cities", blurb: "Urban species", kind: "interest", fieldTags: "environment", openers: "Seen anything good lately?\nWhere do you go?" });
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, id);
    const detail = await a.get(`/conversations/${conversationId}`);
    expect(detail.topic.title).toBe("Birdwatching in cities");
    expect(detail.suggestedOpeners).toEqual(["Seen anything good lately?", "Where do you go?"]);
    const history = await adminPage("/admin/history");
    expect(history).toContain("Birdwatching in cities (edited title, blurb, fields)");
  });

  it("limits submissions per day", async () => {
    const client = await person("san-francisco");
    for (let i = 0; i < 5; i += 1) await client.post("/deck/topics", { kind: "interest", title: `Topic number ${i}`, fieldTags: ["art"] });
    expect(await status(client.post("/deck/topics", { kind: "interest", title: "One too many", fieldTags: ["art"] }))).toBe(429);
  });
});

describe("profile and account", () => {
  // Smallest valid JPEG header, enough to pass the signature check.
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);

  async function upload(client: Client, body: Uint8Array<ArrayBuffer>) {
    return fetch(`${BASE}/me/avatar`, { method: "PUT", headers: { authorization: `Bearer ${client.token}`, "content-type": "application/octet-stream" }, body });
  }

  it("uploads and serves an avatar, and refuses things that aren't images", async () => {
    const client = await person("london");
    const response = await upload(client, jpeg);
    expect(response.status).toBe(200);
    const { avatarUrl } = (await response.json()) as { avatarUrl: string };
    const image = await fetch(avatarUrl);
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/jpeg");
    expect((await upload(client, new TextEncoder().encode("<svg onload=alert(1)>"))).status).toBe(415);
    expect((await upload(client, new Uint8Array(3 * 1024 * 1024))).status).toBe(413);
  });

  it("updates a profile", async () => {
    const client = await person("london");
    const updated = await client.put("/me/profile", { displayName: "Renamed", bio: "New bio", role: "researcher", fields: ["art"], lookingFor: ["friends"] });
    expect(updated.profile.displayName).toBe("Renamed");
  });

  it("stores and removes a push token", async () => {
    const client = await person("london");
    const token = { token: "ExponentPushToken[abc123def456]", platform: "android" };
    await client.post("/me/push-token", token);
    await client.request("DELETE", "/me/push-token", token);
  });

  it("deletes an account and everything it said", async () => {
    const a = await person("new-york");
    const b = await person("new-york");
    const conversationId = await match(a, b, "aging-and-longevity-science");
    await a.say(conversationId, "delete me");

    const group = await Promise.all(Array.from({ length: 3 }, () => person("new-york")));
    let groupId: string | null = null;
    for (const client of [a, ...group]) groupId = (await client.post("/deck/topics/nutrition-science/swipe", { direction: "right" })).groupConversationId ?? groupId;
    await a.say(groupId!, "delete me too");
    expect((await group[0]!.read(groupId!)).some((m: any) => m.body === "delete me too")).toBe(true);

    await a.delete("/me");
    expect(await status(a.get("/me"))).toBe(401);
    expect((await b.get("/conversations")).map((row: any) => row.id)).not.toContain(conversationId);

    const remaining = await group[0]!.read(groupId!);
    expect(remaining.some((m: any) => m.body === "delete me too")).toBe(false);
    expect((await group[0]!.get(`/conversations/${groupId}`)).members).toHaveLength(3);
    const inbox = (await group[0]!.get("/conversations")).find((row: any) => row.id === groupId);
    expect(inbox.lastMessagePreview).toBeNull();

    // App messages named them too, and those stay for the people still in the chat.
    const vanishing = await person("new-york", { displayName: "Vanishing" });
    const stayers = await Promise.all(Array.from({ length: 3 }, () => person("new-york")));
    let chat: string | null = null;
    for (const client of [vanishing, ...stayers]) chat = (await client.post("/deck/topics/nutrition-science/swipe", { direction: "right" })).groupConversationId ?? chat;
    await vanishing.post(`/meetups?conversationId=${chat}`, { startsAt: Date.now() + 3_600_000, endsAt: Date.now() + 7_200_000, venueKind: "cafe", venueNote: "" });
    expect((await stayers[0]!.get(`/conversations/${chat}/messages`)).some((m: any) => m.body.startsWith("Vanishing proposed"))).toBe(true);
    await vanishing.delete("/me");
    const left = await stayers[0]!.get(`/conversations/${chat}/messages`);
    expect(left.some((m: any) => m.body.includes("Vanishing"))).toBe(false);
    expect(left.some((m: any) => m.body.startsWith("Someone proposed a meetup"))).toBe(true);
    expect((await stayers[0]!.get("/conversations")).find((row: any) => row.id === chat).lastMessagePreview ?? "").not.toContain("Vanishing");

    // The same email can start over as a brand new person.
    const again = await new Client(BASE).signIn(a.email);
    expect(again.id).not.toBe(a.id);
    expect((await again.get("/me")).onboarded).toBe(false);
  });
});

describe("crash reports and public pages", () => {
  it("accepts a crash report without a session and shows it to moderators, grouped and escaped", async () => {
    const report = { message: "<b>TypeError</b> in deck", stack: "at Deck (deck.tsx:1)", fatal: true, platform: "android", appVersion: "0.1.0" };
    for (let i = 0; i < 2; i += 1) expect(await status(new Client(BASE).post("/client-errors", report))).toBe(200);
    const page = await adminPage("/admin/crashes");
    expect(page).toContain("&lt;b&gt;TypeError&lt;/b&gt; in deck");
    expect(page).not.toContain("<b>TypeError</b>");
    expect(page).toContain("2 times");
  });

  it("keeps an iPhone waitlist from a plain form, counts it for moderators, and tells nobody who is on it", async () => {
    const waiting = async () => Number(/<strong>(\d+)<\/strong>waiting for an iPhone version/.exec(await adminPage("/admin"))?.[1]);
    const join = (fields: Record<string, string>, base = BASE) =>
      fetch(`${base}/iphone`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) });

    for (const [path, lang, button] of [["/iphone", "en", "Join the waitlist"], ["/fr/iphone", "fr", "M'inscrire"]] as const) {
      const form = await (await fetch(`${BASE}${path}`)).text();
      expect(form).toContain(`<html lang="${lang}-CA">`);
      expect(form).toContain(`name="language" value="${lang}"`);
      expect(form).toContain(button.replace("'", "&#39;"));
    }

    const before = await waiting();
    const address = `waitlist-${Date.now()}@example.test`;
    const first = await join({ email: address, language: "fr" });
    expect(first.status).toBe(200);
    const thanks = await first.text();
    expect(thanks).toContain("Vous êtes sur la liste");
    // The same address again, in other casing, answers the same and isn't counted twice.
    const again = await join({ email: address.toUpperCase(), language: "en" });
    expect(again.status).toBe(200);
    expect(await again.text()).toContain("You&#39;re on the list");
    expect(await waiting()).toBe(before + 1);

    const invalid = await join({ email: "<b>not an address</b>", language: "en" });
    expect(invalid.status).toBe(400);
    const invalidPage = await invalid.text();
    expect(invalidPage).toContain("doesn&#39;t look like an email address");
    expect(invalidPage).toContain('aria-invalid="true"');
    expect(invalidPage).not.toContain("<b>not an address</b>");

    // A filled hidden field means a bot: it hears that it worked, and nothing is kept.
    const bot = await join({ email: `bot-${Date.now()}@example.test`, website: "https://spam.example", language: "en" });
    expect(bot.status).toBe(200);
    expect(await waiting()).toBe(before + 1);
    expect(sesRequests(address)).toHaveLength(0);

    // Production settings slow one network adding many addresses.
    const statuses: number[] = [];
    for (let i = 0; i < 7; i += 1) statuses.push((await join({ email: `waitlist-limited-${i}@example.test`, language: "en" }, PROD)).status);
    expect(statuses).toContain(429);
    expect(statuses.lastIndexOf(200)).toBeLessThan(statuses.indexOf(429));
  });

  it("links the iPhone waitlist from the invite and topic pages", async () => {
    expect(await (await fetch(`${BASE}/invite`)).text()).toContain('href="/iphone"');
    expect(await (await fetch(`${BASE}/invite`, { headers: { "accept-language": "fr" } })).text()).toContain('href="/fr/iphone"');
  });

  it("publishes the policy, terms, and safety page in English and French, and escapes nothing into markup", async () => {
    for (const [path, title, lang] of [["/privacy", "Privacy policy", "en"], ["/terms", "Terms of use", "en"], ["/safety", "Safety standards", "en"], ["/confidentialite", "Politique de confidentialité", "fr"], ["/conditions", "Conditions d'utilisation", "fr"], ["/securite", "Normes de sécurité", "fr"]] as const) {
      const response = await fetch(`${BASE}${path}`);
      expect(response.status).toBe(200);
      const page = await response.text();
      expect(page).toContain(`<html lang="${lang}-CA">`);
      expect(page).toContain(`<h1>${title}</h1>`);
      expect(page).not.toContain("**");
      expect(page).not.toContain("[contact address]");
    }
    expect(await (await fetch(`${BASE}/terms`)).text()).toContain("<strong>If you live in Quebec");
  });

  it("serves French to people whose phone is in French, and records it for push", async () => {
    const french = await person("new-york", { displayName: "Camille" });
    const other = await person("new-york", { displayName: "Robin" });
    const frenchGet = async (path: string) => (await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${french.token}`, "accept-language": "fr-CA" } })).json() as Promise<any>;

    const deck = await frenchGet("/deck/topics");
    expect(deck.some((card: any) => card.id === "behavioral-economics" || card.title.startsWith("Faut-il"))).toBe(true);
    const englishDeck = await other.get("/deck/topics");
    const shared = englishDeck.find((card: any) => deck.some((row: any) => row.id === card.id))!;
    expect(deck.find((row: any) => row.id === shared.id).title).not.toBe(shared.title);

    const conversationId = await match(french, other, "behavioral-economics");
    const detail = await frenchGet(`/conversations/${conversationId}`);
    expect(detail.topic.title).toBe("Économie comportementale");
    expect(detail.suggestedOpeners[0]).toContain("Quel résultat classique");

    const [opener] = await french.get(`/conversations/${conversationId}/messages`);
    expect(opener.body).toMatch(/^You both want to dig into Behavioural economics\. /);
    expect(opener.bodyFr).toMatch(/^Vous partagez l'envie d'explorer Économie comportementale\. /);
    const inbox = await frenchGet("/conversations");
    expect(inbox.find((row: any) => row.id === conversationId).lastMessagePreview).toMatch(/^Vous partagez/);
    expect((await other.get("/conversations")).find((row: any) => row.id === conversationId).lastMessagePreview).toMatch(/^You both/);

    const invite = await (await fetch(`${BASE}/invite`, { headers: { "accept-language": "fr" } })).text();
    expect(invite).toContain("Obtenir l&#39;application Android");
    expect(await (await fetch(`${BASE}/t/behavioral-economics`, { headers: { "accept-language": "fr" } })).text()).toContain("Économie comportementale");
  });

  it("shows a city's lean only once enough people answered and they disagree, and counts meetups held from five", async () => {
    const topic = "should-zoos-exist";
    const answer = async (stance: string) => (await person("boston")).post(`/deck/topics/${topic}/swipe`, { direction: "right", stance });
    // Asks a brand new person, passing on cards until this topic comes up.
    const cardForNewPerson = async () => {
      const viewer = await person("boston");
      for (let page = 0; page < 15; page += 1) {
        const cards = await viewer.get("/deck/topics");
        const card = cards.find((row: any) => row.id === topic);
        if (card) return card;
        for (const row of cards) await viewer.post(`/deck/topics/${row.id}/swipe`, { direction: "left" });
      }
      throw new Error("topic never came up");
    };

    for (let i = 0; i < 10; i += 1) await answer("for");
    expect((await cardForNewPerson()).lean).toBeNull();
    await answer("against");
    const card = await cardForNewPerson();
    expect(card.lean).toEqual({ for: 91, against: 9, unsure: 0 });
    expect(card.meetupsHeld).toBeNull();

    const held: { client: Client; id: string }[] = [];
    for (let i = 0; i < 5; i += 1) {
      const [a, b] = [await person("new-york"), await person("new-york")];
      const chat = await match(a, b, topic);
      const soon = Date.now();
      const meetup = await a.post(`/meetups?conversationId=${chat}`, { startsAt: soon + 500, endsAt: soon + 1000, venueKind: "cafe", venueNote: "" });
      await b.post(`/meetups/${meetup.id}/respond`, { response: "yes" });
      held.push({ client: a, id: meetup.id });
    }
    await sleep(2000);
    await sweep();
    for (const { client, id } of held) await client.post(`/meetups/${id}/did-meet`, { didMeet: true });
    expect((await cardForNewPerson()).meetupsHeld).toBe(5);
  }, 120_000);

  it("collects meetup outcomes from people who met, shows totals from five answers, and publishes only approved takeaways", async () => {
    const topic = "democratic-backsliding";
    const cardForNewPerson = async () => {
      const viewer = await person("boston");
      for (let page = 0; page < 15; page += 1) {
        const cards = await viewer.get("/deck/topics");
        const card = cards.find((row: any) => row.id === topic);
        if (card) return card;
        for (const row of cards) await viewer.post(`/deck/topics/${row.id}/swipe`, { direction: "left" });
      }
      throw new Error("topic never came up");
    };
    const meetups: { a: Client; b: Client; id: string }[] = [];
    for (let i = 0; i < 3; i += 1) {
      const [a, b] = [await person("new-york"), await person("new-york")];
      const chat = await match(a, b, topic);
      const soon = Date.now();
      const meetup = await a.post(`/meetups?conversationId=${chat}`, { startsAt: soon + 500, endsAt: soon + 1000, venueKind: "cafe", venueNote: "" });
      await b.post(`/meetups/${meetup.id}/respond`, { response: "yes" });
      meetups.push({ a, b, id: meetup.id });
    }
    await sleep(2000);
    await sweep();

    const [first, second, third] = meetups as [(typeof meetups)[0], (typeof meetups)[0], (typeof meetups)[0]];
    const answer = (mindChanged: string, endedUp: string, meetAgain: string, takeaway = "") => ({ mindChanged, endedUp, meetAgain, takeaway });
    // Nobody can answer before saying the meetup happened, or after saying it didn't.
    expect(await status(first.a.post(`/meetups/${first.id}/outcome`, answer("mine", "agreed", "yes")))).toBe(409);
    await first.a.post(`/meetups/${first.id}/did-meet`, { didMeet: false });
    expect(await status(first.a.post(`/meetups/${first.id}/outcome`, answer("mine", "agreed", "yes")))).toBe(409);

    const takeaway = "<b>Term limits</b> mattered less than we thought";
    const answers: [Client, string, ReturnType<typeof answer>][] = [
      [first.a, first.id, answer("mine", "agreed", "yes", takeaway)],
      [first.b, first.id, answer("other", "split", "yes")],
      [second.a, second.id, answer("no", "split", "maybe")],
      [second.b, second.id, answer("no", "disagreed", "yes")],
    ];
    for (const [client, id, body] of answers) {
      await client.post(`/meetups/${id}/did-meet`, { didMeet: true });
      await client.post(`/meetups/${id}/outcome`, body);
    }
    expect((await first.a.get(`/meetups/${first.id}`)).myOutcome).toEqual({ mindChanged: "mine", endedUp: "agreed", meetAgain: "yes", takeaway });
    expect((await cardForNewPerson()).outcomes).toBeNull();

    await third.a.post(`/meetups/${third.id}/did-meet`, { didMeet: true });
    await third.a.post(`/meetups/${third.id}/outcome`, answer("no", "split", "no"));
    expect((await cardForNewPerson()).outcomes).toEqual({ answers: 5, mindChanged: 40, agreed: 20, split: 60, disagreed: 20, meetAgain: 60 });

    // The takeaway waits for a moderator, and the public page shows it escaped and without a name.
    const topicPage = async () => (await fetch(`${BASE}/t/${topic}`)).text();
    expect(await topicPage()).not.toContain("Term limits");
    expect(await topicPage()).toContain("40% saw someone change their mind");
    const queue = await adminPage("/admin/takeaways");
    expect(queue).toContain("&lt;b&gt;Term limits&lt;/b&gt;");
    expect(await adminPage("/admin")).toMatch(/<a href="\/admin\/takeaways">\d+ takeaways? awaiting review<\/a>/);
    expect((await adminPost(`/admin/takeaways/${first.id}/${first.a.id}`, { action: "approved" })).status).toBe(302);
    const published = await topicPage();
    expect(published).toContain("&lt;b&gt;Term limits&lt;/b&gt; mattered less than we thought");
    expect(published).not.toContain("<b>Term limits");
    expect(await adminPage("/admin/history")).toContain("takeaway");

    // Changing answers keeps an approved line, but an edited line goes back to the queue.
    await first.a.post(`/meetups/${first.id}/outcome`, answer("mine", "split", "yes", takeaway));
    expect(await topicPage()).toContain("Term limits");
    await first.a.post(`/meetups/${first.id}/outcome`, answer("mine", "split", "yes", "Edited line"));
    expect(await topicPage()).not.toContain("Term limits");
    expect(await adminPage("/admin/takeaways")).toContain("Edited line");

    // Someone who later says it didn't happen no longer counts.
    await third.a.post(`/meetups/${third.id}/did-meet`, { didMeet: false });
    expect((await cardForNewPerson()).outcomes).toBeNull();
  }, 120_000);

  it("filters the deck by field group", async () => {
    const viewer = await person("toronto");
    const arts = await viewer.get("/deck/topics?group=arts");
    expect(arts.length).toBeGreaterThan(0);
    expect(arts.every((card: any) => card.fieldTags.some((tag: string) => ["art", "music_film"].includes(tag)))).toBe(true);
    const leisure = await viewer.get("/deck/topics?group=leisure");
    expect(leisure.length).toBeGreaterThan(0);
    expect(leisure.every((card: any) => card.fieldTags.some((tag: string) => ["sports", "games", "food", "outdoors"].includes(tag)))).toBe(true);
  });

  it("rejects oversized crash reports", async () => {
    expect(await status(new Client(BASE).post("/client-errors", { message: "x".repeat(1001) }))).toBe(400);
  });

  it("sends security headers and offers the app on invite pages", async () => {
    const response = await fetch(`${BASE}/invite`);
    expect(response.headers.get("x-frame-options")).toBeTruthy();
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toContain("Get the Android app");
    expect(await (await fetch(`${BASE}/t/poetry`)).text()).toContain("Get the Android app");
    expect((await fetch(`${BASE}/download/android`)).status).toBe(404);
  });
});

describe("app updates", () => {
  it("tells the app its newest and oldest supported builds, without sign-in", async () => {
    const info = await (await fetch(`${BASE}/app/version`)).json();
    // Version 0.2.1 is Android build 201. No minimum means every build still works.
    expect(info.android).toEqual({ latest: 201, minimum: 1, url: `${BASE}/download/android` });
  });
});

describe("policy pages", () => {
  it("serves the policies in the site's frame, with tabs and a language link", async () => {
    const page = await (await fetch(`${BASE}/privacy`)).text();
    expect(page).toContain('aria-current="page"');
    expect(page).toContain('href="/confidentialite"');
    expect(page).toContain('font-family: "Bricolage"');
  });

  it("names only the AI provider in use", async () => {
    for (const path of ["/privacy", "/confidentialite"]) {
      const workersAi = await (await fetch(`${BASE}${path}`)).text();
      const claude = await (await fetch(`${PROD}${path}`)).text();
      expect(workersAi).toMatch(/AI model that helps with topics|modèle d.+IA qui aide/);
      expect(workersAi).not.toContain("Anthropic");
      expect(claude).toContain("Anthropic");
      expect(claude).not.toMatch(/AI model that helps with topics|modèle d.+IA qui aide/);
      expect(workersAi + claude).not.toContain("{{");
    }
  });
});

describe("landing page", () => {
  it("serves the landing page in both languages beside the API", async () => {
    const english = await fetch(`${BASE}/`);
    expect(english.status).toBe(200);
    expect(await english.text()).toContain("Pick a topic.");
    expect(await (await fetch(`${BASE}/fr/`)).text()).toContain('lang="fr-CA"');
    expect((await fetch(`${BASE}/healthz`)).status).toBe(200);
  });

  it("lets the landing page's inline scripts run under its policy", async () => {
    const response = await fetch(`${BASE}/`);
    const policy = response.headers.get("content-security-policy") ?? "";
    const scripts = [...(await response.text()).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]!);
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) expect(policy).toContain(`'sha256-${createHash("sha256").update(script).digest("base64")}'`);
  });
});

describe("universal links", () => {
  it("serves both association files", async () => {
    const apple = await (await fetch(`${BASE}/.well-known/apple-app-site-association`)).json();
    expect(JSON.stringify(apple)).toContain("/auth/link");
    expect((await fetch(`${BASE}/.well-known/assetlinks.json`)).status).toBe(200);
  });
});

describe("seed script", () => {
  it("produces a match and a group through the real API", () => {
    const output = execFileSync("node", ["scripts/seed-dev.ts"], { cwd: apiDir, env: { ...process.env, API_URL: BASE }, encoding: "utf8", timeout: 120_000 });
    expect(output).toContain("Seeded 30 people");
    expect(output).toContain("true");
  }, 150_000);
});

describe("the app's API client", () => {
  // Runs the real client module from the mobile app against the real Worker.
  async function loadClient() {
    process.env.EXPO_PUBLIC_API_URL = BASE;
    return import("../../mobile/src/api.ts");
  }

  it("keeps the session when an old sign-in link or wrong code is rejected", async () => {
    const client = await loadClient();
    const signedIn = await person("london");
    let signedOut = 0;
    client.setSessionToken(signedIn.token);
    client.setUnauthorizedHandler(() => {
      signedOut += 1;
    });

    const { devToken } = await new Client(BASE).post("/auth/start", { email: signedIn.email });
    await new Client(BASE).post("/auth/verify", { token: devToken });

    await expect(client.api.post("/auth/verify", { token: devToken })).rejects.toMatchObject({ status: 401, code: "invalid_or_expired" });
    await expect(client.api.post("/auth/verify", { email: signedIn.email, code: "000000" })).rejects.toMatchObject({ status: 401 });
    expect(signedOut).toBe(0);
    expect((await client.api.get<{ id: string }>("/me")).id).toBe(signedIn.id);

    client.setUnauthorizedHandler(null);
    client.setSessionToken(null);
  });

  it("ends the session when the server rejects it everywhere else", async () => {
    const client = await loadClient();
    let signedOut = 0;
    client.setSessionToken("a-session-that-does-not-exist");
    client.setUnauthorizedHandler(() => {
      signedOut += 1;
    });

    await expect(client.api.get("/me")).rejects.toMatchObject({ status: 401 });
    expect(signedOut).toBe(1);

    client.setUnauthorizedHandler(null);
    client.setSessionToken(null);
  });

  it("says plainly when the server can't be reached", async () => {
    const client = await loadClient();
    const original = globalThis.fetch;
    globalThis.fetch = () => Promise.reject(new TypeError("offline"));
    try {
      const error = await client.api.get("/me").catch((caught: unknown) => caught);
      expect(client.friendlyError(error)).toContain("Check your connection");
    } finally {
      globalThis.fetch = original;
    }
  });
});

const utcDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
const metrics = async (query = "") => (await fetch(`${BASE}/admin/metrics.json${query}`)).json();

// D1 refuses a query with more than 100 bound values, so a list bound one value per row works until it's long.
describe("lists of more than 100", () => {
  const SIZE = 110;
  let busy: Client;
  let friend: Client;

  beforeAll(async () => {
    [busy, friend] = await Promise.all([person("denver-co-us", { displayName: "Busy Person" }), person("denver-co-us")]);
    const now = Date.now();
    const people = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${SIZE - 1})`;
    // Someone in 110 group chats, each with a different person they've blocked. The first chat also has a friend in it.
    d1(
      [
        `INSERT INTO users (id, email, city_id, status, onboarded_at, last_active_at, created_at) ${people} SELECT 'many_u' || i, 'many_u' || i || '@example.test', 'denver-co-us', 'active', ${now}, ${now}, ${now} FROM n`,
        `INSERT INTO profiles (user_id, display_name, role, fields, looking_for) ${people} SELECT 'many_u' || i, 'Many ' || i || '.', 'grad', '[]', '[]' FROM n`,
        `INSERT INTO conversations (id, kind, topic_id, locality_id, created_at) ${people} SELECT 'many_c' || i, 'group', 'existentialism', 'denver-co-us', ${now} + i FROM n`,
        `INSERT INTO conversation_members (conversation_id, user_id, joined_at) ${people} SELECT 'many_c' || i, 'many_u' || i, ${now} FROM n`,
        `INSERT INTO conversation_members (conversation_id, user_id, joined_at) ${people} SELECT 'many_c' || i, '${busy.id}', ${now} FROM n`,
        `INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES ('many_c0', '${friend.id}', ${now})`,
        `INSERT INTO blocks (blocker_id, blocked_id, created_at) ${people} SELECT '${busy.id}', 'many_u' || i, ${now} FROM n`,
      ].join("; "),
    );
  });

  it("updates the inbox when someone with that many blocks proposes a meetup", async () => {
    const startsAt = Date.now() + 3_600_000;
    await busy.post("/meetups?conversationId=many_c0", { startsAt, endsAt: startsAt + 3_600_000, venueKind: "cafe" });
    const item = await waitFor(() => friend.get("/conversations").then((rows: any[]) => rows.find((row) => row.id === "many_c0")), (row: any) => row.unreadCount > 0, "the notice in the inbox");
    expect(item.lastMessagePreview).toContain("Busy Person proposed");
  });

  it("lists that many chats, with who's in them and their next meetup", async () => {
    d1("UPDATE meetups SET state = 'confirmed' WHERE conversation_id = 'many_c0'");
    const chats: any[] = await busy.get("/conversations");
    expect(chats).toHaveLength(SIZE);
    expect(chats.find((chat) => chat.id === "many_c0")).toMatchObject({ memberCount: 3, nextMeetupAt: expect.any(Number) });
    expect(chats.find((chat) => chat.id === "many_c109")).toMatchObject({ memberCount: 2, nextMeetupAt: null });
  });

  it("lists that many blocked people", async () => {
    expect(await busy.get("/safety/blocks")).toHaveLength(SIZE);
  });

  it("shows moderators reports naming that many people", async () => {
    // 50 reports, the most the page shows, between 100 people, with messages from 10 more.
    const evidence = `json_array(json_object('id', 'm' || i, 'senderId', 'many_u' || (100 + i % 10), 'body', 'hello', 'createdAt', 0))`;
    d1(
      `INSERT INTO reports (id, reporter_id, target_user_id, reason, created_at, evidence) WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 49) SELECT 'many_r' || i, 'many_u' || i, 'many_u' || (50 + i), 'spam', ${Date.now()} + i, ${evidence} FROM n`,
    );
    try {
      const page = await adminPage("/admin/reports");
      for (const i of [0, 49, 50, 99, 100, 109]) expect(page).toContain(`Many ${i}.`);
    } finally {
      d1("DELETE FROM reports WHERE id LIKE 'many_r%'");
    }
  });

  it("deletes an account with that many chats and blocks", async () => {
    // The people it blocked have deleted their accounts too, and nobody else blocks them, so their hashed emails go.
    d1("UPDATE users SET status = 'deleted', email = 'blocked-' || id || '@deleted.invalid' WHERE id LIKE 'many_u%'");
    await busy.delete("/me");
    expect(await status(busy.get("/me"))).toBe(401);
    expect(devDbCount("SELECT count(*) AS n FROM conversation_members WHERE user_id = ?", busy.id)).toBe(0);
    expect(devDbCount("SELECT count(*) AS n FROM users WHERE id LIKE 'many_u%' AND email LIKE 'blocked-%'")).toBe(0);
    const item = (await friend.get("/conversations")).find((row: any) => row.id === "many_c0");
    expect(item.memberCount).toBe(2);
    expect(item.lastMessagePreview ?? "").not.toContain("Busy Person");
  }, 120_000);
});

describe("usage dashboard", () => {
  it("counts each person active once a day, with the app version, update and platform the app sends", async () => {
    const someone = await person("london");
    const today = utcDay();
    const update = "0b9e6a1c-3f2d-4e5a-8b7c-1d2e3f4a5b6c";
    const activity = () =>
      d1Rows<{ day: string; platform: string; app_version: string; update_id: string }>(`SELECT day, platform, app_version, update_id FROM daily_activity WHERE user_id = '${someone.id}'`);
    const fromApp = (version: string, platform = "android", updateId = update.toUpperCase()) =>
      fetch(`${BASE}/me`, { headers: { authorization: `Bearer ${someone.token}`, "x-app-version": version, "x-platform": platform, "x-update-id": updateId } });

    // Signing up and setting up already made today's row, without the app's headers.
    await waitFor(async () => activity(), (rows) => rows.length === 1, "first activity row");
    expect((await fromApp("9.9.1")).status).toBe(200);
    await sleep(500);
    expect(activity()).toEqual([{ day: today, platform: "", app_version: "", update_id: "" }]);

    // As if the last request were two days ago: the next one is the first of a new day, and writes again.
    d1(`UPDATE users SET last_active_at = ${Date.now() - 2 * 86_400_000} WHERE id = '${someone.id}'`);
    expect((await fromApp("9.9.1")).status).toBe(200);
    await waitFor(async () => activity(), (rows) => rows[0]?.app_version === "9.9.1", "activity with version");
    expect(activity()).toEqual([{ day: today, platform: "android", app_version: "9.9.1", update_id: update }]);

    // Later requests the same day write nothing, and headers that aren't a version, platform or update are never stored.
    expect((await fromApp("<b>9.9.2</b>", "toaster", "<script>")).status).toBe(200);
    await sleep(500);
    expect(activity()).toEqual([{ day: today, platform: "android", app_version: "9.9.1", update_id: update }]);
    d1(`UPDATE users SET last_active_at = ${Date.now() - 2 * 86_400_000} WHERE id = '${someone.id}'`);
    expect((await fromApp("9.9.1", "android", "not-an-update")).status).toBe(200);
    await waitFor(async () => activity(), (rows) => rows[0]?.update_id === "", "update dropped");
    d1(`UPDATE users SET last_active_at = ${Date.now() - 2 * 86_400_000} WHERE id = '${someone.id}'`);
    expect((await fromApp("9.9.1", "android", "embedded")).status).toBe(200);
    await waitFor(async () => activity(), (rows) => rows[0]?.update_id === "embedded", "built-in update");
    const [user] = d1Rows<{ last_active_at: number }>(`SELECT last_active_at FROM users WHERE id = '${someone.id}'`);
    expect(utcDay(user!.last_active_at)).toBe(today);
  });

  it("counts messages and deleted accounts without keeping who", async () => {
    const before = (await metrics()).totals;
    const a = await person("london");
    const b = await person("london");
    const conversationId = await match(a, b, "film-as-an-art-form");
    await a.say(conversationId, "Counted, never read");
    await b.say(conversationId, "Same here");
    await b.delete("/me");
    expect(d1Rows(`SELECT day FROM daily_activity WHERE user_id = '${b.id}'`)).toEqual([]);
    const after = (await metrics()).totals;
    expect(after.messages - before.messages).toBe(2);
    expect(after.accounts_deleted - before.accounts_deleted).toBe(1);
    expect(after.matches - before.matches).toBe(1);
    expect(d1Rows(`SELECT metric FROM daily_counters WHERE metric NOT IN ('messages', 'accounts_deleted')`)).toEqual([]);
  });

  it("serves the dashboard's numbers as JSON, rolled up by the sweep, with today counted live", async () => {
    const today = utcDay();
    const threeDaysAgo = utcDay(Date.now() - 3 * 86_400_000);
    const yesterday = utcDay(Date.now() - 86_400_000);
    d1(
      `INSERT OR REPLACE INTO daily_activity (day, user_id, platform, app_version) VALUES ${[1, 2, 3].map((i) => `('${threeDaysAgo}', 'ghost-${i}', 'android', 'ghost'), ('${yesterday}', 'ghost-${i}', 'android', 'ghost')`).join(", ")}`,
    );
    d1("DELETE FROM daily_metrics");
    // A fresh table fills in a chunk of days per sweep, from the first signup or the retention limit.
    const rolledYesterday = () => d1Rows<{ n: number }>(`SELECT count(*) AS n FROM daily_metrics WHERE metric = '_rolled' AND day = '${yesterday}'`)[0]!.n;
    for (let i = 0; i < 6 && rolledYesterday() === 0; i += 1) await sweep();
    expect(rolledYesterday()).toBe(1);
    expect(d1Rows<{ value: number }>(`SELECT value FROM daily_metrics WHERE metric = 'active' AND day = '${threeDaysAgo}'`)[0]!.value).toBeGreaterThanOrEqual(3);
    expect(d1Rows(`SELECT day FROM daily_metrics WHERE day = '${today}'`)).toEqual([]);

    // Run alone, nothing else has joined a topic yet, and the funnel needs someone who has.
    const someone = await person("london");
    await someone.post("/deck/topics/film-as-an-art-form/swipe", { direction: "right" });
    const data = await metrics("?days=30");
    expect(data.range).toEqual({ days: 30, from: utcDay(Date.now() - 29 * 86_400_000), to: today });
    expect(data.daily).toHaveLength(30);
    expect(data.daily.at(-1).day).toBe(today);
    expect(data.daily.find((day: { day: string }) => day.day === threeDaysAgo).active).toBeGreaterThanOrEqual(3);
    // Today isn't rolled up, so the person who just signed up shows at once.
    expect(data.daily.at(-1).signups).toBeGreaterThanOrEqual(1);
    expect(data.totals.signups).toBe(data.daily.reduce((sum: number, day: { signups: number }) => sum + day.signups, 0));

    const { users } = data;
    expect(users.active).toBeGreaterThanOrEqual(users.onboarded);
    expect(users.onboarded).toBeGreaterThanOrEqual(1);
    expect(users.dau).toBeGreaterThanOrEqual(1);
    expect(users.wau).toBeGreaterThanOrEqual(users.dau);
    expect(users.mau).toBeGreaterThanOrEqual(users.wau);
    expect(users.signups.today).toBeGreaterThanOrEqual(1);
    expect(users.signups.last7).toBeGreaterThanOrEqual(users.signups.today);
    expect(users.signups.last30).toBeGreaterThanOrEqual(users.signups.last7);
    // The platform is still recorded, for when there's an iPhone version, though the overview doesn't show it yet.
    expect(d1Rows<{ n: number }>("SELECT count(DISTINCT user_id) AS n FROM daily_activity WHERE platform = 'android' AND app_version = 'ghost'")[0]!.n).toBeGreaterThanOrEqual(3);
    expect(data.cities[0].people).toBeGreaterThanOrEqual(1);
    expect(data.cities[0].active7).toBeLessThanOrEqual(data.cities[0].people);
    expect(users.previous).toEqual({ wau: expect.any(Number), mau: expect.any(Number), signups7: expect.any(Number), signups30: expect.any(Number) });
    expect(data.attention.openReports).toBeGreaterThanOrEqual(data.attention.urgentReports);
    expect(data.allTime.confirmed).toBeGreaterThanOrEqual(data.allTime.met);

    const [signedUp, onboarded, joined, ...rest] = data.funnel.map((step: { people: number }) => step.people);
    expect(signedUp).toBeGreaterThanOrEqual(onboarded);
    expect(onboarded).toBeGreaterThanOrEqual(joined);
    for (const later of rest) expect(later).toBeLessThanOrEqual(signedUp);
    expect(joined).toBeGreaterThanOrEqual(1);

    expect(data.retention).toHaveLength(8);
    const thisWeek = data.retention.at(-1);
    expect(thisWeek.size).toBeGreaterThanOrEqual(1);
    expect(thisWeek.rates).toEqual([expect.any(Number)]);
    const rates = data.retention.flatMap((cohort: { rates: (number | null)[] }) => cohort.rates).filter((rate: number | null) => rate !== null);
    for (const rate of rates) expect(rate >= 0 && rate <= 100).toBe(true);
    expect(data.topTopics.length).toBeGreaterThan(0);

    expect((await metrics("?days=90")).daily).toHaveLength(90);
    expect((await metrics("?days=12")).range.days).toBe(30);
    expect(someone.id).toBeTruthy();
  });

  it("records unexpected server errors by route, without IDs, and leaves deliberate errors out", async () => {
    const someone = await person("london");
    const start = Date.now();
    const count = () => d1Rows<{ n: number }>(`SELECT count(*) AS n FROM server_errors WHERE created_at >= ${start}`)[0]!.n;
    const before = 0;
    expect((await fetch(`${BASE}/me`)).status).toBe(401);
    expect((await fetch(`${BASE}/admin/users/nobody-at-all`)).status).toBeLessThan(500);
    await sleep(500);
    expect(count()).toBe(before);

    // A broken row makes reading the profile throw, the way an unforeseen bug would.
    d1(`UPDATE profiles SET fields = 'not json' WHERE user_id = '${someone.id}'`);
    try {
      expect(await status(someone.get("/me"))).toBe(500);
      expect(await status(someone.get("/me"))).toBe(500);
    } finally {
      d1(`UPDATE profiles SET fields = '[]' WHERE user_id = '${someone.id}'`);
    }
    const rows = await waitFor(
      async () => d1Rows<{ method: string; route: string; message: string; stack: string; fingerprint: string }>(`SELECT method, route, message, stack, fingerprint FROM server_errors WHERE created_at >= ${start}`),
      (found) => found.length >= 2,
      "server errors",
    );
    const recorded = rows.filter((row) => row.route.startsWith("/me"));
    expect(recorded).toHaveLength(2);
    expect(recorded[0]!.method).toBe("GET");
    expect(recorded[0]!.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(recorded[1]!.fingerprint).toBe(recorded[0]!.fingerprint);
    expect(JSON.stringify(recorded)).not.toContain(someone.id);

    const list = await adminPage("/admin/server-errors");
    expect(list).toContain("2 times");
    expect(list).toContain(`/admin/server-errors/${recorded[0]!.fingerprint}`);
    const detail = await adminPage(`/admin/server-errors/${recorded[0]!.fingerprint}`);
    expect(detail).toContain("Latest stack");
    expect(detail).toContain("GET /me");
    expect((await fetch(`${BASE}/admin/server-errors/0000000000000000`)).status).toBe(404);

    expect((await metrics()).daily.at(-1).server_errors).toBeGreaterThanOrEqual(2);
  });

  it("groups crash reports by fingerprint across builds, and shows the version, update, screen and phone", async () => {
    const report = (version: string, line: number) => ({
      message: "TypeError: Cannot read property 'title' of undefined",
      stack: `TypeError: Cannot read property 'title' of undefined\n    at TopicCard (address at index.android.bundle:1:${line})\n    at renderWithHooks`,
      fatal: false,
      platform: "android",
      appVersion: version,
      osVersion: "36",
      deviceModel: "Pixel 10",
      route: "topic/[id]",
      updateId: "0b9f0e2c-1111-4222-8333-444455556666",
      runtimeVersion: "abc123",
    });
    expect(await status(new Client(BASE).post("/client-errors", report("8.1.0", 1234)))).toBe(200);
    expect(await status(new Client(BASE).post("/client-errors", report("8.2.0", 98765)))).toBe(200);
    const groups = d1Rows<{ fingerprint: string; n: number }>("SELECT fingerprint, count(*) AS n FROM client_errors WHERE device_model = 'Pixel 10' GROUP BY fingerprint");
    expect(groups).toHaveLength(1);
    const { fingerprint, n } = groups[0]!;
    expect(n).toBe(2);

    const list = await adminPage("/admin/crashes");
    expect(list).toContain("Native crashes");
    expect(list).toContain(`/admin/crashes/${fingerprint}`);
    const detail = await adminPage(`/admin/crashes/${fingerprint}`);
    for (const text of ["8.1.0", "8.2.0", "topic/[id]", "Pixel 10", "0b9f0e2c", "abc123"]) expect(detail).toContain(text);
    expect(list).toMatch(/versions [^<]*8\.1\.0/);
  });

  it("emails the admin once about a new kind of crash and about an hour full of them, without the error text", async () => {
    const before = sesRequests("admin@example.test").length;
    const message = `RangeError: alert test ${crypto.randomUUID()} private words`;
    expect(await status(new Client(BASE).post("/client-errors", { message, stack: `${message}\n    at Alerted (index.android.bundle:1:1)`, fatal: true, platform: "android", appVersion: "9.9.9" }))).toBe(200);
    const [row] = await waitFor(
      async () => d1Rows<{ fingerprint: string }>(`SELECT fingerprint FROM client_errors WHERE message = '${message}'`),
      (rows) => rows.length === 1,
      "crash row",
    );
    const fingerprint = row!.fingerprint;
    await sweep();
    const emails = await waitFor(async () => sesRequests("admin@example.test").slice(before), (rows) => rows.some((row) => row.body.Content.Simple.Body.Text.Data.includes(fingerprint)), "crash alert");
    const alert = emails.find((row) => row.body.Content.Simple.Body.Text.Data.includes(fingerprint))!;
    expect(alert.body.Content.Simple.Body.Text.Data).toContain(`/admin/crashes/${fingerprint}`);
    expect(alert.body.Content.Simple.Body.Text.Data).toContain("New fatal crash: 1 report, version 9.9.9");
    expect(JSON.stringify(alert.body.Content)).not.toContain("private words");

    // The next sweep doesn't send it again.
    const afterFirst = sesRequests("admin@example.test").length;
    await sweep();
    expect(sesRequests("admin@example.test").slice(afterFirst).some((row) => row.body.Content.Simple.Body.Text.Data.includes(fingerprint))).toBe(false);

    // Twenty reports in an hour are a spike, emailed once for the window.
    const now = Date.now();
    d1(`INSERT INTO client_errors (id, message, stack, fatal, platform, app_version, fingerprint, created_at) SELECT 'spike-' || value, 'spike', '', 0, 'android', '9.9.9', 'spikeprint', ${now} - value FROM json_each('[${Array.from({ length: 20 }, (_, i) => i).join(",")}]')`);
    try {
      const beforeSpike = sesRequests("admin@example.test").length;
      await sweep();
      const spike = await waitFor(async () => sesRequests("admin@example.test").slice(beforeSpike), (rows) => rows.some((row) => /\d+ app crash reports in the last hour/.test(row.body.Content.Simple.Body.Text.Data)), "spike alert");
      expect(spike.some((row) => row.body.Content.Simple.Body.Text.Data.includes("/admin/crashes\n"))).toBe(true);
      const afterSpike = sesRequests("admin@example.test").length;
      await sweep();
      expect(sesRequests("admin@example.test").slice(afterSpike).some((row) => row.body.Content.Simple.Body.Text.Data.includes("app crash reports in the last hour"))).toBe(false);
    } finally {
      d1("DELETE FROM client_errors WHERE fingerprint = 'spikeprint'");
    }
  });

  it("shows each version's people and crash reports on the Releases page, newest first", async () => {
    const today = utcDay();
    const tenDaysAgo = utcDay(Date.now() - 10 * 86_400_000);
    d1(
      `INSERT OR REPLACE INTO daily_activity (day, user_id, platform, app_version) VALUES ${[1, 2].map((i) => `('${today}', 'release-${i}', 'android', '9.10.0')`).join(", ")}, ('${tenDaysAgo}', 'release-3', 'android', '9.9.0'), ('${today}', 'release-3', 'android', '9.10.0')`,
    );
    d1(
      `UPDATE daily_activity SET update_id = CASE user_id WHEN 'release-1' THEN 'embedded' ELSE 'abcdef12-0000-4000-8000-000000000000' END WHERE user_id LIKE 'release-%' AND app_version = '9.10.0'`,
    );
    d1(
      `INSERT INTO client_errors (id, message, stack, fatal, platform, app_version, fingerprint, created_at) VALUES ('release-crash-1', 'boom', '', 1, 'android', '9.9.0', 'releaseprint', ${Date.now()}), ('release-crash-2', 'boom', '', 0, 'android', '9.9.0', 'releaseprint', ${Date.now()})`,
    );
    try {
      const releases = await adminPage("/admin/releases");
      expect(releases).toContain('<a href="/admin/releases" aria-current="page">');
      // The live version comes from the Worker's settings.
      expect(releases).toMatch(/<strong>0\.2\.1<\/strong>Android version offered/);
      const row = (version: string) => releases.match(new RegExp(`<th scope="row">\\s*${version.replaceAll(".", "\\.")}[\\s\\S]*?</tr>`))?.[0] ?? "";
      // 9.10.0 sorts above 9.9.0 by version, not as text. Someone who updated counts under both.
      const order = [...releases.slice(0, releases.indexOf("Over-the-air updates in use")).matchAll(/<th scope="row">\s*([^\s<]+)/g)].map((match) => match[1]).filter((version) => version === "9.10.0" || version === "9.9.0");
      expect(order).toEqual(["9.10.0", "9.9.0"]);
      expect(row("9.10.0").match(/<td>(\d+)<\/td>/)?.[1]).toBe("3");
      expect(row("9.9.0")).toContain("2, 1 fatal");
      expect(row("9.9.0")).toContain(tenDaysAgo);
      // Each update people ran this week, by version: two on one update, one on the build's own.
      const updates = releases.slice(releases.indexOf("Over-the-air updates in use"));
      expect(updates).toMatch(/<code title="abcdef12-0000-4000-8000-000000000000">abcdef12<\/code><\/td><td>2<\/td>/);
      expect(updates).toMatch(/Built into the install<\/td><td>1<\/td>/);
    } finally {
      d1("DELETE FROM client_errors WHERE fingerprint = 'releaseprint'");
      d1("DELETE FROM daily_activity WHERE user_id LIKE 'release-%'");
    }
  });

  it("renders the overview with charts, a range picker, and the moderation counts", async () => {
    const overview = await adminPage("/admin");
    for (const text of ["meetups that really happened", "People active each day", "Signups each day", "Retention", "Funnel", "Top cities", "Health", 'href="/admin/releases"', "waiting for an iPhone version", 'href="/admin/server-errors"']) {
      expect(overview).toContain(text);
    }
    // Numbers shown elsewhere, and sections with nothing to show yet, stay off the overview.
    for (const text of ["stickiness", "Platforms", "App versions", "All time", "Top app crashes", "Topic swipes", "metrics.json"]) expect(overview).not.toContain(text);
    expect(overview).toMatch(/<svg viewBox="0 0 720 180" role="img" aria-labelledby="dau-title dau-desc" class="wide">/);
    expect(overview).toContain('<a href="/admin?days=30" aria-current="page">');
    expect(overview).not.toContain("<script");
    expect(overview).not.toMatch(/ style="/);
    expect(await adminPage("/admin?days=365")).toContain('<a href="/admin?days=365" aria-current="page">');
    expect(overview).toContain("Needs attention");
    // The admin pages wear the app's fonts and colours, and the navigation marks where you are.
    expect(overview).toContain("/site/fonts/bricolage-800.woff2");
    expect(overview).toContain('<a href="/admin" aria-current="page">Overview</a>');
    expect(await adminPage("/admin/server-errors")).toContain('<a href="/admin/server-errors" aria-current="page">Server errors</a>');
    // Today isn't over, so its point is drawn apart from the settled days.
    expect(overview).toContain('class="line partial"');
    expect(overview).toContain("so far");

    const csv = await fetch(`${BASE}/admin/metrics.csv?days=30`);
    expect(csv.headers.get("content-type")).toContain("text/csv");
    const rows = (await csv.text()).trim().split("\n");
    expect(rows[0]).toMatch(/^day,signups,onboarded,active,/);
    expect(rows).toHaveLength(31);
    expect(rows.at(-1)).toMatch(new RegExp(`^${utcDay(Date.now())},`));
    expect((await fetch(`${PROD}/admin/metrics.csv`)).status).toBe(403);

    expect((await fetch(`${PROD}/admin/metrics.json`)).status).toBe(403);
    expect((await fetch(`${PROD}/admin/server-errors`)).status).toBe(403);
  });
});
