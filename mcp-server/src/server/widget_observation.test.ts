import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { actionReference, type Observation } from "../shared/widget_observation.js";
import { widgetBatch, receiveWidgetObservations } from "./widget_observation.js";
import { describeFault } from "../../ui/lib/widget_observation.js";
import { observationQuery } from "./observation_report.js";
import { inspectSessionItem, nextSharedResponseSeq, sessionRef, writeSharedSession } from "./shared_session_store.js";
import { timelines } from "./observation_timeline.js";
import { summarizeObservations } from "./observation_report.js";

const session_id = "bs_" + randomUUID();
const instance = randomUUID();
const event: Observation = {
  screen: "welcome", phase: "welcome", signal: "rendered", draft: false, response_seq: 2,
  elapsed_ms: 10, visible_ms: 0, widget_ms: 42, ordinal: 1,
};
const batch = { session_id, instance, observations: [event] };

test("only fixed signals, valid counts and explicitly submitted reasons", () => {
  const valid = (patch: Record<string,unknown>) =>
    widgetBatch.safeParse({...batch, observations: [{ ...event, ...patch }]}).success;
  assert.ok(valid({}));
  assert.ok(valid({signal:"feedback", reason:"time"}));
  for (const patch of [
    {reason:"time"}, {signal:"feedback"}, {signal:"feedback", reason:"free text"},
    {text:"PRIVATE"}, {action:"ACTION_DREAM_PRIVATE"}, {elapsed_ms:-1}, {visible_ms:11},
    {scores_filled:6, scores_total:5}, {screen:"unknown"}, {draft:"yes"}, {signal:"exit"},
  ]) assert.equal(valid(patch), false);
  assert.ok(!widgetBatch.safeParse({...batch, session_id:"abc"}).success);
  assert.ok(!widgetBatch.safeParse({...batch, observations:Array(17).fill(event)}).success);
  assert.ok(!widgetBatch.safeParse({...batch, raw:"anything"}).success);
});

test("joins use only the generated random suffix for the same registered action", () => {
  const id = "ca_1796102400123_action_start_abc12345";
  assert.equal(actionReference(id,"ACTION_START"),parseInt("abc12345",36));
  assert.equal(actionReference(id,"ACTION_TEXT_SUBMIT"),undefined);
  assert.equal(actionReference("ca_1796102400123_action_secret_abc12345","ACTION_SECRET"),undefined);
});

test("ingestion requires a current server session and a known response sequence", async t => {
  const logs: string[] = [];
  const rejects: string[] = [];
  t.mock.method(console, "warn", (line: string) => rejects.push(line));
  t.mock.method(console, "info", (line: string) => logs.push(line));
  const server = createServer(receiveWidgetObservations);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const post = (body: string) => fetch("http://127.0.0.1:" + address.port, {method:"POST",body});
  const send = () => post(JSON.stringify(batch));
  assert.equal((await send()).status,403);
  const snapshot = {sessionId: session_id,hostWidgetSessionId:"",epoch:1,lastResponseSeq:1,
    updatedAtMs:Date.now(),lastWidgetResult:{business_name:"PRIVATE"}};
  await writeSharedSession(snapshot);
  assert.equal((await send()).status,403);
  await writeSharedSession({...snapshot,lastResponseSeq:2,updatedAtMs:1});
  assert.equal((await send()).status,403);
  await writeSharedSession({...snapshot,lastResponseSeq:2});
  assert.equal((await post("not json")).status,400);
  assert.equal((await post("X".repeat(13000))).status,413);
  assert.equal((await post(JSON.stringify({...batch,text:"PRIVATE"}))).status,400);
  assert.equal(logs.length,0);
  assert.deepEqual(rejects.map(line => JSON.parse(line).cause),
    ["unknown_session","future_sequence","expired_session","json","body_size","schema"]);
  assert.ok(!rejects.join("").includes(session_id));
  assert.ok(!rejects.join("").includes("PRIVATE"));
  const [missing,future,expired] = rejects.map(line => JSON.parse(line));
  assert.equal(missing.session_ref,sessionRef(session_id));
  assert.equal(missing.store_state,"row_missing");
  assert.equal(future.stored_seq,1);
  assert.equal(future.response_seq,2);
  assert.ok(expired.session_age_ms > expired.ttl_ms);
  const fresh = "bs_" + randomUUID();
  await nextSharedResponseSeq(fresh, Date.now());
  assert.equal((await post(JSON.stringify({...batch,session_id:fresh,widget_version:"v506"}))).status,403);
  const incomplete = JSON.parse(rejects.at(-1)!);
  assert.equal(incomplete.store_state,"result_missing");
  assert.equal(incomplete.widget_version,"v506");
  assert.equal(incomplete.first_ordinal,1);
  assert.equal(incomplete.batch_size,1);
  const response = await send();
  assert.equal(response.status,204);
  assert.equal(response.headers.get("access-control-allow-origin"),"*");
  assert.equal(logs.length,1);
  assert.ok(!logs[0].includes("PRIVATE"));
  assert.equal(JSON.parse(logs[0]).event,"widget_observation");
  assert.equal((await post(JSON.stringify({...batch,base_matches:false}))).status,204);
  assert.equal(JSON.parse(logs[1]).base_matches,false);
  const fault = { ...event, screen:"validation", phase:"ready", signal:"runtime_error",
    error_kind:"null_access", error_class:"TypeError", source_line:28, source_column:3, frames:"28:3,27:1" };
  const details = {...batch,widget_version:"v506",observations:[fault],previous_failure:{first:1,last:3,status:403}};
  assert.equal((await post(JSON.stringify(details))).status,204);
  const received = JSON.parse(logs[2]);
  assert.equal(received.session_ref,missing.session_ref);
  assert.equal(received.frames,fault.frames);
  assert.equal(received.previous_failure.status,403);
  assert.equal(received.phase,"ready");
});

test("report separates unavailable data, no later step in range and self-reported reasons", () => {
  const [welcome,dream] = summarizeObservations([
    {session_id:"PRIVATE", welcome_base:"1"},
    {welcome_base:"1",welcome_observed:"1",welcome_startEnabled:"1"},
    {welcome_base:"1",welcome_further:"1",welcome_observed:"1",welcome_startClick:"1",welcome_feedback:"1",welcome_reason_time:"1"},
    {dream_base:"1",dream_observed:"1",dream_drafted:"1",dream_rejected:"1"},
    {dream_base:"1",dream_further:"1",dream_observed:"1",dream_drafted:"1",dream_submitted:"1"},
  ]);
  const metric = (section: typeof welcome, field: string) => {
    const row = section.counts.find(r => r.field === field)!;
    return [row.all,row.withoutLaterStep];
  };
  assert.deepEqual(metric(welcome,"base"),[3,2]);
  assert.deepEqual(metric(welcome,"noClientData"),[1,1]);
  assert.deepEqual(metric(welcome,"visibleNoClick"),[1,1]);
  assert.deepEqual(metric(welcome,"reason_time"),[1,0]);
  assert.deepEqual(metric(dream,"draftNoSubmit"),[1,1]);
  assert.deepEqual(metric(dream,"reason_technical"),[0,0]);
  assert.deepEqual(metric(dream,"noReason"),[2,1]);
  assert.ok(!JSON.stringify(welcome).includes("PRIVATE"));
});


test("timeline restores browser order, links identical retries individually and reports gaps", () => {
  const observation = {event:"widget_observation", session_id, instance, action:"ACTION_START", response_seq:"1"};
  const ack = {event:"run_step_action_liveness_ack", session_id, action_code:"ACTION_START", response_seq:"2"};
  const [timeline] = timelines([
    {...ack, action_ref:"456"}, {...ack, action_ref:"123"},
    {...observation, action_ref:"456", ordinal:"3", text:"PRIVATE"},
    {...observation, action_ref:"123", ordinal:"1", business_name:"PRIVATE"},
  ]);
  assert.deepEqual(timeline.widgets[0].map(r=>[r.link,r.gap]),[[2,undefined],[1,1]]);
  assert.ok(!JSON.stringify(timeline).includes(session_id));
  assert.ok(!JSON.stringify(timeline).includes("PRIVATE"));
});

test("fault detail is bounded, numeric and cannot contain text from the widget", () => {
  const err = new TypeError("Cannot read properties of null (reading PRIVATE)");
  err.stack = "TypeError: PRIVATE\n    at PRIVATE (https://host.invalid/PRIVATE:45:9)\nfn@file:///PRIVATE:33:21";
  const fault = describeFault(err);
  assert.equal(fault.error_class,"TypeError");
  assert.equal(fault.error_kind,"null_access");
  assert.equal(fault.frames,"45:9,33:21");
  assert.ok(!JSON.stringify(fault).includes("PRIVATE"));
  assert.equal(inspectSessionItem(session_id,{result_json:"PRIVATE"}).store.store_state,"result_invalid");
  for (const extra of [{frames:"PRIVATE"}, {source_line:-1}, {error_kind:"PRIVATE"}, {stack:"PRIVATE"}]) {
    assert.equal(widgetBatch.safeParse({...batch,observations:[{...event,...fault,...extra}]}).success,false);
  }
  assert.equal(widgetBatch.safeParse({...batch,widget_version:"PRIVATE"}).success,false);
});

test("validation reporting and timeline keep unmatched failures separate", () => {
  assert.ok(observationQuery().length <= 10000);
  const report = summarizeObservations([{validation_base:"1",v_observed:"1",v_uiError:"1"}]);
  const validation = report.find(r => r.screen === "validation")!;
  assert.equal(validation.counts.find(r => r.field === "uiError")?.withoutLaterStep,1);
  const session_ref = sessionRef(session_id);
  const rows = timelines([
    {event:"widget_observation_rejected",session_ref,store_state:"row_missing",text:"PRIVATE"},
    {event:"run_step_response",session_ref,session_id,correlation_id:"PRIVATE",observation_screen:"validation"},
    {event:"run_step_action_liveness_dispatch",session_id,correlation_id:"PRIVATE",action_code:"ACTION_START",action_ref:"12"},
    {event:"mcp_request_timeout",session_id,correlation_id:"PRIVATE",stage:"sdk_send"},
    {event:"widget_observation_rejected",session_ref:"unknown",cause:"unknown_session"},
  ]);
  assert.equal(rows.length,2);
  assert.deepEqual(rows[0].events.map(e => e.event),["widget_observation_rejected","mcp_request_timeout"]);
  assert.equal(rows[0].events[1].link,1);
  assert.equal(rows[1].linked,false);
  assert.ok(!JSON.stringify(rows).includes("PRIVATE"));
});
