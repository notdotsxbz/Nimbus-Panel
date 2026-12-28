"use strict";
const $ = id => document.getElementById(id);
const states = Object.freeze({operational:["All observed nodes operational","No outages detected among currently monitored nodes."],degraded:["Degraded performance","Some compute nodes are offline or in maintenance."],outage:["Compute node outage","All currently observed compute nodes are offline."],maintenance:["Scheduled maintenance","The hosting panel is currently in maintenance mode."],unknown:["Status unknown","No current node observations are available."]});
const allowedNodeStates = new Set(["online","offline","maintenance"]);
const incidentStates = new Set(["degraded","outage","maintenance"]);
function element(tag, className, value) {
 const el=document.createElement(tag);
 if(className)el.className=className;
 if(value!==undefined)el.textContent=value;
 return el;
}
function formatDate(value) {
 const date=new Date(value);
 return Number.isNaN(date.getTime())?"Unknown time":date.toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});
}
function empty(container,message){container.replaceChildren(element("p","empty",message));}
function render(data){
 if(!data||!Object.hasOwn(states,data.state)||!Array.isArray(data.nodes)||!Array.isArray(data.incidents)||typeof data.checkedAt!=="string")throw Error("Invalid public status");
 const state=data.state;
 $("indicator").className="dot "+state;
 $("title").textContent=states[state][0];
 $("summary").textContent=states[state][1];
 $("checked").textContent="Updated "+formatDate(data.checkedAt);
 const validNodes=data.nodes.filter(n=>n&&typeof n.key==="string"&&/^[a-f0-9]{10}$/i.test(n.key)&&allowedNodeStates.has(n.state)).slice(0,200);
 $("node-count").textContent=validNodes.length+" monitored";
 const nodes=$("nodes");
 nodes.replaceChildren();
 if(!validNodes.length)empty(nodes,"No public node observations yet.");
 for(const n of validNodes){
  const row=element("div","entry");
  const info=element("div","name","Compute "+n.key.toUpperCase());
  const uptime=typeof n.uptime==="number"&&Number.isFinite(n.uptime)&&n.uptime>=0&&n.uptime<=100?n.uptime:null;
  const count=Number.isInteger(n.observations)&&n.observations>=0?n.observations:0;
  info.append(element("small","",uptime===null?"Collecting observations":uptime.toFixed(2)+"% observed uptime · "+count+" samples"));
  row.append(info,element("span","pill "+n.state,n.state));
  if(uptime!==null){const bar=element("progress","uptime");bar.max=100;bar.value=uptime;bar.setAttribute("aria-label","Observed uptime "+uptime+" percent");row.append(bar);}
  nodes.append(row);
 }
 const incidents=$("incidents");incidents.replaceChildren();
 const validIncidents=data.incidents.filter(i=>i&&incidentStates.has(i.state)&&typeof i.at==="string").slice(0,30);
 if(!validIncidents.length)empty(incidents,"No recorded incident observations.");
 for(const i of validIncidents){const row=element("div","entry");row.append(element("span","",formatDate(i.at)),element("span","pill "+i.state,i.state));incidents.append(row);}
}
let running=false, timer;
async function refreshStatus(){
 if(running)return;
 running=true;clearTimeout(timer);$("refresh").disabled=true;
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),8000);
 try{
  const response=await fetch("/api/v1/operations/status",{cache:"no-store",credentials:"omit",signal:controller.signal});
  if(!response.ok)throw Error("Status unavailable");
  render(await response.json());
 }catch{
  $("indicator").className="dot";$("title").textContent="Status data unavailable";
  $("summary").textContent="The status service could not be reached. Node availability is currently unknown.";
  $("checked").textContent="No current observation";$("node-count").textContent="";
  empty($("nodes"),"Current node status is unavailable.");empty($("incidents"),"Incident history could not be loaded.");
 }finally{clearTimeout(timeout);running=false;$("refresh").disabled=false;timer=setTimeout(refreshStatus,60000);}
}
$("refresh").addEventListener("click",refreshStatus);
void refreshStatus();

/* The public default matches the panel without reading a customer session. */
const colorTokens={bg:"--bg",surface:"--surface",surfaceRaised:"--surface-raised",border:"--line",text:"--text",textMuted:"--muted",primary:"--primary",primaryText:"--primary-text",statusOnline:"--green",statusPending:"--amber",statusError:"--red"};
const fonts={system:'system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',arial:"Arial,sans-serif",verdana:"Verdana,sans-serif",georgia:"Georgia,serif",trebuchet:'"Trebuchet MS",sans-serif',mono:"ui-monospace,monospace"};
function httpsUrl(value){
 if(typeof value!=="string"||value.length>4096)return null;
 try{const url=new URL(value);return url.protocol==="https:"&&!url.username&&!url.password?url:null;}catch{return null;}
}
function backgroundSource(value){
 if(typeof value==="string"&&value.length<=1400000&&/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(value))return {url:value,kind:"still"};
 const url=httpsUrl(value);
 if(!url)return null;
 if(/\.(mp4|webm|ogg|ogv)$/i.test(url.pathname))return {url:url.href,kind:"video"};
 if(/\.gif$/i.test(url.pathname))return {url:url.href,kind:"gif"};
 return null;
}
let lastBackground="";
function applyAppearance(data){
 if(!data||typeof data!=="object"||!data.colors)return;
 const root=document.documentElement;
 for(const [key,name] of Object.entries(colorTokens)){
  const value=data.colors[key];
  if(typeof value==="string"&&/^#[0-9a-f]{6}$/i.test(value))root.style.setProperty(name,value);
 }
 const ink=data.colors.text;
 if(typeof ink==="string"&&/^#[0-9a-f]{6}$/i.test(ink)){
  const rgb=[1,3,5].map(i=>parseInt(ink.slice(i,i+2),16));
  root.style.setProperty("--glass","rgba("+rgb.join(",")+",.055)");
 }
 root.dataset.colorMode=data.mode==="light"?"light":"dark";
 root.style.setProperty("--font",Object.hasOwn(fonts,data.fontFamily)?fonts[data.fontFamily]:fonts.system);
 const name=typeof data.panelName==="string"&&data.panelName.trim()?data.panelName.trim().slice(0,48):"NIMBUS";
 $("brand-name").textContent=name;document.title="Service Status · "+name;
 const logo=httpsUrl(data.logoUrl)?.href??"/icon.svg";
 const img=$("brand-logo"),icon=$("favicon");
 img.onerror=()=>{img.onerror=null;img.src="/icon.svg";icon.href="/icon.svg";icon.type="image/svg+xml";};
 if(img.getAttribute("src")!==logo)img.src=logo;
 icon.href=logo;if(logo==="/icon.svg")icon.type="image/svg+xml";else icon.removeAttribute("type");
 const background=$("site-background"),source=backgroundSource(data.backgroundImageData);
 const reduced=window.matchMedia("(prefers-reduced-motion: reduce)").matches||data.animationsEnabled===false;
 const animated=source&&(source.kind!=="still"||source.url.startsWith("data:image/gif;"));
 const key=source&&!(reduced&&animated)?source.url:"";
 if(key===lastBackground)return;
 lastBackground=key;background.replaceChildren();background.hidden=!key;
 if(!key)return;
 const media=element(source.kind==="video"?"video":"img",source.kind==="still"?"still":"");
 media.referrerPolicy="no-referrer";media.src=key;
 if(source.kind==="video"){media.muted=true;media.defaultMuted=true;media.autoplay=true;media.loop=true;media.playsInline=true;media.preload="metadata";}
 else media.alt="";
 media.onerror=()=>{background.hidden=true;};
 background.append(media,element("div","shade"));
}
let appearanceRunning=false,lastAppearance=0;
async function refreshAppearance(){
 if(appearanceRunning||Date.now()-lastAppearance<60000)return;
 appearanceRunning=true;lastAppearance=Date.now();
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),8000);
 try{const response=await fetch("/api/v1/operations/status?view=appearance",{cache:"no-store",credentials:"omit",signal:controller.signal});if(response.ok)applyAppearance(await response.json());}catch{/* keep default or previous appearance */}finally{clearTimeout(timeout);appearanceRunning=false;}
}
// Links opened by referrals may carry a tracking query; keep the canonical address tidy.
try{const url=new URL(window.location.href);if(url.searchParams.get("utm_source")==="chatgpt.com"){url.searchParams.delete("utm_source");window.history.replaceState(null,"",url.pathname+url.search+url.hash);}}catch{}
void refreshAppearance();
window.addEventListener("focus",refreshAppearance);
