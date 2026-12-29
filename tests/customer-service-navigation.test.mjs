import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const id = "6b28fee8670d33e45ff9aec4";
const row = { _id: id, name: "OakMC", type: "minecraft", status: "online" };
const Box = ({ children }) => React.createElement("div", null, children);

// Render the actual page JSX with deterministic hooks and isolated network dependencies.
function renderPage(path, state, overrides = {}) {
  const source = readFileSync(new URL("../apps/web/src/app/dashboard/services/" + path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const mod = { exports: {} };
  const mocks = {
    react: { ...React, useState: (initial) => [state.length ? state.shift() : initial, () => {}],
      useEffect: () => {}, useCallback: (fn) => fn },
    "next/link": ({ children, ...props }) => React.createElement("a", props, children),
    "next/navigation": { useParams: () => ({ id }) },
    "@/lib/api": { currentUser: () => ({ role: "customer" }) },
    "@/components/service-operations": {ServiceOperations:()=>React.createElement("p",null,"Automation")},
    "@/components/plan-countdown": { PlanCountdown: ({expiresAt}) => React.createElement("p",null,"Plan countdown: "+expiresAt) },
    "@/components/react-bits-navigation": { ServicePillNavigation: ({tabs,active}) => React.createElement("div",{role:"tablist"},tabs.map(t=>React.createElement("button",{key:t,role:"tab","aria-selected":active===t},t))) },
    "@/components/allocation-controls": { AdminServiceAllocations: () => React.createElement("p", null, "Admin allocation management") },
    "@/components/glass": { GlassCard: Box, StatusBadge: ({ status }) => React.createElement("span", null, status),
      EmptyState: ({ title }) => React.createElement("p", null, title), CopyField: Box, Modal: () => null,
      Toast: () => null, useToast: () => ({ show: () => {}, node: null }) },
    "@/components/minecraft-addresses": { MinecraftAddresses: ({defaultAddress}) => React.createElement("p",null, "Server address: " + defaultAddress) },
    "@/components/service-access": { ServiceAccess: Box, SharedLogs: Box },
    "@/components/console-v2": { ConsoleV2: () => React.createElement("p", null, "console component") },
    "@/components/file-manager": { FileManager: ({ initialPath }) => React.createElement("p", null, "file path: " + initialPath) },
    "@/components/minecraft-players": { MinecraftPlayers: Box },
    "@/components/minecraft-worlds": { MinecraftWorlds: Box },
    "@/components/minecraft-properties": { MinecraftProperties: Box },
    "@/components/minecraft-optimize": { MinecraftOptimize: () => React.createElement("p",null,"Optimize server") },
    "@/components/software-manager": { SoftwareManager: Box },
    "@/components/plugin-browser": { PluginBrowser: () => React.createElement("p",null,"Modrinth plugin browser") },
    "@/components/service-resource-graphs": { ServiceResourceGraphs: () => React.createElement("p",null,"CPU RAM Disk graphs") },
    "@/components/service-backup-download": { ServiceBackupDownload: () => React.createElement("p",null,"Create & download backup") },
    ...overrides,
  };
  new Function("require", "module", "exports", outputText)(
    (name) => Object.hasOwn(mocks, name) ? mocks[name] : require(name), mod, mod.exports);
  return renderToStaticMarkup(React.createElement(mod.exports.default));
}

test("customer service cards link to the actual service ID regardless of status", () => {
  const html = renderPage("page.tsx", [[row, { ...row, _id: "offline-id", status: "offline" }], null]);
  assert.match(html, new RegExp('href="/dashboard/services/' + id + '"'));
  assert.match(html, /href="\/dashboard\/services\/offline-id"/);
  assert.match(html, /aria-label="Manage OakMC"/);
});

test("list request failure is shown instead of an empty service list", () => {
  const html = renderPage("page.tsx", [null, "Network failed"]);
  assert.match(html, /Network failed/);
  assert.match(html, /Retry/);
  assert.doesNotMatch(html, /No services yet/);
});

test("Minecraft detail page exposes management tabs and Modrinth browser and log folders", () => {
  const service = { ...row, ramMb: 1024, diskGb: 10, cpuPercent: 100 };
  const render = (tab) => renderPage("[id]/page.tsx", [null, null, service, tab]);
  const html = render("Overview");
  for (const tab of ["Console", "Files", "Plugins", "Mods", "Worlds", "Players", "Logs", "Properties", "Software", "Backups"]) {
    assert.match(html, new RegExp(">" + tab + "</button>"));
  }
  assert.match(render("Plugins"), /Modrinth plugin browser/);
  assert.match(html,/CPU RAM Disk graphs/);
  assert.match(html,/Optimize server/);
  assert.match(render("Backups"),/Create &amp; download backup/);
  assert.match(render("Logs"), /file path: \/logs/);
  assert.match(render("Backups"), /href="\/dashboard\/backups"/);
});

test("unavailable detail provides a retry and return link", () => {
  const html = renderPage("[id]/page.tsx", ["This service is no longer available to your account.", null, null]);
  assert.match(html, /no longer available/);
  assert.match(html, /Retry/);
  assert.match(html, /href="\/dashboard\/services"/);
});

test("private backup downloads and dashboard navigation bypass the service worker cache",()=>{
 const handlers={};
 const self={location:{origin:"https://panel.example"},addEventListener:(name,fn)=>{handlers[name]=fn}};
 const source=readFileSync(new URL("../apps/web/public/sw.js",import.meta.url),"utf8");
 new Function("self",source)(self);
 for(const path of ["/api/v1/backups/abc/download","/dashboard/services/abc"]){
   handlers.fetch({request:{method:"GET",url:self.location.origin+path,mode:"navigate"},respondWith:()=>assert.fail("private content intercepted")});
 }
});

test("Minecraft overview displays only the assigned hostname and port even before node verification",()=>{
 const service={...row,ramMb:1024,diskGb:10,cpuPercent:100};
 const telemetry={metrics:null,allocations:[{host:"play.example.org",ip:"192.0.2.10",port:4001,protocol:"tcp",published:false}]};
 const html=renderPage("[id]/page.tsx",[null,telemetry,service,"Overview"],{
  "@/components/glass":{GlassCard:Box,StatusBadge:Box,Modal:()=>null,useToast:()=>({show:()=>{},node:null}),CopyField:({label,value})=>React.createElement("p",null,label+": "+value)}
 });
 assert.match(html,/Minecraft server address/);
 assert.doesNotMatch(html,/192\.0\.2\.10/);
 assert.doesNotMatch(html,/IP address|>Port:/);
 assert.match(html,/play\.example\.org:4001/);
 assert.match(html,/Assigned · not verified/);
});

test("Minecraft hides raw addresses from older APIs and shows missing hostname in both tabs",()=>{
 const service={...row,ramMb:1024,diskGb:10,cpuPercent:100};
 for(const host of [null,"192.0.2.10","2001:db8::1"]) {
  const telemetry={metrics:{running:true},allocations:[{host,ip:"192.0.2.10",port:4001,protocol:"tcp",published:true}]};
  for(const tab of ["Overview","Network"]) {
   const html=renderPage("[id]/page.tsx",[null,telemetry,service,tab],{
    "@/components/glass":{GlassCard:Box,StatusBadge:Box,Modal:()=>null,useToast:()=>({show:()=>{},node:null}),CopyField:({label,value})=>React.createElement("p",null,label+": "+value)}
   });
   assert.doesNotMatch(html,/192\.0\.2\.10|2001:db8::1/);
   assert.match(html,/hostname/i);
  }
 }
});

test("Minecraft distinguishes stopped servers from verified mappings",()=>{
 const service={...row,ramMb:1024,diskGb:10,cpuPercent:100};
 const telemetry={metrics:{running:false},allocations:[{host:"play.example.org",port:4001,protocol:"tcp",published:true}]};
 const html=renderPage("[id]/page.tsx",[null,telemetry,service,"Overview"]);
 assert.match(html,/Server stopped/);
 assert.doesNotMatch(html,/Port mapping verified/);
});

test("backup download requests ticket with bearer authorization and submits only ticket in form",async()=>{
 const source=readFileSync(new URL("../apps/web/src/lib/api.ts",import.meta.url),"utf8");
 const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}});
 const mod={exports:{}};
 const ticket="a".repeat(64);
 let submitted=false;
 const form={style:{},appendChild(input){this.input=input;},submit(){submitted=true;},remove(){}};
 const document={createElement:tag=>tag==="form"?form:{},body:{appendChild(){}}};
 const fetchMock=async(url,init)=>{
  assert.equal(url,"/api/v1/backups/backup/download-ticket");
  assert.equal(init.headers.authorization,"Bearer example-session");
  assert.equal(init.method,"POST");
  return {ok:true,json:async()=>({ticket})};
 };
 new Function("module","exports","window","localStorage","document","fetch","process","setTimeout",outputText)(
  mod,mod.exports,{}, {getItem:()=> "example-session"},document,fetchMock,{env:{}},()=>0);
 await mod.exports.downloadBackup("backup");
 assert.equal(form.action,"/api/v1/backups/backup/download-ticket/redeem");
 assert.equal(form.method,"POST");
 assert.equal(form.input.name,"ticket");
 assert.equal(form.input.value,ticket);
 assert.ok(submitted);
 assert.ok(!form.action.includes("example-session"));
});

test("node-offline runtime status overrides cached online in customer list and detail",()=>{
 const service={...row,runtimeStatus:"node-offline",ramMb:1024,diskGb:10,cpuPercent:100};
 const list=renderPage("page.tsx",[[service],null]);
 assert.match(list,/node-offline/);
 assert.doesNotMatch(list,/status-online/);
 const detail=renderPage("[id]/page.tsx",[null,null,service,"Overview"]);
 assert.match(detail,/The compute node is offline/);
 assert.match(detail,/node-offline/);
 assert.doesNotMatch(detail,/Port mapping verified/);
});

test("service overview shows plan days and hides allocation administration from customers", () => {
  const service = {...row, ramMb: 1024, diskGb: 10, cpuPercent: 100, expiresAt: new Date(Date.now() + 2.5 * 86400000).toISOString()};
  const customer = renderPage("[id]/page.tsx", [null, null, service, "Overview"]);
  assert.ok(customer.includes("Plan countdown: "+service.expiresAt));
  assert.doesNotMatch(customer, /Admin allocation management/);
  const admin = renderPage("[id]/page.tsx", [null, null, service, "Overview"], {"@/lib/api": {currentUser: () => ({role:"admin"})}});
  assert.match(admin, /Admin allocation management/);
});

test("console filters only routine RCON connection lifecycle messages", () => {
  const source = readFileSync(new URL("../apps/web/src/components/console-v2.tsx", import.meta.url), "utf8");
  const {outputText} = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});
  const mod={exports:{}};
  new Function("require","module","exports",outputText)(name => name.startsWith("@/") ? {} : require(name),mod,mod.exports);
  const clean=mod.exports.cleanMinecraftConsole;
  assert.equal(clean("[33mTPS: [32m20.0 [0m"),"TPS: 20.0 ");
  assert.equal(clean("\x1b[32m20.0\x1b[0m"),"20.0");
  assert.equal(clean("§x§1§2§3§4§5§6Server Plugins (0):"),"Server Plugins (0):");
  const filter=mod.exports.isRconChatter;
  assert.equal(filter("2026-12-22T09:08:07.954954106Z [09:08:07 INFO]: Thread RCON Client /0:0:0:0:0:0:0:1 started"),true);
  assert.equal(filter("[09:08:07 INFO]: Thread RCON Client /127.0.0.1 shutting down"),true);
  assert.equal(filter("[09:08:07 WARN]: Thread RCON Client /127.0.0.1 started"),false);
  assert.equal(filter("[09:08:07 INFO]: TPS from last 1m, 5m, 15m: 20, 20, 20"),false);
});



test("delegated overview does not show ungranted tabs or access management",()=>{
 const service={...row,access:{delegated:true,permissions:["overview","logs"]}};
 const html=renderPage("[id]/page.tsx",[null,null,service,"Console"]);
 assert.match(html,/>Logs<\/button>/);
 assert.doesNotMatch(html,/>Console<\/button>|>Users<\/button>|>Files<\/button>/);
 assert.doesNotMatch(html,/console component/);
});

test("plan countdown computes actual elapsed seconds and clamps expiry",()=>{
 const source=readFileSync(new URL("../apps/web/src/components/plan-countdown.tsx",import.meta.url),"utf8");
 const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}});
 const mod={exports:{}};
 new Function("require","module","exports",outputText)(name=>name.startsWith("./")?{}:require(name),mod,mod.exports);
 const remaining=mod.exports.remainingPlanSeconds, now=Date.parse("2026-12-23T00:00:00Z"), end="2026-12-24T00:00:00Z";
 assert.equal(remaining(end,now),86400);
 assert.equal(remaining(end,now+1000),86399);
 assert.equal(remaining(end,now+86399900),1);
 assert.equal(remaining(end,now+86400001),0);
 assert.equal(remaining(undefined,now),null);
});

test("pending power action immediately renders transition and disables conflicting controls",()=>{
 const service={...row,ramMb:1024,diskGb:10,cpuPercent:100,runtimeStatus:"offline"};
 const html=renderPage("[id]/page.tsx",[null,null,service,"Overview",null,true,"starting"]);
 assert.match(html,/Starting…/);
 assert.match(html,/<button[^>]*disabled=""[^>]*>Stop<\/button>/);
 assert.match(html,/aria-live="polite"><span>starting/);
});

test("login artwork cache is limited to four public images and expires; clearing artwork invalidates cache",()=>{
 const source=readFileSync(new URL("../apps/web/src/lib/login-artwork.ts",import.meta.url),"utf8");
 const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}});
 const mod={exports:{}};new Function("module","exports",outputText)(mod,mod.exports);
 const {readLoginArtwork,writeLoginArtwork,normalizeLoginArtwork}=mod.exports;
 const image="/api/v1/portal/artwork/"+"a".repeat(64);
 const rows=new Map();
 const storage={getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)};
 assert.deepEqual(normalizeLoginArtwork([image,"javascript:alert(1)",image,image,image]),[image,image,image]);
 writeLoginArtwork(storage,Array(5).fill(image),100);
 assert.deepEqual(readLoginArtwork(storage,101),Array(4).fill(image));
 assert.deepEqual(Object.keys(JSON.parse([...rows.values()][0])).sort(),["at","images"]);
 const week=7*24*60*60*1000;
 assert.deepEqual(readLoginArtwork(storage,100+60*60*1000+1),Array(4).fill(image));
 assert.deepEqual(readLoginArtwork(storage,100+week),Array(4).fill(image));
 assert.deepEqual(readLoginArtwork(storage,101+week),[]);
 assert.equal(rows.size,0);
 writeLoginArtwork(storage,[image],100);
 writeLoginArtwork(storage,[],101);
 assert.equal(rows.size,0);
 assert.doesNotThrow(()=>writeLoginArtwork({setItem:()=>{throw Error("quota");}},[image],100));
});

test("login art renders alternating CSS motion immediately and respects reduced motion and bandwidth",()=>{
 const source=readFileSync(new URL("../apps/web/src/components/portal-content.tsx",import.meta.url),"utf8");
 const css=readFileSync(new URL("../apps/web/src/app/globals.css",import.meta.url),"utf8");
 assert.match(source,/className="nimbus-auth-wall"/);
 assert.match(source,/loading="eager"/);
 assert.match(source,/readLoginArtwork/);
 assert.doesNotMatch(source,/<DriftWall/);
 assert.match(css,/\.nimbus-auth-column[^\n]+animation:nimbus-auth-drift/);
 assert.match(css,/nth-child\(even\)[^\n]+animation-direction:reverse/);
 assert.match(css,/prefers-reduced-motion[^\n]+nimbus-auth-column\{animation:none/);
 assert.match(css,/html.low-bandwidth \.nimbus-auth-column\{animation:none/);
 assert.match(css,/\.nimbus-auth-art[^\n]+mask-image:linear-gradient/);
 assert.doesNotMatch(css,/nimbus-spiral/);
});
