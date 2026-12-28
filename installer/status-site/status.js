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
