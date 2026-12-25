import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { actions, outcomes, phases, reasons, signals, type Observation } from "../shared/widget_observation.js";
import { readBodyWithLimit } from "./observability.js";
import { normalizeBootstrapSessionId } from "./ordering_parity.js";
import { BOOTSTRAP_SESSION_REGISTRY_TTL_MS, VERSION } from "./server_config.js";
import { readSharedSession } from "./shared_session_store.js";

const count = z.number().int().min(0).max(10000);
const ms = z.number().int().min(0).max(86400000);
const observation: z.ZodType<Observation> = z.object({
  screen: z.enum(["welcome", "validation", "dream"]), phase: z.enum(phases), signal: z.enum(signals),
  response_seq: count.positive(), ordinal: count.positive(), elapsed_ms: ms, visible_ms: ms,
  widget_ms: ms, action_ref: z.number().int().min(0).max(36 ** 8 - 1).optional(),
  draft: z.boolean(), action: z.enum(actions).optional(), reason: z.enum(reasons).optional(),
  outcome: z.enum(outcomes).optional(), attempt: count.optional(), duration_ms: ms.optional(),
  transport: z.enum(["callTool", "bridge"]).optional(), statements: count.optional(),
  scores_filled: count.optional(), scores_total: count.optional(), video_seconds: count.optional(),
  media_error: count.max(4).optional(), viewport: z.enum(["small", "medium", "large"]).optional(),
  target: z.enum(["card", "headline", "outcomes", "time", "input", "video", "prompt", "scores", "statements"]).optional(),
}).strict().refine(e => (e.signal === "feedback") === Boolean(e.reason) &&
  e.visible_ms <= e.elapsed_ms && (e.scores_filled ?? 0) <= (e.scores_total ?? 0));

export const widgetBatch = z.object({
  session_id: z.string().max(40).refine(id => id !== "" && normalizeBootstrapSessionId(id) === id),
  instance: z.string().uuid(),
  base_matches: z.boolean().optional(),
  observations: z.array(observation).min(1).max(16),
}).strict();

// Independent of MCP quotas. No request headers, IPs, browser strings or raw bodies in logs.
const quotas = new Map<string, number>();
let minute = 0;
let remaining = 0;
function admit(session: string, n: number): boolean {
  const window = Math.floor(Date.now() / 60000);
  if (minute !== window) {
    minute = window;
    remaining = 1200;
    quotas.clear();
  }
  const next = (quotas.get(session) ?? 0) + n;
  if (remaining <= 0 || next > 600) return false;
  remaining--;
  quotas.set(session, next);
  return true;
}

export async function receiveWidgetObservations(req: IncomingMessage, res: ServerResponse) {
  // Sandboxed widget origins can be opaque. This write-only endpoint never accepts cookies as auth.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");
  const finish = (status: number, cause?: string) => {
    if (cause) console.warn(JSON.stringify({
      event: "widget_observation_rejected", version: VERSION, status, cause,
    }));
    return res.writeHead(status).end();
  };
  if (req.method !== "POST") return finish(405);
  if (process.env.WIDGET_DIAGNOSTICS === "0") return finish(403);
  if (!/^text\/plain(?:;|$)/i.test(req.headers["content-type"] ?? "")) return finish(415, "content_type");
  try {
    const raw = await readBodyWithLimit(req, 12288);
    const parsed = widgetBatch.safeParse(JSON.parse(raw.toString("utf8")));
    if (!parsed.success) return finish(400, "schema");
    const { session_id, instance, observations, base_matches } = parsed.data;
    if (!admit(session_id, observations.length)) return finish(429, "quota");
    const snapshot = await readSharedSession(session_id);
    if (!snapshot) return finish(403, "unknown_session");
    if (snapshot.updatedAtMs < Date.now() - BOOTSTRAP_SESSION_REGISTRY_TTL_MS) return finish(403, "expired_session");
    if (observations.some(e => e.response_seq > snapshot.lastResponseSeq)) return finish(403, "future_sequence");
    for (const e of observations) {
      console.info(JSON.stringify({
        event: "widget_observation", schema_version: 1, version: VERSION, session_id, instance, base_matches, ...e,
      }));
    }
    return finish(204);
  } catch (error) {
    if (error instanceof SyntaxError) return finish(400, "json");
    if ((error as { code?: string }).code === "body_too_large") return finish(413, "body_size");
    return finish(503, "ingestion_error");
  }
}
