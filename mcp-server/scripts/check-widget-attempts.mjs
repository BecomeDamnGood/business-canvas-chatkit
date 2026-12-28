// Local, isolated browser check. No ChatGPT or AWS calls. Requires Playwright.
// Run after the UI build, with NODE_ENV=test and ts-node/esm (see widget-metingen.md).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { receiveWidgetObservations } from "../src/server/widget_observation.ts";
import { writeSharedSession } from "../src/server/shared_session_store.ts";
import { timelines } from "../src/server/observation_timeline.ts";
import { actionReference } from "../src/shared/widget_observation.ts";

assert.equal(process.env.NODE_ENV, "test");
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH});
const server = createServer(receiveWidgetObservations);
const rows = [];
const log = console.info;
const html = readFileSync(new URL("../ui/step-card.bundled.html", import.meta.url), "utf8")
  .replaceAll("__UI_VERSION__", "v0").replaceAll("__WIDGET_BASE__", "https://fixture.invalid/")
  .replaceAll("__BSC_DIAGNOSTICS__", "on");
const steps = [
  ["welcome", "ACTION_START"], ["validation", "ACTION_STEP0_READY_START"],
  ["dream", "ACTION_DREAM_INTRO_START_EXERCISE"], ["purpose", "ACTION_PURPOSE_INTRO_EXPLAIN_MORE"],
  ["bigwhy", "ACTION_BIGWHY_INTRO_GIVE_EXAMPLE"], ["role", "ACTION_ROLE_INTRO_GIVE_EXAMPLES"],
  ["entity", "ACTION_ENTITY_INTRO_FORMULATE"], ["strategy", "ACTION_STRATEGY_EXAMPLES_CHOOSE_FOR_ME"],
  ["targetgroup", "ACTION_TARGETGROUP_INTRO_EXPLAIN_MORE"], ["productsservices", "ACTION_PRODUCTSSERVICES_CONFIRM"],
  ["rulesofthegame", "ACTION_RULES_CONFIRM_ALL"], ["presentation", "ACTION_PRESENTATION_MAKE"],
];
const errors = [];
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const endpoint = "http://127.0.0.1:" + server.address().port;
  console.info = line => rows.push(JSON.parse(line));
  for (const [screen, action] of steps) {
    const page = await browser.newPage();
    page.setDefaultTimeout(3000);
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", async route => {
      const req = route.request();
      if (req.url() === "https://fixture.invalid/") return route.fulfill({contentType:"text/html", body:html});
      if (req.url() !== "https://fixture.invalid/api/widget-observations") return route.abort();
      const res = await fetch(endpoint, {method:"POST", body:req.postData()});
      if (!res.ok) errors.push("ingestion " + res.status);
      return route.fulfill({status:res.status});
    });
    const session_id = "bs_" + randomUUID();
    await writeSharedSession({sessionId:session_id,hostWidgetSessionId:"",epoch:1,lastResponseSeq:5,
      updatedAtMs:Date.now(),lastWidgetResult:{ok:true}});

    await page.addInitScript(({screen,action,session_id}) => {
      const current_step = ["welcome","validation"].includes(screen) ? "step_0" : screen;
      const state = {bootstrap_session_id:session_id,bootstrap_epoch:1,response_seq:1,current_step,
        ui_gate_status:"ready",ui_bootstrap_status:"ready",ui_strings_status:"ready",language:"nl",resolved_language:"nl"};
      const start = screen === "welcome";
      const result = {ok:true,tool:"run_step",current_step_id:current_step,specialist:{action:"ASK",message:"test"},state,
        ui:{view:{mode:start?"prestart":"interactive"},action_contract:{actions:[
          {role:start?"start":"choice",action_code:action,label:"Test",surface:start?"primary":"choice"}]}}};
      window.calls = [];
      window.openai = {toolOutput:{result},widgetState:{},setWidgetState(s){this.widgetState=s},
        async callTool(name,args){
          const id = args.state.__client_action_id;
          window.calls.push({name,action:args.user_message,id});
          if (window.calls.length === 1) throw new TypeError("Failed to fetch PRIVATE");
          const live = {ack_status:"accepted",state_advanced:true,action_code_echo:action,client_action_id_echo:id};
          const ui = start ? {view:{mode:"interactive"},action_contract:{actions:[
            {role:"choice",action_code:"ACTION_STEP0_READY_START",label:"Verder",surface:"choice"}]}} : result.ui;
          return {structuredContent:{result:{...result,...live,ui,state:{...state,response_seq:2,ui_action_liveness:live}}}};
        }};
    }, {screen,action,session_id});
    await page.goto("https://fixture.invalid/");
    const button = page.locator('[data-bsc-action-code="' + action + '"]');
    await button.click();
    await page.waitForTimeout(450);
    await button.press("Enter");
    await page.waitForTimeout(500);
    const calls = await page.evaluate(() => window.calls);
    assert.deepEqual(calls.map(c=>c.action),[action,action],screen);
    const observations = rows.filter(r=>r.session_id===session_id);
    const clicks = observations.filter(r=>r.signal==="click");
    assert.equal(clicks.length,2,screen);
    assert.equal(new Set(clicks.map(x=>x.action_ref)).size,2);
    for (const [i,c] of calls.entries()) {
      assert.equal(c.name,"run_step");
      assert.equal(clicks[i].action_ref,actionReference(c.id,action));
      assert.equal(clicks[i].screen,screen);
    }
    const ack = {event:"run_step_action_liveness_ack",session_id,correlation_id:"request",action_code:action,
      action_ref:clicks[1].action_ref,ack_status:"accepted",response_seq:2};
    const response = {event:"run_step_response",session_id,correlation_id:"request",
      observation_screen:screen === "welcome" ? "validation" : screen};
    const [timeline] = timelines([...observations,ack,response].map(row=>
      Object.fromEntries(Object.entries(row).map(([k,v])=>[k,String(v)]))));
    assert.deepEqual(timeline.attempts.map(a=>a.outcome),["call_failed","visible_response"],
      screen + " " + JSON.stringify(timeline.attempts));
    assert.equal(timeline.attempts[1].visible,screen === "welcome" ? "validation" : screen);
    assert.equal(timeline.attempts[0].reason,"network");
    assert.equal(timeline.attempts[0].laterVisibleAttempt,2);
    assert.ok(!JSON.stringify(rows).includes("PRIVATE"));
    if (screen === "strategy") {
      const box = await button.boundingBox();
      await button.evaluate(b => { b.disabled = true; });
      await page.mouse.click(box.x+box.width/2, box.y+box.height/2);
      await page.waitForTimeout(350);
      const presses = rows.filter(r=>r.session_id===session_id && r.signal==="disabled_press");
      assert.equal(presses.length,1);
      assert.equal(presses[0].attempt,3);
      assert.equal(await page.evaluate(()=>window.calls.length),2);
      await button.evaluate(b => { b.disabled = false; });
      await page.locator("#observationControls input").uncheck();
      const before = rows.length;
      await button.click();
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(()=>window.calls.length),3);
      assert.equal(rows.length,before,"opt-out must also work on later steps");
    }
    await page.close();
    log(screen,"OK");
  }
  assert.deepEqual(errors,[]);
} finally {
  console.info=log;
  await browser.close();
  server.close();
}
