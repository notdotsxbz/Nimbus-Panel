/** Parse only the vanilla English RCON results we recognize; unknown formats stay unavailable. */
export const playerName = /^[A-Za-z0-9_]{1,16}$/;
export function parsePlayerList(text:string){
 const match=text.match(/There are\s+(\d+)\s+of a max(?:imum)?(?:\s+of)?\s+(\d+)\s+players online:\s*([^\r\n]*)/i);
 if(!match)throw new Error("Unrecognized player list");
 return {online:Number(match[1]),max:Number(match[2]),players:match[3].split(",").map(s=>s.trim()).filter(s=>playerName.test(s))};
}
function dataValue(text:string){return text.match(/has the following entity data:\s*([\s\S]*)/i)?.[1]?.trim()??null;}
function parts(text:string){
 const result:string[]=[];let depth=0,quote="",escaped=false,start=0;
 for(let i=0;i<text.length;i++){const ch=text[i];if(quote){if(escaped)escaped=false;else if(ch==="\\")escaped=true;else if(ch===quote)quote="";continue;}if(ch==='"'||ch==="'"){quote=ch;continue;}if(ch==="["||ch==="{")depth++;else if(ch==="]"||ch==="}")depth--;else if(ch===","&&depth===0){result.push(text.slice(start,i).trim());start=i+1;}}
 result.push(text.slice(start).trim());return result;
}
function numeric(text:string|null){if(!text||!/^[-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?[bBsSlLfFdD]?$/.test(text))return null;const n=Number(text.replace(/[bBsSlLfFdD]$/,""));return Number.isFinite(n)?n:null;}
export function parsePlayerData(rows:Record<string,string>){
 const value=(key:string)=>dataValue(rows[key]??"");
 const position=value("Pos");
 const coords=position?.startsWith("[")&&position.endsWith("]")?parts(position.slice(1,-1)).map(numeric):[];
 const dimension=value("Dimension")?.replace(/^["']|["']$/g,"")??null;
 const gamemode=numeric(value("playerGameType"));
 const inventory=value("Inventory");
 const items:{slot:number;id:string;count:number}[]=[];
 if(inventory?.startsWith("[")&&inventory.endsWith("]")){
 for(const item of parts(inventory.slice(1,-1))){
  if(!item.startsWith("{")||!item.endsWith("}"))continue;
  const fields=new Map(parts(item.slice(1,-1)).map(s=>{const i=s.indexOf(":");return [s.slice(0,i).trim().replace(/^["']|["']$/g,""),s.slice(i+1).trim()];}));
  const slot=numeric(fields.get("Slot")??null),count=numeric(fields.get("count")??fields.get("Count")??null),id=(fields.get("id")??"").replace(/^["']|["']$/g,"");
  if(slot!==null&&Number.isInteger(slot)&&count!==null&&count>0&&count<=9999&&/^[a-z0-9_.-]+:[a-z0-9_/.-]+$/.test(id))items.push({slot,id,count});
 }
 }
 return {health:numeric(value("Health")),hunger:numeric(value("foodLevel")),dimension:dimension&&/^[a-z0-9_:./-]+$/.test(dimension)?dimension:null,position:coords.length===3&&coords.every(c=>c!==null)?coords:null,gameMode:gamemode!==null?["Survival","Creative","Adventure","Spectator"][gamemode]??null:null,inventory:inventory?.startsWith("[")&&inventory.endsWith("]")?items:null};
}
