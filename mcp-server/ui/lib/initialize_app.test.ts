import test from "node:test";
import assert from "node:assert/strict";
import {
  callRunStep,
  handleBridgeResponse,
  initializeAppBridge,
  isTrustedBridgeMessageEvent,
  resetBridgeOriginCacheForTests,
  setBridgeEnabled,
} from "./ui_actions.js";

test("the embedded view initiates MCP Apps and confirms a matching host response once", async t => {
  const origin = "https://host.example";
  const sent: { id?: string; method: string; params: Record<string, unknown> }[] = [];
  const parent = {
    postMessage(data: typeof sent[number], target: string) {
      assert.equal(target, origin);
      sent.push(data);
    },
  };
  const globals = globalThis as Record<string, unknown>;
  globals.window = { parent, location: { ancestorOrigins: [origin] } };
  t.after(() => {
    delete globals.window;
    resetBridgeOriginCacheForTests();
    setBridgeEnabled(false);
  });
  const ready = initializeAppBridge("v504");
  assert.deepEqual(sent.map(s => s.method), ["ui/initialize"]);
  assert.equal(sent[0].params.protocolVersion, "2026-01-26");
  const response = {
    jsonrpc: "2.0", id: sent[0].id,
    result: { protocolVersion: "2026-01-26", hostContext: {}, hostCapabilities: {} },
  };
  const deliver = (source: unknown, from: string, data = response) =>
    isTrustedBridgeMessageEvent({ source, origin: from } as MessageEvent) && handleBridgeResponse(data);
  assert.equal(deliver({}, origin), false);
  assert.equal(deliver(parent, "https://unrelated.example"), false);
  assert.equal(deliver(parent, origin, { ...response, id: "wrong" }), false);
  assert.equal(sent.length, 1);
  assert.equal(deliver(parent, origin), true);
  await ready;
  assert.equal(deliver(parent, origin), false);
  assert.deepEqual(sent.map(s => s.method), ["ui/initialize", "ui/notifications/initialized"]);
  assert.equal(sent[1].id, undefined);
  // A bridge-only host has no window.openai object. Even the initial
  // empty invocation checks toolOutput before it decides to skip dispatch.
  assert.equal(globals.openai, undefined);
  await assert.doesNotReject(callRunStep(""));
  assert.equal(sent.length, 2);
});
