import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
const source=readFileSync(new URL("../installer/status-site/status.js",import.meta.url),"utf8");
const vhost=readFileSync(new URL("../installer/enable-status-site.sh",import.meta.url),"utf8");
function mockElement(tag){return {tag,textContent:"",className:"",dataset:{},children:[],append(...items){this.children.push(...items)},replaceChildren(...items){this.children=items},setAttribute(){},getAttribute(key){return this[key]??null},removeAttribute(key){delete this[key]},addEventListener(_event,listener){this.listener=listener}};}
function fixture(response,appearance={ok:false}){
 const nodes=new Map(), requests=[];
 const props=new Map(),root={style:{setProperty(key,value){props.set(key,value);}},dataset:{}};
 const window={location:{href:"https://status.qubixhost.cyou/?utm_source=chatgpt.com&other=1"},history:{replaceState(_s,_t,path){window.cleaned=path;}},matchMedia:()=>({matches:false}),addEventListener(){}};
 const context={URL,window,document:{documentElement:root,getElementById(id){if(!nodes.has(id))nodes.set(id,mockElement(id));return nodes.get(id)},createElement:mockElement},fetch:async(url,options)=>{requests.push({url,options});return url.includes("?view=appearance")?appearance:response},setTimeout:()=>1,setInterval:()=>1,clearTimeout:()=>{},AbortController};
 runInNewContext(source,context);
 return {nodes,requests,props,root,window};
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

test("public appearance uses the real branding, valid color tokens and static background",async()=>{
 const f=fixture({ok:false},{ok:true,json:async()=>({panelName:"QubixHost",logoUrl:"https://example.com/logo.png",fontFamily:"mono",colors:{bg:"#000000",text:"#ffffff",surface:"#141414",primary:"invalid"},backgroundImageData:"data:image/png;base64,AAAA",mode:"dark"})});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.requests[1].url,"/api/v1/operations/status?view=appearance");
 assert.equal(f.requests[1].options.credentials,"omit");
 assert.equal(f.nodes.get("brand-name").textContent,"QubixHost");
 assert.equal(f.nodes.get("brand-logo").src,"/icon.svg");
 assert.equal(f.nodes.get("favicon").href,"/icon.svg");
 assert.equal(f.props.get("--bg"),"#000000");
 assert.equal(f.props.has("--primary"),false);
 assert.equal(f.nodes.get("site-background").children[0].src,"data:image/png;base64,AAAA");
 assert.equal(f.window.cleaned,"/?other=1");
});
test("untrusted media protocols are rejected",async()=>{
 const f=fixture({ok:false},{ok:true,json:async()=>({panelName:"NIMBUS",logoUrl:"javascript:alert(1)",colors:{bg:"#000000"},backgroundImageData:"data:image/svg+xml;base64,AAAA"})});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.nodes.get("brand-logo").src,"/icon.svg");
 assert.equal(f.nodes.has("site-background")&&f.nodes.get("site-background").children.length,0);
});

test("real node name and live agent uptime are rendered, stale/offline do not count",async()=>{
 const now=new Date().toISOString();
 const f=fixture({ok:true,json:async()=>({state:"degraded",checkedAt:now,nodes:[
 {key:"0123456789",name:"Mumbai-Node-1",state:"online",agentUptimeSeconds:3661,agentUptimeAt:now},
 {key:"012345678a",name:"Offline-Node",state:"offline",agentUptimeSeconds:3661,agentUptimeAt:now},
 {key:"012345678b",name:"Stale-Node",state:"online",agentUptimeSeconds:3661,agentUptimeAt:"2020-01-01T00:00:00Z"}
 ],incidents:[]})});
 await new Promise(resolve=>setImmediate(resolve));
 const rows=f.nodes.get("nodes").children;
 assert.equal(rows[0].children[0].textContent,"Mumbai-Node-1");
 const clock=rows[0].children[2];
 assert.equal(clock.children[1].hidden,false);
 const values=clock.children[1].children.map(unit=>unit.children[0].dataset.value);
 assert.deepEqual(Array.from(values),["01","01","01"]);
 assert.equal(rows[1].children[2].children[1].hidden,true);
 assert.match(rows[1].children[2].children[2].textContent,/offline/);
 assert.equal(rows[2].children[2].children[1].hidden,true);
});
