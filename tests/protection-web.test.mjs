import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {resolve} from "node:path";
test("production Next proxy gates direct panel and login routes and allows verification page",async()=>{
  let enabled=false;let failure=false;
  const api=createServer((req,res)=>{
    if(failure){res.writeHead(503).end();return;}
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify({enabled,verified:!enabled||req.headers.cookie==="nimbus_clearance=valid"}));
  });
  api.listen(0,"127.0.0.1");await once(api,"listening");
  const reserve=createServer();reserve.listen(0,"127.0.0.1");await once(reserve,"listening");const port=reserve.address().port;reserve.close();await once(reserve,"close");
  const dir=resolve("apps/web/.next/standalone/apps/web");
  const child=spawn(process.execPath,["server.js"],{cwd:dir,env:{...process.env,HOSTNAME:"127.0.0.1",PORT:String(port),NIMBUS_INTERNAL_API_URL:"http://127.0.0.1:"+api.address().port},stdio:"ignore"});
  const get=(path,headers={})=>fetch("http://127.0.0.1:"+port+path,{redirect:"manual",headers});
  try{
    let ready=false;for(let i=0;i<100;i++){try{await get("/security-check");ready=true;break;}catch{await new Promise(r=>setTimeout(r,100));}}
    assert.equal(ready,true);
    const login=await get("/login");
    assert.equal(login.status,200);
    assert.match(await login.text(), /<link[^>]*rel="icon"[^>]*href="\/icon\.svg"/);
    enabled=true;
    for(const path of ["/login","/register","/dashboard/services","/admin/settings"]){
      const response=await get(path);assert.equal(response.status,307);assert.match(response.headers.get("location"),/\/security-check\?next=/);
    }
    const security=await get("/security-check");
    assert.equal(security.status,200);
    assert.match(await security.text(), /<link[^>]*rel="icon"[^>]*href="\/icon\.svg"/);
    const icon=await get("/icon.svg");
    assert.equal(icon.status,200);
    assert.match(icon.headers.get("content-type"), /image\/svg\+xml/);
    assert.match(await icon.text(), /<svg/);
    const intro=await get("/media/logo_sliding_name.mp4");
    assert.equal(intro.status,200);
    assert.match(intro.headers.get("content-type"), /^video\/mp4/);
    const introBytes=Buffer.from(await intro.arrayBuffer());
    assert.equal(introBytes.length,61725);
    assert.equal(introBytes.subarray(4,8).toString(),"ftyp");
    const partial=await get("/media/logo_sliding_name.mp4",{range:"bytes=0-31"});
    assert.equal(partial.status,206);
    assert.equal((await partial.arrayBuffer()).byteLength,32);
    const fallback=await get("/media/logo_sliding_name.webm");
    assert.equal(fallback.status,200);assert.match(fallback.headers.get("content-type"),/^video\/webm/);
    assert.equal((await get("/media/other.mp4")).status,307);
    assert.equal((await get("/admin/settings",{cookie:"nimbus_clearance=valid"})).status,200);
    enabled=false;assert.equal((await get("/login")).status,200);
    failure=true;assert.equal((await get("/login")).status,503);
    assert.equal((await get("/media/logo_sliding_name.mp4")).status,200);
  }finally{child.kill();api.close();await once(child,"exit");}
});
