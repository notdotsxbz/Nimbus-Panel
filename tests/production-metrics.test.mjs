import assert from "node:assert/strict";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {recordHttpMetric,httpMetricSnapshot} from "../apps/api/src/common/http-metrics.ts";
import {LOGIN_ARTWORK_PRELOAD_SCRIPT,writeLoginArtwork,readLoginArtwork} from "../apps/web/src/lib/login-artwork.ts";
test("metrics are bounded, exclude old entries and calculate percentiles",()=>{
 const now=1000000;
 recordHttpMetric(200,1,now-300001);
 for(let i=1;i<=100;i++)recordHttpMetric(i===100?500:200,i,now);
 const value=httpMetricSnapshot(now);
 assert.equal(value.samples,100);assert.equal(value.p95Ms,95);assert.equal(value.p99Ms,99);assert.equal(value.serverErrors,1);
 for(let i=0;i<5000;i++)recordHttpMetric(200,2,now);
 assert.equal(httpMetricSnapshot(now).samples,4096);
 assert.equal(httpMetricSnapshot(now+300001).samples,0);
});
test("preload script accepts public hashed artwork only",()=>{
 const valid="/api/v1/portal/artwork/"+"a".repeat(64);
 const links=[],data=new Map();
 const storage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
 writeLoginArtwork(storage,[valid,"https://example.com/logo.png"]);
 assert.deepEqual(readLoginArtwork(storage),[valid]);
 const context={location:{pathname:"/login"},localStorage:storage,document:{createElement:()=>({}),head:{appendChild:l=>links.push(l)}}};
 runInNewContext(LOGIN_ARTWORK_PRELOAD_SCRIPT,context);
 assert.equal(links.length,1);assert.equal(links[0].href,valid);assert.equal(links[0].rel,"preload");
 links.length=0;context.location.pathname="/dashboard";runInNewContext(LOGIN_ARTWORK_PRELOAD_SCRIPT,context);assert.equal(links.length,0);
});
