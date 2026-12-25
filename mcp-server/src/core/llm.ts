// src/core/llm.ts
import { z } from "zod";
import { OpenAI } from "openai";
import { composeInstructionsWithGlossary } from "./glossary.js";

/** Instance type to avoid "Cannot use namespace 'OpenAI' as a type" (OpenAI is class + namespace). */
type OpenAIClient = InstanceType<typeof OpenAI>;
const OPENAI_API_KEY_JSON_FIELDS = ["OPENAI_API_KEY", "apiKey", "openai_api_key"] as const;

export type StrictJsonSchema = {
  type: "object";
  additionalProperties: boolean;
  // allow readonly arrays (when schemas are defined with `as const`)
  required: readonly string[];
  properties: Record<string, any>;
};

export type StrictJsonCallArgs<T> = {
  model: string;
  /**
   * System instructions (English-only instructions, but output strings must match user language)
   */
  instructions: string;
  /**
   * The planner input you pass to the specialist, e.g.
   * "CURRENT_STEP_ID: step_0 | USER_MESSAGE: Ik heb..."
   */
  plannerInput: string;

  /**
   * OpenAI structured output parameters
   */
  schemaName: string;
  jsonSchema: StrictJsonSchema;

  /**
   * Zod validator for final safety check
   */
  zodSchema: z.ZodType<T>;

  /**
   * Model settings
   */
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;

  /**
   * Debug label that you can log upstream (e.g., specialist name)
   */
  debugLabel?: string;

  /**
   * Whether to prepend the global canvas glossary to the system prompt.
   * Keep this opt-in so utility/classifier calls do not pay the token cost.
   */
  includeGlossary?: boolean;
};

export type LLMUsage = {
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
  provider_available: boolean;
};

function stripMatchingQuotes(value: string): string {
  if (
    (value.startsWith("\"") && value.endsWith("\"")) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1).trim();
  }
  return value;
}

function extractApiKeyFromObject(value: Record<string, unknown>): string | null {
  for (const field of OPENAI_API_KEY_JSON_FIELDS) {
    const candidate = value[field];
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return null;
}

function normalizeOpenAIApiKey(rawValue: string | undefined): string {
  const value = typeof rawValue === "string" ? stripMatchingQuotes(rawValue.trim()) : "";
  if (!value) throw new Error("Missing env OPENAI_API_KEY");

  if (value.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new Error(
        "Invalid env OPENAI_API_KEY: expected raw key or JSON object containing OPENAI_API_KEY"
      );
    }

    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const apiKey = extractApiKeyFromObject(parsed as Record<string, unknown>);
      if (apiKey) return apiKey;
    }

    throw new Error(
      "Invalid env OPENAI_API_KEY: JSON secret missing OPENAI_API_KEY (or apiKey) field"
    );
  }

  return value;
}

export function __normalizeOpenAIApiKeyForTest(rawValue: string | undefined): string {
  return normalizeOpenAIApiKey(rawValue);
}

function getApiKey(): string {
  return normalizeOpenAIApiKey(process.env.OPENAI_API_KEY);
}

type OpenAIClientCache =
  | {
      client: OpenAIClient;
      apiKey: string;
      injected: false;
    }
  | {
      client: OpenAIClient;
      apiKey: "";
      injected: true;
    };

let _clientCache: OpenAIClientCache | null = null;
function getClient(): OpenAIClient {
  if (_clientCache?.injected) return _clientCache.client;
  const apiKey = getApiKey();
  if (_clientCache && !_clientCache.injected && _clientCache.apiKey === apiKey) {
    return _clientCache.client;
  }
  const client = new OpenAI({ apiKey });
  _clientCache = {
    client,
    apiKey,
    injected: false,
  };
  return client;
}

export function __setTestClient(client: OpenAIClient | null) {
  _clientCache = client
    ? {
        client,
        apiKey: "",
        injected: true,
      }
    : null;
}

export function __hasInjectedTestClient(): boolean {
  return _clientCache?.injected === true;
}

export function __getClientForTest(): OpenAIClient {
  return getClient();
}

function extractOutputText(resp: any): string {
  // Responses API provides output_text at top level
  if (typeof resp?.output_text === "string" && resp.output_text.trim().length) {
    return resp.output_text.trim();
  }

  // Fallback: attempt to reconstruct from output array
  const out = resp?.output;
  if (Array.isArray(out)) {
    for (const item of out) {
      const content = item?.content;
      if (Array.isArray(content)) {
        for (const c of content) {
          const t = c?.text;
          if (typeof t === "string" && t.trim().length) return t.trim();
        }
      }
    }
  }

  throw new Error("OpenAI response did not contain output_text");
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (e) {
    const trimmed = text.trim();
    if (trimmed !== text) return JSON.parse(trimmed);
    throw e;
  }
}

function normalizeUsageToken(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0) return null;
  return Math.round(value);
}

function usageFromResponse(resp: any): LLMUsage {
  const usage = resp?.usage || {};
  const input = normalizeUsageToken(usage?.input_tokens ?? usage?.prompt_tokens);
  const output = normalizeUsageToken(usage?.output_tokens ?? usage?.completion_tokens);
  const total =
    normalizeUsageToken(usage?.total_tokens) ??
    (input !== null && output !== null ? input + output : null);
  const providerAvailable = input !== null || output !== null || total !== null;
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: total,
    provider_available: providerAvailable,
  };
}

function mergeUsage(first: LLMUsage, second: LLMUsage): LLMUsage {
  const inputUnknown = first.input_tokens === null || second.input_tokens === null;
  const outputUnknown = first.output_tokens === null || second.output_tokens === null;
  const totalUnknown = first.total_tokens === null || second.total_tokens === null;
  const firstInput = first.input_tokens ?? 0;
  const secondInput = second.input_tokens ?? 0;
  const firstOutput = first.output_tokens ?? 0;
  const secondOutput = second.output_tokens ?? 0;
  const firstTotal = first.total_tokens ?? 0;
  const secondTotal = second.total_tokens ?? 0;
  return {
    input_tokens: inputUnknown ? null : firstInput + secondInput,
    output_tokens: outputUnknown ? null : firstOutput + secondOutput,
    total_tokens: totalUnknown ? null : firstTotal + secondTotal,
    provider_available: first.provider_available || second.provider_available,
  };
}

const GLOSSARY_DEBUG = process.env.LOCAL_DEV === "1" || process.env.GLOSSARY_DEBUG === "1";
const DEFAULT_TIMEOUT_MS = 25000;
const MAX_RETRIES = 2;
const RETRY_BACKOFF_MS = [500, 1200];
const NETWORK_ERROR_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENOTFOUND",
  "ECONNREFUSED",
  "EPIPE",
]);

function parseRetryAfterMs(value: unknown, msg: string): number | null {
  const raw = typeof value === "number" || typeof value === "string" ? String(value) : "";
  if (raw) {
    const n = Number(raw);
    if (!isNaN(n) && n > 0) {
      return n < 1000 ? Math.round(n * 1000) : Math.round(n);
    }
  }
  const fromMsg = msg.match(/retry after\s*(\d+(?:\.\d+)?)\s*(ms|s)?/i);
  if (fromMsg && fromMsg[1]) {
    const n = Number(fromMsg[1]);
    if (!isNaN(n) && n > 0) {
      const unit = (fromMsg[2] || "ms").toLowerCase();
      return unit === "s" ? Math.round(n * 1000) : Math.round(n);
    }
  }
  return null;
}

export function __parseRetryAfterMsForTest(value: unknown, msg: string): number | null {
  return parseRetryAfterMs(value, msg);
}

function getTimeoutMs(overrideMs?: number): number {
  if (typeof overrideMs === "number" && Number.isFinite(overrideMs) && overrideMs > 0) {
    return Math.round(overrideMs);
  }
  const raw = Number(process.env.LLM_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getErrorMessage(err: any): string {
  return (
    err?.message ||
    err?.error?.message ||
    err?.error?.toString?.() ||
    "OpenAI API error"
  );
}

function getErrorStatus(err: any): number | null {
  const status = err?.status ?? err?.response?.status ?? err?.error?.status;
  return typeof status === "number" ? status : null;
}

function getErrorCode(err: any): string | number | null {
  const code = err?.code ?? err?.error?.code ?? err?.error?.type ?? err?.type;
  return code ?? null;
}

function getErrorType(err: any): string | null {
  const type = err?.type ?? err?.error?.type;
  return typeof type === "string" ? type : null;
}

function isRateLimitError(err: any): boolean {
  const status = getErrorStatus(err);
  const code = getErrorCode(err);
  const type = getErrorType(err);
  return status === 429 || code === "rate_limit_exceeded" || type === "rate_limit_exceeded";
}

function isRetryableStatus(err: any): boolean {
  const status = getErrorStatus(err);
  return typeof status === "number" && status >= 500 && status < 600;
}

function isNetworkError(err: any): boolean {
  const code = err?.code ?? err?.cause?.code;
  return typeof code === "string" && NETWORK_ERROR_CODES.has(code);
}

function createTimeoutError(timeoutMs: number): Error {
  const err = new Error(`OpenAI request timed out after ${timeoutMs}ms`);
  (err as any).type = "timeout";
  (err as any).retry_action = "retry_same_action";
  (err as any).timeout_ms = timeoutMs;
  return err;
}

function isTimeoutError(err: any): boolean {
  return Boolean(err && err.type === "timeout");
}

function getRetryAfterMs(err: any, msg: string): number {
  const retryFromHeader =
    err?.response?.headers?.["retry-after"] ||
    err?.response?.headers?.["retry-after-ms"] ||
    err?.error?.headers?.["retry-after"];
  return parseRetryAfterMs(retryFromHeader, msg) ?? 1500;
}

async function createResponseWithTimeout(
  client: OpenAIClient,
  body: Record<string, unknown>,
  debugLabel?: string,
  timeoutMsOverride?: number
): Promise<any> {
  const timeoutMs = getTimeoutMs(timeoutMsOverride);
  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        controller.abort();
        reject(createTimeoutError(timeoutMs));
      }, timeoutMs);
    });
    return await Promise.race([
      client.responses.create(body as any, { signal: controller.signal, maxRetries: 0 }),
      timeoutPromise,
    ]);
  } catch (err: any) {
    if (controller.signal.aborted || isTimeoutError(err)) {
      const timeoutErr = createTimeoutError(timeoutMs);
      (timeoutErr as any).meta = { debugLabel };
      throw timeoutErr;
    }
    throw err;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

async function createResponseWithRetries(
  client: OpenAIClient,
  body: Record<string, unknown>,
  debugLabel?: string,
  timeoutMsOverride?: number
): Promise<any> {
  let attempt = 0;
  while (true) {
    try {
      return await createResponseWithTimeout(client, body, debugLabel, timeoutMsOverride);
    } catch (err: any) {
      if (isTimeoutError(err)) throw err;
      const msg = getErrorMessage(err);
      if (isRateLimitError(err)) {
        const retryAfterMs = getRetryAfterMs(err, msg);
        if (attempt < MAX_RETRIES) {
          await sleep(retryAfterMs);
          attempt += 1;
          continue;
        }
      } else if ((isRetryableStatus(err) || isNetworkError(err)) && attempt < MAX_RETRIES) {
        const backoffMs = RETRY_BACKOFF_MS[Math.min(attempt, RETRY_BACKOFF_MS.length - 1)];
        await sleep(backoffMs);
        attempt += 1;
        continue;
      }
      throw err;
    }
  }
}

async function callOnceStrictJson(args: Omit<StrictJsonCallArgs<any>, "zodSchema">) {
  const client = getClient();
  const instructionsWithGlossary = args.includeGlossary
    ? composeInstructionsWithGlossary(args.instructions)
    : args.instructions;
  if (GLOSSARY_DEBUG) {
    const preview = instructionsWithGlossary.slice(0, 300);
    console.error("[llm] GLOBAL_GLOSSARY present in prompt; preview:", preview.replace(/\n/g, " ").trim() + "...");
  }

  try {
    const resp = await createResponseWithRetries(client, {
      model: args.model,
      input: [
        { role: "system", content: instructionsWithGlossary },
        { role: "user", content: args.plannerInput },
      ],

      // ✅ IMPORTANT FIX:
      // In the Responses API, `response_format` moved to `text.format`.
      text: {
        format: {
          type: "json_schema",
          name: args.schemaName,
          strict: true,
          schema: args.jsonSchema,
        },
      },

      ...(args.model === "gpt-6-luna" ? { reasoning: { effort: "none" } } : {}),
      temperature: args.temperature ?? 0.2,
      top_p: args.topP ?? 1,
      max_output_tokens: args.maxOutputTokens ?? 2048,
    }, args.debugLabel, args.timeoutMs);

    const text = extractOutputText(resp);
    const parsed = safeJsonParse(text);
    const usage = usageFromResponse(resp);

    return { text, parsed, usage };
  } catch (e: any) {
    if (isTimeoutError(e)) {
      throw e;
    }
    const msg = getErrorMessage(e);
    const err = new Error(msg);
    const status = getErrorStatus(e);
    const code = getErrorCode(e);
    const type = getErrorType(e);
    const isRateLimited = isRateLimitError(e);
    if (isRateLimited) {
      const retryAfterMs = getRetryAfterMs(e, msg);
      (err as any).rate_limited = true;
      (err as any).retry_after_ms = retryAfterMs;
      (err as any).status = status;
      (err as any).code = code;
      (err as any).type = type;
    }
    (err as any).meta = { body: e, debugLabel: args.debugLabel };
    throw err;
  }
}

/**
 * Strict JSON call:
 * - Enforces json_schema strict at the source (prevents null/boolean drift)
 * - Validates with Zod
 * - On failure: 1 repair pass, same strict schema
 */
export async function callStrictJson<T>(
  args: StrictJsonCallArgs<T>
): Promise<{
  data: T;
  rawText: string;
  attempts: number;
  usage: LLMUsage;
}> {
  const debugLabel = args.debugLabel ?? args.schemaName;

  // Attempt 1
  const attempt1 = await callOnceStrictJson({
    model: args.model,
    instructions: args.instructions,
    includeGlossary: args.includeGlossary,
    plannerInput: args.plannerInput,
    schemaName: args.schemaName,
    jsonSchema: args.jsonSchema,
    temperature: args.temperature,
    topP: args.topP,
    maxOutputTokens: args.maxOutputTokens,
    timeoutMs: args.timeoutMs,
    debugLabel,
  });

  const parsed1 = args.zodSchema.safeParse(attempt1.parsed);
  if (parsed1.success) {
    return {
      data: parsed1.data,
      rawText: attempt1.text,
      attempts: 1,
      usage: attempt1.usage,
    };
  }

  // Repair pass (Attempt 2)
  const repairInstructions = `${args.instructions}

REPAIR MODE (HARD)
- You must fix the JSON to match the schema exactly.
- Output ONLY valid JSON. No extra keys. No markdown. No commentary.
- All fields required; never output null; use "".
- Enums must match exactly (including casing).
- proceed flags must be strings ("true"/"false") as specified.
`;

  const repairPlannerInput = `The previous output did not validate against the schema.

ZOD_ERROR:
${parsed1.error.toString()}

INVALID_JSON_OUTPUT:
${attempt1.text}

Now return a corrected JSON output that matches the schema exactly.`;

  const attempt2 = await callOnceStrictJson({
    model: args.model,
    instructions: repairInstructions,
    includeGlossary: args.includeGlossary,
    plannerInput: repairPlannerInput,
    schemaName: args.schemaName,
    jsonSchema: args.jsonSchema,
    temperature: args.temperature ?? 0.0, // make repair deterministic
    topP: args.topP ?? 1,
    maxOutputTokens: args.maxOutputTokens ?? 2048,
    timeoutMs: args.timeoutMs,
    debugLabel: `${debugLabel}:repair`,
  });

  const parsed2 = args.zodSchema.safeParse(attempt2.parsed);
  if (parsed2.success) {
    return {
      data: parsed2.data,
      rawText: attempt2.text,
      attempts: 2,
      usage: mergeUsage(attempt1.usage, attempt2.usage),
    };
  }

  const err = new Error(`Strict JSON call failed after repair pass for ${debugLabel}.`);
  (err as any).meta = {
    debugLabel,
    attempt1_text: attempt1.text,
    attempt1_zod_error: parsed1.error.toString(),
    attempt2_text: attempt2.text,
    attempt2_zod_error: parsed2.error.toString(),
  };
  throw err;
}
