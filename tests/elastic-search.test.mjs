import { test } from "node:test";
import assert from "node:assert/strict";
import { literalSearch, searchRows, rankPluginHits } from "../apps/api/src/common/elastic-search.ts";

test("local search preserves literal semantics and plugin page membership without a cluster", async () => {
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

test("local smart search ranks exact, prefix, substring, and adjacent typos without fetch", async () => {
  delete process.env.ELASTICSEARCH_URL;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("local search must not fetch"); };
  try {
    const rows = [{id:"a",name:"Paperwork"},{id:"b",name:"Paper"},{id:"c",name:"Minecraft Paper"},{id:"d",name:"Ppaer"},{id:"e",name:"Fabric"}];
    const run = q => searchRows("software", rows, q, r=>r.id, r=>[r.name]);
    assert.deepEqual((await run("paper")).map(r=>r.id), ["b","a","c","d"]);
    assert.deepEqual((await run("Ppaer")).slice(0,2).map(r=>r.id), ["d","b"]);
    assert.deepEqual(await run("no-match-xyz"), []);
    assert.deepEqual(await run("*"), []);
  } finally { globalThis.fetch=originalFetch; }
});

test("local search supports split names, accents, multiple terms and typo recovery", async () => {
  delete process.env.ELASTICSEARCH_URL;
  const rows=[{id:"1",name:"ViaVersion",desc:"Protocol compatibility"},{id:"2",name:"ViaBackwards",desc:"Legacy compatibility"},{id:"3",name:"Café",desc:"Coffee"}];
  const run = q => searchRows("plugins",rows,q,r=>r.id,r=>[r.name,r.desc]);
  assert.equal((await run("viaverison"))[0].id,"1");
  assert.equal((await run("via version"))[0].id,"1");
  assert.equal((await run("via protocol"))[0].id,"1");
  assert.equal((await run("cafe"))[0].id,"3");
  assert.deepEqual(await run("via missingword"),[]);
});

test("local search only returns supplied current candidates and preserves upstream membership", async () => {
  delete process.env.ELASTICSEARCH_URL;
  const rows = [{project_id:"a",title:"Other"},{project_id:"b",title:"ViaVersion"}];
  assert.deepEqual((await rankPluginHits(rows,"viaverison")).map(r=>r.project_id),["b","a"]);
  assert.deepEqual((await rankPluginHits(rows,"viaverison",false)).map(r=>r.project_id),["b"]);
  assert.deepEqual(await rankPluginHits([rows[0]],"viaverison",false),[]);
  assert.deepEqual(await searchRows("users",[{id:"7",name:"Owner",secret:"password"}],"password",r=>r.id,r=>[r.name]),[]);
});

test("large candidate sets fall back to literal matching and stay bounded", async () => {
  delete process.env.ELASTICSEARCH_URL;
  const rows = Array.from({length:5001},(_,i)=>({id:String(i),name:i===5000?"Paper":"Fabric "+i}));
  assert.deepEqual(await searchRows("services",rows,"paper",r=>r.id,r=>[r.name]),[rows[5000]]);
  assert.deepEqual(await searchRows("services",rows,"ppaer",r=>r.id,r=>[r.name]),[]);
});
