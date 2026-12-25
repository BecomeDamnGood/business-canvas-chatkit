import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { actionReference, type Observation } from "../shared/widget_observation.js";
import { widgetBatch, receiveWidgetObservations } from "./widget_observation.js";
import { writeSharedSession } from "./shared_session_store.js";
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
  const response = await send();
  assert.equal(response.status,204);
  assert.equal(response.headers.get("access-control-allow-origin"),"*");
  assert.equal(logs.length,1);
  assert.ok(!logs[0].includes("PRIVATE"));
  assert.equal(JSON.parse(logs[0]).event,"widget_observation");
  assert.equal((await post(JSON.stringify({...batch,base_matches:false}))).status,204);
  assert.equal(JSON.parse(logs[1]).base_matches,false);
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
