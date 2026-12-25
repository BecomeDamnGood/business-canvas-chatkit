import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { RequestTrace } from "./request_trace.js";
import { sessionRef } from "./shared_session_store.js";

test("the timeout records the pending stage before the HTTP 408 and preserves request isolation", t => {
  const events: Record<string, unknown>[] = [];
  const capture = (line: string) => events.push(JSON.parse(line));
  t.mock.method(console, "warn", capture);
  t.mock.method(console, "log", capture);
  const response = () => Object.assign(new EventEmitter(), {
    headersSent:false, writableFinished:false, writableEnded:false, statusCode:200,
  });
  const a = response();
  const b = response();
  const first = new RequestTrace("A", "A", a as unknown as ServerResponse);
  const second = new RequestTrace("B", "B", b as unknown as ServerResponse);
  const id = "bs_00000000-0000-4000-8000-000000000001";
  first.bind(id);
  first.method({method:"tools/call"});
  first.mark("tool_returned");
  first.send({result:{content:"PRIVATE"}});
  second.mark("run_step");
  second.fail("step", new TypeError("PRIVATE"));
  b.emit("close");
  first.timeout(30000,"POST");
  Object.assign(a,{headersSent:true,writableFinished:true,writableEnded:true,statusCode:408});
  a.emit("finish");
  a.emit("close");
  assert.deepEqual(events.map(r=>[r.event,r.correlation_id,r.stage,r.http_status]), [
    ["mcp_trace_error","B","run_step",undefined],
    ["mcp_response_closed_early","B","run_step",undefined],
    ["mcp_request_timeout","A","sdk_send",undefined],
    ["mcp_response_finished","A","sdk_send",408],
  ]);
  assert.equal(events[0].session_ref,undefined);
  assert.equal(events[2].session_ref,sessionRef(id));
  assert.equal(events[2].headers_sent,false);
  assert.equal(events[3].finished,true);
  assert.ok(!JSON.stringify(events).includes("PRIVATE"));
});
