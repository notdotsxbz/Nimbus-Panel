import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require=createRequire(import.meta.url);
require("reflect-metadata");
const {UsersService}=require("../apps/api/dist/modules/users/users.service.js");
const {UsersController}=require("../apps/api/dist/modules/users/users.controller.js");

function fixture(rows){
  const calls={};
  const cursor={
    select(v){calls.select=v;return this;},
    sort(v){calls.sort=v;return this;},
    skip(v){calls.skip=v;return this;},
    limit(v){calls.limit=v;return this;},
    maxTimeMS(v){calls.timeout=v;return this;},
    async lean(){return rows;}
  };
  const service=new UsersService({find(filter){calls.filter=filter;return cursor;}},{});
  return {service,calls};
}
test("assignment customer search is role-scoped, excludes deleted accounts and projects safe fields",async()=>{
  const f=fixture(Array.from({length:26},(_,i)=>({_id:String(i),username:"user"+i,email:"u"+i+"@example.test"})));
  const page=await f.service.listAssignableCustomers("ICE",2);
  assert.equal(f.calls.filter.role,"customer");
  assert.deepEqual(f.calls.filter.deletedAt,{$exists:false});
  assert.ok(f.calls.filter.$or[0].username.test("Icefire"));
  assert.ok(f.calls.filter.$or[1].email.test("ice@example.test"));
  assert.equal(f.calls.select,"_id username email");
  assert.deepEqual(f.calls.sort,{username:1,_id:1});
  assert.equal(f.calls.skip,25);
  assert.equal(f.calls.limit,26);
  assert.equal(f.calls.timeout,3000);
  assert.equal(page.items.length,25);
  assert.equal(page.hasMore,true);
});
test("assignment search escapes regex and handles empty results",async()=>{
  const f=fixture([]);
  assert.deepEqual(await f.service.listAssignableCustomers(".*",1),{items:[],page:1,hasMore:false});
  const pattern=f.calls.filter.$or[0].username;
  assert.ok(pattern.test("literal.*"));
  assert.ok(!pattern.test("anyone"));
  await f.service.listAssignableCustomers("",1);
  assert.equal(f.calls.filter.$or,undefined);
});
test("assignment directory route is restricted to owners/admins and validates pagination",async()=>{
  assert.deepEqual(Reflect.getMetadata("nimbus:roles",UsersController.prototype.assignable),["owner","admin"]);
  const controller=new UsersController({listAssignableCustomers:(q,page)=>({q,page})},{});
  assert.deepEqual(await controller.assignable("  Alice  ","-9"),{q:"Alice",page:1});
  assert.deepEqual(await controller.assignable("a".repeat(160),"invalid"),{q:"a".repeat(150),page:1});
});
