import { afterEach, describe, expect, it, vi } from "vitest";
import { draftForModerator, suggestWording, tidyFrench } from "../src/lib/ai";

const wording = { kind: "question", title: "cell phones in class??", blurb: "", language: "en" } as const;
const suggested = { kind: "question", title: "cell phones in class??", blurb: "", fieldTags: [], city: "Ottawa", province: "Ontario" };
const draft = {
  kind: "question",
  title: "Should schools ban phones?",
  blurb: "Focus against staying reachable.",
  openers: ["What was allowed at your school?"],
  fr: { title: "Faut-il interdire le cellulaire à l’école ?", blurb: "L’attention contre le contact.", openers: ["Et à votre école ?"] },
  place: "province",
  placeReason: "Provinces run schools.",
};

/** An environment with both providers ready, that records who was asked. `answer` is the text they reply with, or an error. */
function setup(provider: string, answer: unknown, overrides: Partial<Env> = {}) {
  const text = typeof answer === "string" ? answer : JSON.stringify(answer);
  const workersAi = vi.fn(async () => {
    if (answer instanceof Error) throw answer;
    return { choices: [{ finish_reason: "stop", message: { content: text } }] };
  });
  const anthropic = vi.fn(async () =>
    answer instanceof Error
      ? Response.json({ type: "error", error: { type: "invalid_request_error", message: answer.message } }, { status: 400 })
      : Response.json({ id: "msg", type: "message", role: "assistant", model: "m", content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }),
  );
  vi.stubGlobal("fetch", anthropic);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const env = { AI_PROVIDER: provider, WORKERS_AI_MODEL: "@cf/test/model", AI: { run: workersAi }, ANTHROPIC_MODEL: "claude-test", ANTHROPIC_API_KEY: "key", ANTHROPIC_BASE_URL: "", ...overrides } as unknown as Env;
  return { env, asked: { "workers-ai": workersAi, anthropic } };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each([
  ["workers-ai", "anthropic"],
  ["anthropic", "workers-ai"],
] as const)("with %s selected", (selected, other) => {
  it("answers wording and drafts, and never asks the other provider", async () => {
    const first = setup(selected, { title: "Should schools ban phones?", blurb: "Focus." });
    expect(await suggestWording(first.env, wording)).toEqual({ title: "Should schools ban phones?", blurb: "Focus." });
    expect(first.asked[selected]).toHaveBeenCalledTimes(1);
    expect(first.asked[other]).not.toHaveBeenCalled();

    const second = setup(selected, draft);
    const result = await draftForModerator(second.env, suggested);
    expect(result?.place).toBe("province");
    expect(result?.fr).toEqual({ title: "Faut-il interdire le cellulaire à l'école?", blurb: "L'attention contre le contact.", openers: ["Et à votre école?"] });
    expect(second.asked[other]).not.toHaveBeenCalled();
  });

  it.each([
    ["an error", new Error("3036: You have used up your daily free allocation of 10,000 neurons.")],
    ["text that isn't JSON", "Sure! Here's a title"],
    ["the wrong shape", { title: 1 }],
  ])("gives up on %s without falling back", async (_name, answer) => {
    const { env, asked } = setup(selected, answer);
    expect(await suggestWording(env, wording)).toBeNull();
    expect(asked[selected]).toHaveBeenCalled();
    expect(asked[other]).not.toHaveBeenCalled();
  });
});

/** Has Claude reply with this text and stop reason, and returns the request it was sent. */
function claudeReplies(text: string, stopReason: string) {
  const { env, asked } = setup("anthropic", "");
  const sent = vi.fn<typeof fetch>(async () =>
    Response.json({ id: "msg", type: "message", role: "assistant", model: "m", content: text ? [{ type: "text", text }] : [], stop_reason: stopReason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }),
  );
  vi.stubGlobal("fetch", sent);
  return { env, asked, sent };
}

it("asks Claude for low effort, a schema, and a fallback model if it declines", async () => {
  const { env, sent } = claudeReplies(JSON.stringify({ title: "A", blurb: "B" }), "end_turn");
  expect(await suggestWording(env, wording)).toEqual({ title: "A", blurb: "B" });
  const init = sent.mock.calls[0]![1]!;
  expect(new Headers(init.headers).get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
  expect(JSON.parse(init.body as string)).toMatchObject({ model: "claude-test", fallbacks: "default", output_config: { effort: "low", format: { type: "json_schema" } } });
});

it.each([
  ["schema_enforcement_failed", '{"title": "Should sch'],
  ["schema_enforcement_failed", ""],
  ["schema_enforcement_failed", JSON.stringify({ title: "A", blurb: "B" })],
  ["refusal", ""],
])("gives up when Claude stops with %s and %j, without asking again", async (stopReason, text) => {
  const { env, asked, sent } = claudeReplies(text, stopReason);
  expect(await suggestWording(env, wording)).toBeNull();
  expect(sent).toHaveBeenCalledTimes(1);
  expect(asked["workers-ai"]).not.toHaveBeenCalled();
});

it("asks nobody when no provider is selected, the name is unknown, or Anthropic has no key", async () => {
  for (const { env, asked } of [setup("", {}), setup("claude", {}), setup("anthropic", {}, { ANTHROPIC_API_KEY: "" })]) {
    expect(await suggestWording(env, wording)).toBeNull();
    expect(asked["workers-ai"]).not.toHaveBeenCalled();
    expect(asked.anthropic).not.toHaveBeenCalled();
  }
});

it("tidies French spacing and typographic characters", () => {
  expect(tidyFrench("Vieux\u2011Québec\u00a0: l’essentiel\u202f?")).toBe("Vieux-Québec: l'essentiel?");
});
