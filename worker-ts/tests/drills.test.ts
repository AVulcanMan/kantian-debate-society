import { describe, expect, it } from "vitest";
import { DrillService, handleDrillRequest } from "../src/drills";
import type { WorkersAIRequest } from "../src/generation/types";

describe("Workers AI drills", () => {
  it("uses the native JSON-mode binding for a specific refutation drill", async () => {
    let calls = 0;
    const service = new DrillService({ workersAI: {
      binding: { async run<T = unknown>(model: string, input: WorkersAIRequest) {
        calls++;
        expect(model).toBe("@cf/test/debate-model");
        expect(input.response_format?.type).toBe("json_object");
        return { response: { target: "The link from the mandate to compliance", prompt: "Answer with one missing-link question and one alternative mechanism.", constraints: ["No new evidence"], hints: ["Attack the warrant first"] } } as T;
      } }, model: "@cf/test/debate-model",
    } });
    const result = await service.generateRefutationDrill({ claim: "The mandate increases compliance", warrant: "Audits deter violations" });
    expect(result.prompt).toContain("missing-link");
    expect(calls).toBe(1);
  });

  it("grades a refutation with a bounded score and route-safe JSON", async () => {
    const service = new DrillService({ generate: async <T>() => ({ score: 8.4, clash_type: "warrant", feedback: "You named the audit gap but did not explain why the deterrent fails.", next_move: "Show a compliance pathway that bypasses the audit." }) as T });
    const request = new Request("https://kds.test/api/drills/grade", { method: "POST", body: JSON.stringify({ mode: "grade", argument: { claim: "Audits increase compliance" }, refutation: "Audits miss informal violations." }) });
    const response = await handleDrillRequest(request, service);
    expect(response.status).toBe(200);
    expect((await response.json() as { result: { score: number } }).result.score).toBe(8.4);
  });

  it("returns 503 instead of silently fabricating a drill when AI is absent", async () => {
    const response = await handleDrillRequest(new Request("https://kds.test/api/drills/refutation", { method: "POST", body: JSON.stringify({ argument: { claim: "A claim" } }) }), new DrillService());
    expect(response.status).toBe(503);
  });
});
