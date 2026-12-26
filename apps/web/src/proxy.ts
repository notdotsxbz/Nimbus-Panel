import { NextRequest, NextResponse } from "next/server";

// Every document and RSC navigation is checked against the authoritative API.
// The private endpoint is not derived from a visitor-controlled Host header.
export async function proxy(req:NextRequest) {
  const path=req.nextUrl.pathname;
  // Only the exact bundled public intro files contain no account or service data.
  // Both normal video requests and HEAD/range requests must reach static hosting
  // before verification, including when protection is temporarily unavailable.
  if((req.method==="GET"||req.method==="HEAD")&&(path==="/media/intro-v3.mp4"||path==="/media/logo_sliding_name.mp4"||path==="/media/logo_sliding_name.webm"))return NextResponse.next();
  if(path==="/security-check")return NextResponse.next({headers:{"Cache-Control":"private, no-store"}});
  try{
    const api=process.env.NIMBUS_INTERNAL_API_URL || "http://127.0.0.1:4000";
    const result=await fetch(api+"/api/v1/protection/status",{headers:{cookie:req.headers.get("cookie")??""},cache:"no-store",signal:AbortSignal.timeout(5000),redirect:"error"});
    if(!result.ok)throw Error("Protection status unavailable");
    const state=await result.json() as {enabled:boolean;verified:boolean};
    if(typeof state.enabled!=="boolean"||typeof state.verified!=="boolean")throw Error("Invalid protection status");
    if(!state.enabled||state.verified)return NextResponse.next({headers:{"Cache-Control":"private, no-store"}});
    const url=req.nextUrl.clone();url.pathname="/security-check";url.search="";url.searchParams.set("next",path+req.nextUrl.search);
    const response=NextResponse.redirect(url);response.headers.set("Cache-Control","private, no-store");return response;
  }catch{return new NextResponse("Nimbus security is temporarily unavailable. Please retry shortly.",{status:503,headers:{"Cache-Control":"no-store","Retry-After":"10"}});}
}
export const config={matcher:["/((?!_next/static/|_next/image|favicon.ico$|icon.svg$|manifest.webmanifest$|sw.js$|minecraft-server-icon.png$).*)"]};
