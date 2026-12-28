import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { errorClasses, errorKinds, actions, outcomes, phases, screens, reasons, signals, type Observation } from "../shared/widget_observation.js";
import { readBodyWithLimit } from "./observability.js";
import { normalizeBootstrapSessionId } from "./ordering_parity.js";
import { BOOTSTRAP_SESSION_REGISTRY_TTL_MS, VERSION } from "./server_config.js";
import { lookupSharedSession, sessionRef } from "./shared_session_store.js";

const count = z.number().int().min(0).max(10000);
const ms = z.number().int().min(0).max(86400000);
const observation: z.ZodType<Observation> = z.object({
  error_class: z.enum(errorClasses).optional(), error_kind: z.enum(errorKinds).optional(),
  source_kind: z.enum(["document", "other", "unknown"]).optional(),
  source_line: count.max(9999999).positive().optional(), source_column: count.max(9999999).positive().optional(),
  frames: z.string().max(79).regex(/^\d{1,7}:\d{1,7}(,\d{1,7}:\d{1,7}){0,4}$/).optional(),
  screen: z.enum(screens), phase: z.enum(phases), signal: z.enum(signals),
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
  previous_failure: z.object({
    first: count.positive(), last: count.positive(), status: count.max(599),
  }).strict().optional(),
  widget_version: z.string().regex(/^v[0-9]{1,9}$/).optional(),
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
  const context: Record<string, unknown> = {};
  const finish = (status: number, cause?: string) => {
    if (cause) console.warn(JSON.stringify({
      event: "widget_observation_rejected", version: VERSION, status, cause, ...context,
    }));
    return res.writeHead(status).end();
  };
  if (req.method !== "POST") return finish(405);
  if (process.env.WIDGET_DIAGNOSTICS === "0") return finish(403);
  if (!/^text\/plain(?:;|$)/i.test(req.headers["content-type"] ?? "")) return finish(415, "content_type");
  try {
    const raw = await readBodyWithLimit(req, 12288);
    const parsed = widgetBatch.safeParse(JSON.parse(raw.toString("utf8")));
    if (!parsed.success) {
      // Only a schema-owned field name, never an unknown key or the failing value.
      const issue = parsed.error.issues[0];
      context.issue = issue.code;
      context.field = issue.path.filter(p => typeof p === "string").join(".") || "batch";
      return finish(400, "schema");
    }
    const { session_id, instance, observations, base_matches, widget_version, previous_failure } = parsed.data;
    const first = observations[0];
    const last = observations[observations.length - 1];
    const session_ref = sessionRef(session_id);
    Object.assign(context, {
      session_ref, previous_failure, instance_ref: sessionRef(instance), widget_version, batch_size: observations.length,
      first_ordinal: first.ordinal, last_ordinal: last.ordinal, screen: first.screen, phase: first.phase,
      first_signal: first.signal, last_signal: last.signal, widget_ms: last.widget_ms,
      signals: observations.map(e => e.signal).join(","),
      response_seq: Math.max(...observations.map(e => e.response_seq)),
    });
    if (!admit(session_id, observations.length)) return finish(429, "quota");
    // Retain bounded, unverified attempt metadata on a rejected batch, never
    // fold it into accepted observations or revive an expired session.
    const rejectedAttempts = observations.filter(e => e.attempt != null).map(e =>
      [e.ordinal, e.attempt, e.signal, e.action, e.action_ref, e.outcome, e.error_kind].join("/"));
    if (rejectedAttempts.length) context.attempts = rejectedAttempts.join(",");
    const { snapshot, store } = await lookupSharedSession(session_id);
    Object.assign(context, store, { ttl_ms: BOOTSTRAP_SESSION_REGISTRY_TTL_MS });
    if (snapshot) context.session_age_ms = Date.now() - snapshot.updatedAtMs;
    if (!snapshot) return finish(403, "unknown_session");
    if (snapshot.updatedAtMs < Date.now() - BOOTSTRAP_SESSION_REGISTRY_TTL_MS) return finish(403, "expired_session");
    if (observations.some(e => e.response_seq > snapshot.lastResponseSeq)) return finish(403, "future_sequence");
    for (const e of observations) {
      console.info(JSON.stringify({
        event: "widget_observation", schema_version: 1, version: VERSION, session_id, session_ref, instance, widget_version, base_matches,
        ...(e === first && previous_failure ? { previous_failure } : {}), ...e,
      }));
    }
    return finish(204);
  } catch (error) {
    if (error instanceof SyntaxError) return finish(400, "json");
    if ((error as { code?: string }).code === "body_too_large") return finish(413, "body_size");
    const name = (error as Error)?.name;
    context.failure = ["ThrottlingException","ProvisionedThroughputExceededException","TimeoutError",
      "AccessDeniedException","ResourceNotFoundException","InternalServerError"].includes(name) ? name : "other";
    return finish(503, "ingestion_error");
  }
}
