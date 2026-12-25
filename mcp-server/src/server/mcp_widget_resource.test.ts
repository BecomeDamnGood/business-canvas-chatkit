import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createAppServer } from "./mcp_registration.js";
import { VERSION } from "./server_config.js";

test("published ChatGPT widget addresses keep serving the current bundle across releases", async () => {
  const server = createAppServer("https://canvas.example");
  const client = new Client({ name: "widget-contract-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    const tool = (await client.listTools()).tools.find(t => t.name === "run_step");
    assert.equal(tool?.description, "Opens or continues an interactive Business Strategy Canvas. The entrepreneur defines the business, its purpose, customers, and strategic choices step by step in the canvas.");
    const uri = "ui://widget/business-canvas-step-card.html";
    assert.equal(tool?._meta?.["openai/outputTemplate"], uri);
    assert.equal((tool?._meta?.ui as { resourceUri?: string })?.resourceUri, uri);
    assert.ok((await client.listResources()).resources.some(r => r.uri === uri));

    const [current] = (await client.readResource({ uri })).contents;
    assert.equal(current.uri, uri);
    assert.equal(current.mimeType, "text/html;profile=mcp-app");
    assert.ok("text" in current && current.text.includes(`data-ui-version="${VERSION}"`));
    for (const address of [
      "ui://widget/business-canvas-step-card-v501.html",
      "ui://widget/business-canvas-step-card-v502.html",
      "https://canvas.example/ui/step-card?v=v474",
    ]) {
      const [legacy] = (await client.readResource({ uri: address })).contents;
      assert.deepEqual(legacy, { ...current, uri: address });
    }
    for (const other of [
      "ui://widget/business-canvas-step-card-vabc.html",
      "ui://widget/unrelated-v501.html",
      "ui://other/business-canvas-step-card-v501.html",
    ]) {
      await assert.rejects(client.readResource({ uri: other }), { code: -32602 });
    }
  } finally {
    await client.close();
    await server.close();
  }
});
