import type { OpenAIConfig } from "./types";

export interface ChatGenerationInput {
  system: string;
  user: string;
  /** Optional cache key metadata; not sent to the provider. */
  evidence?: unknown;
}

export interface OpenAIChatResponse {
  choices?: Array<{ message?: { content?: unknown } }>;
}

function endpoint(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
}

function contentOf(payload: OpenAIChatResponse): string {
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "object" && part && "text" in part ? String(part.text) : ""))
      .join("");
  }
  throw new Error("OpenAI response did not contain assistant content");
}

/** One OpenAI-compatible JSON-mode request. Deliberately has no hidden retries. */
export async function generateJson<T>(
  config: OpenAIConfig,
  input: ChatGenerationInput,
  fetcher: typeof fetch = fetch,
): Promise<T> {
  const controller = new AbortController();
  const timeout = config.timeoutMs && config.timeoutMs > 0
    ? setTimeout(() => controller.abort(), config.timeoutMs)
    : undefined;
  try {
    const response = await fetcher(endpoint(config.baseUrl || "https://api.openai.com/v1"), {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: "system", content: input.system },
          { role: "user", content: input.user },
        ],
        temperature: config.temperature ?? 0.5,
        max_tokens: Math.min(768, Math.max(128, config.maxTokens ?? 768)),
        response_format: { type: "json_object" },
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 240);
      throw new Error(`OpenAI generation failed (${response.status}): ${detail}`);
    }
    let payload: OpenAIChatResponse;
    try {
      payload = (await response.json()) as OpenAIChatResponse;
    } catch (error) {
      throw new Error(`OpenAI generation returned invalid response JSON: ${String(error)}`);
    }
    const content = contentOf(payload);
    try {
      return JSON.parse(content) as T;
    } catch (error) {
      throw new Error(`OpenAI generation returned invalid JSON content: ${String(error)}`);
    }
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}
