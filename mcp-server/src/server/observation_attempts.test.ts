import test from "node:test";
import assert from "node:assert/strict";
import { ACTIONCODE_REGISTRY } from "../core/actioncode_registry.js";
import { STEP_REGISTRY_ORDER } from "../steps/step_registry.js";
import { actionReference, actions, screens, observationScreen } from "../shared/widget_observation.js";
import { widgetBatch } from "./widget_observation.js";
import { timelines } from "./observation_timeline.js";
import { randomUUID } from "node:crypto";

const session_id = "bs_" + randomUUID();
const instance = randomUUID();
const action = "ACTION_STRATEGY_EXAMPLES_CHOOSE_FOR_ME";

test("the browser, server schema and registry agree for every interactive step and action", () => {
  assert.deepEqual([...screens], ["welcome","validation",...STEP_REGISTRY_ORDER.slice(1)]);
  assert.equal(observationScreen("step_0","prestart"),"welcome");
  assert.equal(observationScreen("step_0","interactive"),"validation");
  assert.equal(observationScreen("PRIVATE","interactive"),undefined);
  for (const [code,entry] of Object.entries(ACTIONCODE_REGISTRY.actions)) {
    if (code === "ACTION_STEP0_PREWARM") continue;
    const screen = entry.step === "system" ? "welcome" : observationScreen(entry.step,"interactive");
    assert.ok(actions.some(a=>a===code),code);
    const action_ref = actionReference("ca_1796102400123_"+code.toLowerCase()+"_abcd0123",code);
    assert.ok(action_ref,code);
    const result = widgetBatch.safeParse({session_id,instance,observations:[{
      screen,phase:"other",signal:"click",action:code,action_ref,attempt:1,
      draft:false,response_seq:1,ordinal:1,elapsed_ms:0,visible_ms:0,widget_ms:0,
    }]});
    assert.ok(result.success,code);
  }
});

const ui = (signal:string, ordinal:number, attempt:string, ref:string, seq="1") => ({
  event:"widget_observation",session_id,instance,screen:"strategy",phase:"other",signal,
  ordinal:String(ordinal),attempt,action,action_ref:ref,response_seq:seq,
});
const ack = {event:"run_step_action_liveness_ack",session_id,correlation_id:"request",
  action_code:action,action_ref:"2",response_seq:"2",ack_status:"accepted"};
const expected = {event:"run_step_response", session_id, correlation_id:"request", observation_screen:"strategy"};
const success = [
  ui("click",5,"2","2"),ui("dispatch",6,"2","2"),ui("received",7,"2","2"),
  ui("rendered",8,"","2","2"),ui("accepted",9,"2","2"),ui("result_visible",10,"","2","2"),ack,expected,
];

test("a later visible result is linked only to the same control after a measured failure", () => {
  const [timeline] = timelines([
    ui("click",1,"1","1"),ui("dispatch",2,"1","1"),
    {...ui("call_failed",3,"1","1"),error_kind:"network"},
    ...success,ui("disabled_press",11,"3","3"),
  ].reverse());
  const [first,second,third] = timeline.attempts;
  assert.equal(first.outcome,"call_failed");
  assert.equal(first.reason,"network");
  assert.equal(first.laterVisibleAttempt,2);
  assert.equal(second.outcome,"visible_response");
  assert.equal(second.link,timeline.server[0].link);
  assert.equal(third.outcome,"disabled_press");
  assert.equal(third.dispatched,false);
  assert.equal(third.laterVisibleAttempt,undefined);
});

test("no success inferred from server alone, stale responses, overlapping requests or missing measurements", () => {
  const visible = success[5];
  for (const rows of [
    success.filter(x=>x!==visible), success.filter(x=>x!==expected), success.filter(x=>x!==ack), [...success,ack],
    [...success.slice(0,5),ack,expected,{...visible,response_seq:"3"}],
    [...success.slice(0,5),ack,expected,{...visible,instance:randomUUID()}],
    [...success.slice(0,5),ack,expected,{...visible,action_ref:"9"}],
  ]) assert.equal(timelines(rows)[0].attempts[0].outcome,"unconfirmed");
  const [timeline] = timelines([ui("click",1,"1","1"),ui("timeout",7,"1","1"),...success]);
  assert.equal(timeline.attempts[0].laterVisibleAttempt,undefined);
  assert.equal(timeline.attempts[0].outcome,"timeout");
});

test("rejection, incomplete input and absent feedback stay distinct", () => {
  const [timeline] = timelines([
    {...ui("enter_submit",1,"1","1"),action:"ACTION_TEXT_SUBMIT"},
    {...ui("submit_blocked",2,"1","1"),action:"ACTION_TEXT_SUBMIT",outcome:"empty"},
    ui("click",3,"2","2"),ui("dispatch",4,"2","2"),
    {...ack,ack_status:"rejected",reason_code:"invalid_state"},
    {event:"run_step_response",session_id,correlation_id:"request",rejection_detail:"missing_or_mismatched_suggestion_snapshot"},
    ui("click",5,"3","3"),
  ]);
  assert.equal(timeline.server[0].detail,"missing_or_mismatched_suggestion_snapshot");
  assert.deepEqual(timeline.attempts.map(x=>[x.outcome,x.reason]),[
    ["submit_blocked","empty"],["server_rejected","missing_or_mismatched_suggestion_snapshot"],["unconfirmed",undefined],
  ]);
});

test("an unexpected screen and a rejected delivery cannot confirm success", () => {
  const [timeline] = timelines([...success.filter(x=>x!==expected),
    {event:"run_step_response", session_id, correlation_id:"request", observation_screen:"targetgroup"},
    {event:"widget_observation_rejected", session_id, cause:"expired_session", status:"403"},
  ]);
  assert.equal(timeline.attempts.length,1);
  assert.equal(timeline.attempts[0].outcome,"screen_mismatch");
  assert.equal(timeline.attempts[0].expected,"targetgroup");
  assert.equal(timeline.attempts[0].visible,"strategy");
  assert.equal(timeline.events[0].event,"widget_observation_rejected");
});
