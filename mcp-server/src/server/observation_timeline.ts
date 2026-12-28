import { describeAttempts } from "./observation_attempts.js";
import { sessionRef } from "./shared_session_store.js";
import { actions, outcomes } from "../shared/widget_observation.js";
import { REPORT_STEP_ORDER } from "./reports_analytics.js";

type Row = Record<string, string>;
const widgetFields = [
  "screen", "phase", "signal", "action", "attempt", "outcome", "reason", "ordinal", "widget_ms",
  "elapsed_ms", "visible_ms", "draft", "target", "transport", "duration_ms", "viewport",
  "widget_version", "version", "source_kind", "source_line", "source_column", "frames",
  "error_class", "error_kind", "previous_failure.first", "previous_failure.last", "previous_failure.status",
  "statements", "scores_filled", "scores_total", "video_seconds", "media_error",
];
const diagnosticFields = [
  "version","response_seq","widget_version","screen","phase","cause","status","issue","field","failure",
  "signals","attempts","first_ordinal","last_ordinal","first_signal","last_signal","batch_size","widget_ms",
  "store_state","stored","stored_seq","updated_at_ms","expires_at_s","session_age_ms","ttl_ms",
  "rpc_method","rpc_result","stage","stage_ms","request_ms","completed_ms","timed_out","timeout_ms",
  "rpc_error_code","rpc_error_message","rpc_protocol","rpc_batch_size","rpc_batch_methods",
  "rpc_validation_cell","rpc_envelope_fields","rpc_envelope_issue",
  "rpc_invalid_index","rpc_schema_issues","rpc_unexpected_fields","rpc_shape",
  "http_status","headers_sent","writable_ended","finished","destroyed","failure_source","failure_stage","failure_class",
];
const extra = [...new Set([...widgetFields, ...diagnosticFields])].filter(k => k !== "event" && k !== "response_seq");
export const timelineQuery = `fields @timestamp, event, session_id, instance, response_seq, action_ref,
  step_id, ack_status, reason_code, action_code, observation_screen, server_duration_ms, correlation_id,
  rejection_detail, validation_state, validation_final_present, validation_input_present, rebase_applied,
  session_ref, instance_ref, ${extra.join(", ")}
| filter event in ["widget_observation","run_step_action_liveness_dispatch","run_step_action_liveness_ack","run_step_response",
    "widget_observation_rejected","session_snapshot_write","mcp_request_timeout","mcp_response_finished",
    "mcp_response_closed_early","mcp_trace_error"]
  and ((ispresent(session_id) and session_id != "") or ispresent(session_ref)
    or (event="mcp_response_finished" and http_status=400)
    or event in ["mcp_request_timeout","mcp_response_closed_early","mcp_trace_error","widget_observation_rejected"])
| sort @timestamp asc`;

// Browser order and log ingestion time are separate clocks. Join only on a unique action reference.
export function timelines(rows: Row[]) {
  const sessions = new Map<string, Row[]>();
  // Do not attribute an unlinked failure to a nearby session by timestamp.
  const byRef = new Map<string,string>();
  for (const row of rows) {
    if (row.session_id && !byRef.has(row.session_ref || "")) {
      byRef.set(row.session_ref || sessionRef(row.session_id), row.session_id);
    }
  }
  for (const [i,row] of rows.entries()) {
    const key = row.session_id || (row.session_ref && (byRef.get(row.session_ref) || row.session_ref)) || "unknown-" + (row.correlation_id || i);
    if (!sessions.has(key)) sessions.set(key, []);
    sessions.get(key)!.push(row);
  }
  const output = [];
  for (const session of sessions.values()) {
    const responses = session.filter(r => r.event === "run_step_response");
    const observations = session.filter(r => r.event === "widget_observation");
    const dispatches = session.filter(r => r.event === "run_step_action_liveness_dispatch");
    const diagnostics = session.filter(r => !["run_step_response","widget_observation",
      "run_step_action_liveness_dispatch","run_step_action_liveness_ack"].includes(r.event));
    if (!observations.length && !responses.some(r => r.observation_screen) &&
        !diagnostics.some(r => r.http_status === "400" || !["session_snapshot_write","mcp_response_finished"].includes(r.event))) continue;
    const requests = [...new Set(session.map(r => r.correlation_id).filter(Boolean))];
    const request = (r: Row) => r.correlation_id ? requests.indexOf(r.correlation_id) + 1 : undefined;
    const instances = [...new Set(observations.map(r => r.instance))];
    const instanceRefs = instances.map(id => id ? sessionRef(id) : "");
    const refs = new Map<string,number>();
    function reference(r: Row) {
      if (r.action_ref == null || r.action_ref === "") return undefined;
      const key = (r.action || r.action_code) + "/" + r.action_ref;
      if (!refs.has(key)) refs.set(key,refs.size + 1);
      return refs.get(key);
    }
    const acknowledgements = session.filter(r => r.event === "run_step_action_liveness_ack");
    const server = acknowledgements.map(ack => {
      const response = responses.find(r => r.correlation_id === ack.correlation_id);
      return {
        utc: ack["@timestamp"], request: request(ack), seq: Number(ack.response_seq), link: reference(ack),
        step: REPORT_STEP_ORDER.find(s => s.id === ack.step_id)?.id ?? "other",
        screen: response?.observation_screen || undefined,
        detail: outcomes.find(o => o === response?.rejection_detail),
        validation_state: response?.validation_state, validation_final_present: response?.validation_final_present,
        validation_input_present: response?.validation_input_present, rebase_applied: response?.rebase_applied,
        action: actions.find(a => a === ack.action_code) ?? "other",
        status: ack.ack_status, outcome: outcomes.find(o => o === ack.reason_code),
        server_ms: response?.server_duration_ms ? Number(response.server_duration_ms) : undefined,
      };
    });
    const widgets = instances.map(instance => {
      let previous = 0;
      return observations.filter(r => r.instance === instance)
        .sort((a,b) => Number(a.ordinal) - Number(b.ordinal))
        .map(row => {
          const gap = Number(row.ordinal) - previous - 1;
          previous = Number(row.ordinal);
          return {
            seq: Number(row.response_seq), link: reference(row), gap: gap > 0 ? gap : undefined,
            ...Object.fromEntries(widgetFields.filter(key => row[key] !== undefined).map(key => [key, row[key]])),
          };
        });
    });
    const events = diagnostics.map(row => {
      const dispatch = row.correlation_id && dispatches.find(d => d.correlation_id === row.correlation_id);
      return {
        link: dispatch ? reference(dispatch) : undefined,
        event: row.event, utc: row["@timestamp"], request: request(row),
        widget: row.instance_ref ? instanceRefs.indexOf(row.instance_ref) + 1 || undefined : undefined,
        ...Object.fromEntries(diagnosticFields.filter(key => row[key] !== undefined).map(key => [key, row[key]])),
      };
    });
    const attempts = describeAttempts(observations, acknowledgements, responses, reference);
    output.push({attempts, session:output.length + 1, linked: session.some(row => Boolean(row.session_id)), server, widgets, events});
  }
  return output;
}
