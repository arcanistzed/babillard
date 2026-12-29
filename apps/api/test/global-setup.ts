// Starts real local Workers with a throwaway database, then tears them down.
// One runs in dev mode. The other runs with production-like settings, so the
// tests can prove the protections that dev mode turns off.
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { appendFileSync, createWriteStream, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { experimental_readRawConfig } from "wrangler";

const apiDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const persist = ".wrangler/e2e";
const wrangler = join(apiDir, "../../node_modules/.bin/wrangler");
/** Set E2E_PORT_OFFSET to run this suite beside another copy of it, for example from a second worktree. */
const OFFSET = Number(process.env.E2E_PORT_OFFSET ?? 0);
export const DEV_PORT = 8799 + OFFSET;
export const PROD_PORT = 8798 + OFFSET;
export const SES_PORT = 8797 + OFFSET;
export const ANTHROPIC_PORT = 8796 + OFFSET;

/** Stands in for Amazon SES. Records each request, and refuses addresses containing "ses-reject". */
function startFakeSes() {
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const parsed = JSON.parse(body);
      appendFileSync(
        join(apiDir, persist, "ses.jsonl"),
        `${JSON.stringify({ method: request.method, path: request.url, authorization: request.headers.authorization, amzDate: request.headers["x-amz-date"], body: parsed })}\n`,
      );
      const rejected = parsed.Destination.ToAddresses.some((to: string) => to.includes("ses-reject"));
      response.writeHead(rejected ? 400 : 200, { "content-type": "application/json", ...(rejected ? { "x-amzn-errortype": "MessageRejected" } : {}) });
      response.end(JSON.stringify(rejected ? { message: "Email address is not verified." } : { MessageId: "fake-message-id" }));
    });
  });
  server.listen(SES_PORT);
  return server;
}

/** Answers like the Anthropic Messages API, with canned drafts keyed on the requested schema. Records the titles it was sent. */
function startFakeAnthropic() {
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const parsed = JSON.parse(body);
      const input = JSON.parse(parsed.messages[0].content);
      appendFileSync(join(apiDir, persist, "anthropic.jsonl"), `${JSON.stringify({ title: input.title })}\n`);
      if (String(input.title).includes("fail-ai")) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "fake outage" } }));
        return;
      }
      const answer = !parsed.output_config.format.schema.properties.openers
        ? { title: `Claude: ${input.title}`, blurb: "A tidier line." }
        : {
            kind: "question",
            title: `Claude: ${input.title}`,
            blurb: "A tidier line.",
            openers: ["First opener?", "Second opener?"],
            fr: { title: `Plus clair : ${input.title}`, blurb: "Une ligne plus claire.", openers: ["Première amorce ?", "Deuxième amorce\u00a0?"] },
            place: "country",
            placeReason: "It's about Canada.",
          };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          id: "msg_fake",
          type: "message",
          role: "assistant",
          model: parsed.model,
          content: [{ type: "text", text: JSON.stringify(answer) }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
      );
    });
  });
  server.listen(ANTHROPIC_PORT);
  return server;
}

/**
 * Writes the configs both servers run with: the real one with its Workers AI binding swapped for the
 * Worker in fake-ai, and one for that Worker. Nothing in the tests can reach the real service.
 */
function writeConfigs(): string[] {
  const { rawConfig } = experimental_readRawConfig({ config: join(apiDir, "wrangler.jsonc") });
  const { ai, assets, ...rest } = rawConfig;
  // The real binding takes an AbortSignal, but passing one to another Worker needs this flag.
  const main = { ...rest, compatibility_flags: [...rest.compatibility_flags!, "enable_abortsignal_rpc"], main: join(apiDir, "src/index.ts"), assets: { ...assets, directory: join(apiDir, assets!.directory!) }, services: [{ binding: ai!.binding, service: "fake-ai" }] };
  const fakeAi = { name: "fake-ai", main: join(apiDir, "test/fake-ai/index.ts"), compatibility_date: rest.compatibility_date, compatibility_flags: ["enable_abortsignal_rpc"] };
  return Object.entries({ main, "fake-ai": fakeAi }).map(([name, config]) => {
    const path = join(apiDir, persist, `${name}.json`);
    writeFileSync(path, JSON.stringify(config));
    return path;
  });
}

function runWrangler(args: string[]): void {
  execFileSync(wrangler, args, { cwd: apiDir, stdio: "pipe", env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" } });
}

function startServer(port: number, logName: string, persistDir: string, configs: string[], vars: Record<string, string>): ChildProcess {
  const log = createWriteStream(join(apiDir, persist, logName));
  const varFlags = Object.entries(vars).flatMap(([key, value]) => ["--var", `${key}:${value}`]);
  const child = spawn(
    wrangler,
    ["dev", ...configs.flatMap((path) => ["--config", path]), "--port", String(port), "--inspector-port", String(port + 1000), "--persist-to", persistDir, "--test-scheduled", "--show-interactive-dev-session=false", "--log-level", "log", ...varFlags],
    { cwd: apiDir, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" } },
  );
  // Both streams share one log, so neither may close it when it ends first.
  child.stdout?.pipe(log, { end: false });
  child.stderr?.pipe(log, { end: false });
  return child;
}

async function waitForHealthy(port: number): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://localhost:${port}/healthz`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Worker on port ${port} did not become healthy`);
}

export default async function setup() {
  rmSync(join(apiDir, persist), { recursive: true, force: true });
  mkdirSync(join(apiDir, persist), { recursive: true });

  const devDb = join(persist, "dev");
  const prodDb = join(persist, "prod");
  execFileSync("node", ["scripts/gen-seed-sql.ts"], { cwd: apiDir, stdio: "pipe" });
  execFileSync("node", ["../site/scripts/build.ts"], { cwd: apiDir, stdio: "pipe" });
  for (const dir of [devDb, prodDb]) {
    runWrangler(["d1", "migrations", "apply", "babillard", "--local", "--persist-to", dir]);
    runWrangler(["d1", "execute", "babillard", "--local", "--persist-to", dir, "--file", "seed/seed.sql"]);
  }

  const ses = startFakeSes();
  const anthropic = startFakeAnthropic();
  const configs = writeConfigs();
  const anthropicVars = { ANTHROPIC_API_KEY: "e2e-fake-anthropic-key", ANTHROPIC_BASE_URL: `http://localhost:${ANTHROPIC_PORT}` };
  const dev = startServer(DEV_PORT, "dev.log", devDb, configs, {
    AUTH_SECRET: "e2e-secret",
    DEV_MODE: "true",
    PUSH_MODE: "log",
    EMAIL_FROM: "Babillard <login@example.test>",
    ADMIN_EMAIL: "admin@example.test",
    SES_REGION: "ca-central-1",
    SES_ENDPOINT: `http://localhost:${SES_PORT}`,
    SES_ACCESS_KEY_ID: "AKIAE2EFAKEKEY",
    SES_SECRET_ACCESS_KEY: "e2e-fake-secret-value",
    PUBLIC_ORIGIN: `http://localhost:${DEV_PORT}`,
    // The key is set but not selected, so the tests can prove it goes unused.
    AI_PROVIDER: "workers-ai",
    ...anthropicVars,
    ANDROID_LATEST_VERSION: "0.2.1",
    NUDGE_AFTER_MS: "2000",
    MATCH_EXPIRY_MS: "4000",
    MEETUP_CHECKIN_DELAY_MS: "500",
    MEETUP_ANNOUNCE_COOLDOWN_MS: "4000",
  });
  const prod = startServer(PROD_PORT, "prod.log", prodDb, configs, {
    AUTH_SECRET: "e2e-secret",
    DEV_MODE: "false",
    PUSH_MODE: "log",
    PUBLIC_ORIGIN: `http://localhost:${PROD_PORT}`,
    AI_PROVIDER: "anthropic",
    ...anthropicVars,
    EMAIL_FROM: "Babillard <login@example.test>",
    SES_REGION: "ca-central-1",
    SES_ENDPOINT: `http://localhost:${SES_PORT}`,
    SES_ACCESS_KEY_ID: "AKIAE2EFAKEKEY",
    SES_SECRET_ACCESS_KEY: "e2e-fake-secret-value",
  });
  await Promise.all([waitForHealthy(DEV_PORT), waitForHealthy(PROD_PORT)]);

  return () => {
    dev.kill("SIGTERM");
    prod.kill("SIGTERM");
    ses.close();
    anthropic.close();
  };
}
