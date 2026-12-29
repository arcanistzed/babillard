import { WorkerEntrypoint } from "cloudflare:workers";

/**
 * Stands in for the Workers AI binding in the end-to-end tests, so they never call the real one.
 * Gives canned drafts keyed on the requested schema. Titles containing "fail-ai" get the error for
 * a used-up daily allowance, and "bad-ai" an answer that doesn't match the schema.
 */
export default class FakeAi extends WorkerEntrypoint {
  async run(_model: string, inputs: { messages: { content: string }[]; response_format: { json_schema: { schema: { properties: Record<string, unknown> } } } }) {
    const input = JSON.parse(inputs.messages[1]!.content) as { title: string };
    console.log(JSON.stringify({ event: "fake_ai_asked" }));
    if (input.title.includes("fail-ai")) throw new Error("3036: You have used up your daily free allocation of 10,000 neurons.");
    const answer = input.title.includes("bad-ai")
      ? { title: 1 }
      : !inputs.response_format.json_schema.schema.properties.openers
        ? { title: `Clearer: ${input.title}`, blurb: "A tidier line." }
        : {
            kind: "question",
            title: `Clearer: ${input.title}`,
            blurb: "A tidier line.",
            openers: ["First opener?", "Second opener?"],
            fr: { title: `Plus clair : ${input.title}`, blurb: "Une ligne plus claire.", openers: ["Première amorce ?", "Deuxième amorce\u00a0?"] },
            place: "country",
            placeReason: "It's about Canada.",
          };
    return { choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(answer) } }] };
  }
}
