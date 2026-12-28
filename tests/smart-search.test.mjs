import test from "node:test";
import assert from "node:assert/strict";
import { smartSearch } from "../packages/shared/dist/index.js";

const rows=[{title:"Other",slug:"other"},{title:"ViaBackwards",slug:"viabackwards"},{title:"ViaVersion",slug:"viaversion"},{title:"World Edit",slug:"world-edit"},{title:"Café Tools",slug:"cafe-tools"}];
const find=q=>smartSearch(rows,q,r=>[r.title,r.slug]).map(r=>r.title);
test("exact, prefix, case and partial matching",()=>{
  assert.equal(find("VIAVERSION")[0],"ViaVersion");
  assert.deepEqual(find("Via"),["ViaBackwards","ViaVersion"]);
  assert.equal(find("version")[0],"ViaVersion");
});
test("transpose, multiword and accent matching",()=>{
  assert.equal(find("viaverison")[0],"ViaVersion");
  assert.equal(find("via version")[0],"ViaVersion");
  assert.equal(find("edit world")[0],"World Edit");
  assert.equal(find("cafe")[0],"Café Tools");
});
test("does not match irrelevant rows or regex",()=>{
  assert.deepEqual(find("completely unrelated"),[]);
  assert.deepEqual(find(".*"),[]);
  assert.deepEqual(find(""),rows.map(r=>r.title));
});
test("preserve upstream page membership and prioritize relevance",()=>{
  const result=smartSearch(rows,"Viaversion",r=>[r.title,r.slug],{preserveAll:true});
  assert.equal(result[0].title,"ViaVersion");
  assert.equal(result.length,rows.length);
});
test("bounded typo matching on larger collections",()=>{
  const large=Array.from({length:5001},()=>({title:"ViaVersion"}));
  assert.deepEqual(smartSearch(large,"viaverison",r=>[r.title]),[]);
});
