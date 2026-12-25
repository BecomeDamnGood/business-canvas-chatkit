import type { ServerResponse } from "node:http";
import { logStructuredEvent } from "./observability.js";
import { normalizeBootstrapSessionId } from "./ordering_parity.js";
import { captureBadRequests, describeRpcMethod, validationCell, type RejectionDetails } from "./rpc_rejection.js";
import { VERSION } from "./server_config.js";
import { sessionRef } from "./shared_session_store.js";

type Stage = "read_body" | "simulated_delay" | "connect" | "sdk_dispatch" | "tool_entered"
  | "idempotency_check" | "stale_check" | "load_step" | "run_step" | "allocate_sequence"
  | "build_result" | "write_snapshot" | "complete_action" | "fallback" | "select_render_source"
  | "build_content" | "tool_returned" | "sdk_send" | "sdk_sent" | "handler_done";

// One per HTTP exchange. A server-side finish does not establish receipt in the widget.
export class RequestTrace {
  private readonly start = performance.now();
  private stage: Stage = "read_body";
  private since = this.start;
  private times: Partial<Record<Stage, number>> = {};
  private session = "";
  private failure?: { failure_stage: Stage; failure_class: string; failure_source: string };
  private timedOut = false;
  private rpc = "unknown";
  private protocol = "absent";
  private result = "none";
  private cell?: string;
  private rejection?: RejectionDetails;
  private body?: unknown;

  constructor(readonly correlationId: string, private traceId: string, private res: ServerResponse) {
    res.once("finish", () => {
      this.body = undefined;
      this.emit("mcp_response_finished");
    });
    res.once("close", () => {
      if (!res.writableFinished) this.emit("mcp_response_closed_early", true);
    });
    res.once("error", err => this.fail("response", err));
  }

  bind(id: string) {
    this.session = normalizeBootstrapSessionId(id) || this.session;
  }

  watchBadRequests(protocol: string) {
    this.protocol = !protocol ? "absent" : /^\d{4}-\d{2}-\d{2}$/.test(protocol) ? protocol : "non_date";
    captureBadRequests(this.res, protocol, () => this.body, details => { this.rejection = details; }, () => this.cell);
  }

  method(body: unknown) {
    this.body = body;
    this.rpc = describeRpcMethod(body);
  }

  mark(stage: Stage) {
    const now = performance.now();
    this.times[this.stage] = (this.times[this.stage] ?? 0) + Math.round(now - this.since);
    this.stage = stage;
    this.since = now;
  }

  send(message: unknown) {
    const rpc = message as {error?: unknown; result?: {isError?: boolean}};
    this.result = rpc?.error ? "rpc_error" : rpc?.result?.isError ? "tool_error" : rpc?.result ? "result" : "other";
    this.mark("sdk_send");
  }

  fail(source: "sdk" | "send" | "response" | "handler" | "step", error: unknown) {
    if (source === "sdk" && error instanceof Error) this.cell ??= validationCell(error);
    if (this.failure?.failure_source === source) return;
    const name = (error as Error)?.name;
    const failure_class = ["Error","TypeError","SyntaxError","RangeError","TimeoutError","AbortError","McpError","ProtocolError","ZodError"]
      .find(c => c === name) ?? "other";
    this.failure = {failure_stage: this.stage, failure_class, failure_source: source};
    this.emit("mcp_trace_error", true);
  }

  timeout(ms: number, method: string | undefined) {
    this.timedOut = true;
    this.emit("mcp_request_timeout", true, {timeout_ms: ms, method});
  }

  private emit(event: string, warn = false, details: Record<string, unknown> = {}) {
    const now = performance.now();
    logStructuredEvent(warn ? "warn" : "info", event,
      {correlation_id: this.correlationId, trace_id: this.traceId, session_id: this.session},
      {
        version: VERSION, session_ref: this.session ? sessionRef(this.session) : undefined,
        rpc_protocol: this.protocol, rpc_method: this.rpc, rpc_result: this.result, stage: this.stage,
        stage_ms: Math.round(now - this.since), request_ms: Math.round(now - this.start),
        completed_ms: JSON.stringify(this.times), timed_out: this.timedOut,
        headers_sent: this.res.headersSent, writable_ended: this.res.writableEnded,
        finished: this.res.writableFinished, destroyed: this.res.destroyed,
        http_status: this.res.headersSent ? this.res.statusCode : undefined,
        ...this.failure, ...this.rejection, ...details,
      });
  }
}
