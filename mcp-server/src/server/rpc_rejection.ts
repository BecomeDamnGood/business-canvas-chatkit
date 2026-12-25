import type { ServerResponse } from "node:http";
import {
  JSONRPCMessageSchema, JSONRPCRequestSchema, JSONRPCNotificationSchema,
  JSONRPCResultResponseSchema, JSONRPCErrorResponseSchema,
} from "@modelcontextprotocol/core";

export type RejectionDetails = Record<string, string | number>;
const methods = new Set([
  "initialize","notifications/initialized","ping","tools/list","tools/call","resources/list",
  "resources/read","resources/templates/list","prompts/list","prompts/get","server/discover",
  "notifications/cancelled","notifications/progress","logging/setLevel","tasks/list","tasks/get",
]);
export function describeRpcMethod(body: unknown): string {
  if (Array.isArray(body)) return "batch";
  const method = (body as {method?: unknown})?.method;
  return typeof method === "string" && methods.has(method) ? method : "other";
}

// These are server-defined messages, never arbitrary SDK exception text or error.data.
const invalidBody = "Bad Request: the request body is not a valid JSON-RPC message";
const fixedMessages = new Set([
  invalidBody,
  "Request aborted", "Parse error", "Parse error: Invalid JSON", "Parse error: Invalid JSON-RPC message",
  "Invalid Request: Server already initialized", "Invalid Request: Only one initialization request is allowed",
  "Bad Request: Server not initialized", "Bad Request: Mcp-Session-Id header is required",
  "Event store not configured", "Invalid event ID format",
]);
const unsupported = "Bad Request: Unsupported protocol version:";
const fields = new Set(["id","method","jsonrpc","params","result","error","code","message","_meta",
  "protocolVersion","clientInfo","capabilities","progressToken","requestId","name","arguments","uri"]);

function schemaDetails(body: unknown): RejectionDetails {
  const batch = Array.isArray(body) ? body : [body];
  const index = batch.findIndex(value => !JSONRPCMessageSchema.safeParse(value).success);
  if (index < 0) return {};
  const item = batch[index];
  const obj = item && typeof item === "object" ? item : {};
  const schema = "method" in obj ? ("id" in obj ? JSONRPCRequestSchema : JSONRPCNotificationSchema)
    : "result" in obj ? JSONRPCResultResponseSchema : "error" in obj ? JSONRPCErrorResponseSchema
    : JSONRPCRequestSchema;
  const parsed = schema.safeParse(item);
  const details: RejectionDetails = {rpc_invalid_index: index};
  details.rpc_shape = ["jsonrpc","id","method","params","result","error"].map(k =>
    k + "=" + (!(k in obj) ? "missing" : obj[k] === null ? "null" : Array.isArray(obj[k]) ? "array" : typeof obj[k])
  ).join(",");
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 8);
    details.rpc_schema_issues = issues.map(issue => {
      const path = issue.path.map(k => fields.has(String(k)) ? k : "other").join(".");
      return (path || "envelope") + "=" + issue.code;
    }).join(",");
    const extra = issues.flatMap(issue => issue.code === "unrecognized_keys" ? issue.keys : []);
    if (extra.length) details.rpc_unexpected_fields = extra.slice(0, 8).map(k => fields.has(k) ? k : "other").join(",");
  }
  return details;
}

// v2 reports a stable validation cell to onerror before writing the RPC error.
// Never copy the free-form suffix, headers, method arguments or error.data into logs.
const validationCells = new Set([
  "version-header-missing", "method-header-missing", "name-header-missing",
  "name-header-invalid-encoding", "name-header-mismatch", "method-header-mismatch",
  "header-body-version-mismatch", "initialize-with-modern-header", "envelope-invalid",
  "modern-header-without-claim", "notification-envelope-invalid", "notification-header-body-version-mismatch",
  "notification-method-header-mismatch", "empty-batch", "batch-with-modern-element",
  "batch-with-invalid-element", "invalid-json-rpc-body",
]);
export function validationCell(error: Error): string | undefined {
  const cell = /^Rejected inbound request \(([a-z-]+)\): /.exec(error.message)?.[1];
  return cell && validationCells.has(cell) ? cell : undefined;
}

function describeRejection(response: Buffer, protocol: string, body: unknown, cell?: string): RejectionDetails {
  const error = JSON.parse(response.toString("utf8"))?.error;
  const message = typeof error?.message === "string" ? error.message : "";
  const details: RejectionDetails = {
    rpc_error_message: fixedMessages.has(message) ? message :
      message.startsWith(unsupported) ? unsupported.slice(0,-1) :
      error?.code === -32022 ? "Unsupported protocol version" : cell ?? "unrecognized_error",
    rpc_protocol: !protocol ? "absent" : /^\d{4}-\d{2}-\d{2}$/.test(protocol) ? protocol : "non_date",
  };
  if (cell) details.rpc_validation_cell = cell;
  const envelope = error?.data?.envelope;
  if (cell && envelope) {
    const keys = ["_meta", "io.modelcontextprotocol/protocolVersion", "io.modelcontextprotocol/clientInfo",
      "io.modelcontextprotocol/clientCapabilities"];
    const fields = Array.isArray(envelope.missing) ? envelope.missing : [envelope.key];
    details.rpc_envelope_fields = fields.filter((key: unknown) => typeof key === "string" && keys.includes(key)).join(",");
    if (envelope.problem === "missing" || Array.isArray(envelope.missing)) details.rpc_envelope_issue = "missing";
  }
  if (Number.isSafeInteger(error?.code)) details.rpc_error_code = error.code;
  if (Array.isArray(body)) {
    details.rpc_batch_size = body.length;
    details.rpc_batch_methods = body.slice(0, 12).map(describeRpcMethod).join(",");
  }
  if (message === "Parse error: Invalid JSON-RPC message" || message === invalidBody || cell === "batch-with-invalid-element") Object.assign(details, schemaDetails(body));
  return details;
}

// The SDK can send an HTTP 400 without calling transport.send. Observe the actual
// JSON-RPC reply, including responses split over several writes, before 'finish'.
export function captureBadRequests(res: ServerResponse, protocol: string, body: () => unknown,
  record: (details: RejectionDetails) => void, cell?: () => string | undefined) {
  const chunks: Buffer[] = [];
  let size = 0;
  const limit = 8192;
  const capture = (chunk: unknown) => {
    if (res.statusCode !== 400 || size > limit) return;
    if (typeof chunk !== "string" && !(chunk instanceof Uint8Array)) return;
    size += Buffer.byteLength(chunk);
    if (size <= limit) chunks.push(Buffer.from(chunk));
  };
  const write = res.write.bind(res);
  const end = res.end.bind(res);
  res.write = (...args: unknown[]) => {
    capture(args[0]);
    return Reflect.apply(write, res, args);
  };
  res.end = (...args: unknown[]) => {
    if (res.statusCode === 400) {
      try {
        capture(args[0]);
        record(size > limit ? {rpc_error_message:"oversize_error"} :
          describeRejection(Buffer.concat(chunks), protocol, body(), cell?.()));
      } catch {
        record({rpc_error_message:"unreadable_error"});
      }
    }
    return Reflect.apply(end, res, args);
  };
}
