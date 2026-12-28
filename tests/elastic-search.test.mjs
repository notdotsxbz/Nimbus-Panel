import { test } from "node:test";
import assert from "node:assert/strict";
import { literalSearch, searchRows, rankPluginHits } from "../apps/api/src/common/elastic-search.ts";

test("optional Elasticsearch keeps literal search working without a cluster", async () => {
  delete process.env.ELASTICSEARCH_URL;
  const rows = [{ id: "1", name: "Alpha.server" }, { id: "2", name: "Beta" }];
  assert.deepEqual(await searchRows("services", rows, "ALPHA.", r => r.id, r => [r.name]), [rows[0]]);
  assert.deepEqual(await searchRows("services", rows, "*", r => r.id, r => [r.name]), []);
  assert.equal(new RegExp(literalSearch("a.*[x]")).test("a.*[x]"), true);
  assert.equal(new RegExp(literalSearch("a.*[x]")).test("anythingx"), false);
  const hits = [{ project_id: "a", title: "A" }, { project_id: "b", title: "B" }];
  assert.deepEqual(await rankPluginHits(hits, "typo"), hits);
  assert.deepEqual(await rankPluginHits(hits, "typo", false), []);
});

test("Elasticsearch uses server candidate IDs, ranks fuzzy results, and falls back on failure", async () => {
  process.env.ELASTICSEARCH_URL = "https://elastic.invalid";
  process.env.ELASTICSEARCH_API_KEY = "test-key";
  const originalFetch = globalThis.fetch;
  let indexedId, searchCalls = 0, bulkCalls = 0;
  const rows = [{id:"1",name:"Paper",secret:"never-index-this"},{id:"2",name:"Fabric"}];
  const json = value => new Response(JSON.stringify(value),{status:200});
  globalThis.fetch = async (url, opts) => {
    assert.equal(opts.headers.authorization, "ApiKey test-key");
    assert.equal(opts.redirect, "error");
    if (opts.method === "PUT") return json({acknowledged:true});
    if (url.includes("_bulk")) {
      bulkCalls++;
      assert.equal(opts.body.includes("never-index-this"),false);
      const lines=opts.body.trim().split("\n").map(JSON.parse);
      indexedId = lines[0].index._id;
      return json({errors:false});
    }
    if (url.includes("_delete_by_query")) return json({task:"cleanup"});
    if (url.endsWith("_search")) {
      searchCalls++;
      const query=JSON.parse(opts.body);
      assert.ok(query.query.bool.filter[0].ids.values.includes(indexedId));
      assert.equal(query._source,false);
      assert.equal(query.query.bool.should.at(-1).match.text.fuzziness,"AUTO");
      if (searchCalls===3) throw new Error("offline");
      return json({hits:{hits:[{_id:"not-authorized"},{_id:indexedId}]}});
    }
    throw new Error("unexpected endpoint");
  };
  try {
    const run = q => searchRows("software",rows,q,r=>r.id,r=>[r.name]);
    assert.deepEqual(await run("Ppaer"),[rows[0]]);
    assert.deepEqual(await run("Pape"),[rows[0]]);
    assert.equal(bulkCalls,1,"unchanged documents should reuse the cache");
    assert.deepEqual(await run("Fabric"),[rows[1]]);
  } finally {
    globalThis.fetch=originalFetch;
    delete process.env.ELASTICSEARCH_URL;
    delete process.env.ELASTICSEARCH_API_KEY;
  }
});
