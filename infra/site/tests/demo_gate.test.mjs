import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../demo_gate.js", import.meta.url), "utf8");
const require = createRequire(import.meta.url);

async function loadGate(get) {
  const context = vm.createContext({ Buffer, require });
  const runtime = new vm.SyntheticModule(["default"], function () {
    this.setExport("default", { kvs: () => ({ get }) });
  }, { context });
  const module = new vm.SourceTextModule(`${source}\nexport { handler };`, { context });
  await module.link((name) => {
    assert.equal(name, "cloudfront");
    return runtime;
  });
  await module.evaluate();
  return module.namespace.handler;
}

function code(id, secret) {
  return {
    id,
    digest: createHash("sha256").update(secret).digest("hex"),
    authorization: { value: `Basic ${Buffer.from(`reviewer:${id}.${secret}`).toString("base64")}` },
  };
}

function request(uri, authorization, method = "GET") {
  const headers = { "content-type": { value: "application/json" } };
  if (authorization) headers.authorization = authorization;
  return { request: { uri, method, headers } };
}

test("challenges guests on the page, asset, and API without a lookup", async () => {
  const gate = await loadGate(() => assert.fail("Guest requests should skip the token store"));
  for (const uri of ["/", "/assets/site.js", "/api/runs"]) {
    const response = await gate(request(uri));
    assert.equal(response.statusCode, 401);
    assert.match(response.headers["www-authenticate"].value, /^Basic /);
    assert.equal(response.headers["cache-control"].value, "no-store");
  }
});

test("accepts both active codes, strips credentials, and revokes only the deleted ID", async () => {
  const first = code("a".repeat(32), "A".repeat(43));
  const second = code("b".repeat(32), "B".repeat(43));
  const records = new Map([[first.id, { digest: first.digest }], [second.id, { digest: second.digest }]]);
  const gate = await loadGate((id, options) => {
    assert.equal(options.format, "json");
    if (!records.has(id)) throw new Error("Key not found");
    return records.get(id);
  });

  for (const token of [first, second]) {
    const event = request("/api/runs", token.authorization, "POST");
    const result = await gate(event);
    assert.equal(result, event.request);
    assert.equal(result.method, "POST");
    assert.equal(result.headers["content-type"].value, "application/json");
    assert.equal(result.headers.authorization, undefined);
  }

  records.delete(first.id);
  assert.equal((await gate(request("/api/runs", first.authorization))).statusCode, 401);
  const event = request("/assets/site.js", second.authorization);
  assert.equal(await gate(event), event.request);
});

test("denies a mismatched code, malformed credentials, and store failures", async () => {
  const issued = code("a".repeat(32), "A".repeat(43));
  const wrong = code(issued.id, "B".repeat(43));
  const gate = await loadGate(() => ({ digest: issued.digest }));
  const failingGate = await loadGate(() => { throw new Error("Store unavailable"); });

  assert.equal((await gate(request("/", wrong.authorization))).statusCode, 401);
  assert.equal((await gate(request("/", { value: "Basic invalid" }))).statusCode, 401);
  assert.equal((await failingGate(request("/", issued.authorization))).statusCode, 401);
});
