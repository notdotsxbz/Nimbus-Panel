import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
const source=readFileSync(new URL("../installer/status-site/status.js",import.meta.url),"utf8");
const vhost=readFileSync(new URL("../installer/enable-status-site.sh",import.meta.url),"utf8");
function mockElement(tag){return {tag,textContent:"",className:"",children:[],append(...items){this.children.push(...items)},replaceChildren(...items){this.children=items},setAttribute(){},addEventListener(_event,listener){this.listener=listener}};}
function fixture(response){
 const nodes=new Map(), requests=[];
 const context={document:{getElementById(id){if(!nodes.has(id))nodes.set(id,mockElement(id));return nodes.get(id)},createElement:mockElement},fetch:async(url,options)=>{requests.push({url,options});return response},setTimeout:()=>1,clearTimeout:()=>{},AbortController};
 runInNewContext(source,context);
 return {nodes,requests};
}
test("status site renders real observations without credentials",async()=>{
 const f=fixture({ok:true,json:async()=>({state:"operational",checkedAt:"2026-12-28T00:00:00Z",nodes:[{key:"0123456789",state:"online",uptime:99.23,observations:20},{key:"<script>",state:"online"}],incidents:[]})});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.requests[0].url,"/api/v1/operations/status");
 assert.equal(f.requests[0].options.credentials,"omit");
 assert.equal(f.nodes.get("title").textContent,"All observed nodes operational");
 assert.equal(f.nodes.get("nodes").children.length,1);
 assert.equal(f.nodes.get("nodes").children[0].children[2].value,99.23);
});
test("status site treats failed fetch as unknown, not an outage",async()=>{
 const f=fixture({ok:false});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.nodes.get("title").textContent,"Status data unavailable");
 assert.match(f.nodes.get("summary").textContent,/unknown/);
 assert.equal(f.nodes.get("nodes").children.length,1);
});
test("status vhost proxies only the public read endpoint and strips credentials",()=>{
 const config=vhost.split("<<'NGINX'")[1].split("\nNGINX")[0];
 assert.match(config,/server_name status\.qubixhost\.cyou;/);
 assert.match(config,/location = \/ \{[^}]*\}[^}]*root \/var\/www\/nimbus-public-status;\s*try_files \/index\.html =404;/s);
 assert.doesNotMatch(config,/alias \/var\/www\/nimbus-public-status\/index\.html;/);
 assert.equal((config.match(/proxy_pass http:\/\//g)||[]).length,1);
 assert.match(config,/location = \/api\/v1\/operations\/status\s*\{/);
 assert.match(config,/proxy_pass http:\/\/127\.0\.0\.1:4000\/api\/v1\/operations\/status;/);
 assert.match(config,/proxy_set_header Cookie "";/);
 assert.match(config,/proxy_set_header Authorization "";/);
 assert.match(config,/location \/ \{ return 404; \}/);
});
