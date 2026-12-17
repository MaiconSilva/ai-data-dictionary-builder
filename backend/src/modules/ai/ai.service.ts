import "dotenv/config";
import type { ChatMessage } from "./ai.types.js";

const DEEPSEEK_URL = "https://api.deepseek.com/chat/completions";

type AiConfig = {
  apiKey: string;
  model: string;
  timeoutMs: number;
};

type DeepSeekResponse = {
  choices?: Array<{
    finish_reason?: string | null;
    message?: { content?: string | null };
  }>;
  error?: { message?: string };
};

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value.trim();
}

export function loadAiConfig(): AiConfig {
  const timeoutRaw = process.env.DEEPSEEK_TIMEOUT_MS;
  const timeoutMs =
    timeoutRaw === undefined || timeoutRaw.trim() === ""
      ? 60_000
      : Number(timeoutRaw);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("Invalid environment variable: DEEPSEEK_TIMEOUT_MS");
  }

  return {
    apiKey: requiredEnv("DEEPSEEK_API_KEY"),
    model: requiredEnv("DEEPSEEK_MODEL"),
    timeoutMs,
  };
}

export async function complete(
  messages: ChatMessage[],
  options?: { json?: boolean },
): Promise<string> {
  const config = loadAiConfig();

  let response: Response;
  try {
    response = await fetch(DEEPSEEK_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        stream: false,
        ...(options?.json ? { response_format: { type: "json_object" } } : {}),
      }),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
  } catch (error) {
    if (isTimeout(error)) {
      throw new Error("DeepSeek request timed out");
    }
    const message = error instanceof Error ? error.message : "Unknown error";
    throw new Error(`DeepSeek request failed: ${message}`);
  }

  const body = await readBody(response);
  if (!response.ok) {
    throw new Error(
      `DeepSeek request failed (${response.status}): ${errorDetail(body)}`,
    );
  }

  return readContent(body);
}

async function readBody(response: Response): Promise<unknown> {
  const raw = await response.text();
  if (raw.trim() === "") {
    if (!response.ok) {
      return null;
    }
    throw new Error("DeepSeek returned an invalid response");
  }

  try {
    return JSON.parse(raw) as unknown;
  } catch {
    if (!response.ok) {
      return null;
    }
    throw new Error("DeepSeek returned an invalid response");
  }
}

function readContent(body: unknown): string {
  if (!body || typeof body !== "object") {
    throw new Error("DeepSeek returned an invalid response");
  }

  const payload = body as DeepSeekResponse;
  if (payload.error?.message) {
    throw new Error(`DeepSeek request failed: ${payload.error.message}`);
  }

  const choice = payload.choices?.[0];
  if (choice?.finish_reason === "length") {
    throw new Error("DeepSeek response was truncated");
  }
  if (choice?.finish_reason === "content_filter") {
    throw new Error("DeepSeek response was filtered");
  }

  const content = choice?.message?.content;
  if (typeof content !== "string") {
    throw new Error("DeepSeek returned an invalid response");
  }
  return content;
}

function errorDetail(body: unknown): string {
  if (body && typeof body === "object") {
    const message = (body as DeepSeekResponse).error?.message;
    if (message) {
      return message;
    }
  }
  return "invalid response";
}

function isTimeout(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if (error.name === "TimeoutError") {
    return true;
  }
  const cause = (error as { cause?: unknown }).cause;
  return cause instanceof Error && cause.name === "TimeoutError";
}
