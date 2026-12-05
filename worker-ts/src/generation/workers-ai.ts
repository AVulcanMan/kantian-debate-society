import type { WorkersAIConfig, WorkersAIRequest } from "./types";

/** Current configurable default documented for the native Workers AI binding. */
export const DEFAULT_WORKERS_AI_MODEL = "@cf/zai-org/glm-4.7-flash";

/** Workers AI free allocation/rate-limit failures should not be exposed as a
 * provider 500.  The Worker maps these to the same daily-limit response as
 * the D1 reservation guard. */
export function isWorkersAILimitError(error: unknown): boolean {
  const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const status = Number(record.status ?? record.statusCode ?? record.code);
  if (status === 429 || status === 3036) return true;
  const message = typeof error === "string"
    ? error
    : error instanceof Error
      ? error.message
      : JSON.stringify(error || "");
  return /(?:\b3036\b|rate.?limit|free[- ]?tier|allocation|daily.+(?:limit|quota)|too many requests)/i.test(message);
}

function textResponse(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  for (const key of ["response", "output_text", "text", "content"]) {
    if (typeof record[key] === "string") return record[key] as string;
  }
  return undefined;
}

function unwrapResponse(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if ("result" in record) return unwrapResponse(record.result);
  if ("response" in record && typeof record.response === "object") return record.response;
  return value;
}

/** Parse native binding results, which may return an object or JSON text. */
export function parseWorkersAIJson<T>(value: unknown): T {
  const unwrapped = unwrapResponse(value);
  if (unwrapped && typeof unwrapped === "object" && !Array.isArray(unwrapped)) {
    const text = textResponse(unwrapped);
    if (!text) return unwrapped as T;
    return parseWorkersAIJson<T>(text);
  }
  if (typeof unwrapped !== "string") {
    throw new Error("Workers AI response did not contain a JSON object");
  }
  const cleaned = unwrapped.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(cleaned) as T;
  } catch (error) {
    throw new Error(`Workers AI returned invalid JSON content: ${String(error)}`);
  }
}

/** One synchronous native env.AI.run call in JSON mode. */
export async function generateWorkersAIJson<T>(
  config: WorkersAIConfig,
  system: string,
  user: string,
): Promise<T> {
  // Reject oversized prompts before inference. Together with the atomic shared
  // daily reservation and output bound, this keeps each generation bounded.
  if (new TextEncoder().encode(system + user).byteLength > 16_384) {
    throw new Error("Generation prompt exceeds the 16 KiB practice budget");
  }
  const input: WorkersAIRequest = {
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    // Callers can supply json_schema when their model supports it; object mode
    // is the portable default across native Workers AI chat models.
    response_format: config.responseFormat || { type: "json_object" },
    temperature: config.temperature ?? 0.5,
    max_tokens: Math.min(768, Math.max(128, config.maxTokens ?? 768)),
    stream: false,
  };
  const response = await config.binding.run<T>(config.model || DEFAULT_WORKERS_AI_MODEL, input);
  return parseWorkersAIJson<T>(response);
}
