"use client";

import {useCallback,useEffect,useRef,useState,type FormEvent} from "react";
import {api,ApiError,type AuthSession,type EmailOtpHandler} from "@/lib/api";

type Pending={challengeId:string;method:"email"|"discord";resolve:(session:AuthSession)=>void;reject:(error:Error)=>void};

/** The primary sign-in promise resolves only after the server verifies the
 * challenge. Codes and challenge IDs are kept in component memory, not storage. */
function useCodeVerification(defaultMethod:"email"|"discord"){
  const pending=useRef<Pending|null>(null);
  const dialogRef=useRef<HTMLDialogElement>(null);
  const inputRef=useRef<HTMLInputElement>(null);
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const running=useRef(false);
  const [open,setOpen]=useState(false);
  const [method,setMethod]=useState(defaultMethod);
  const digits=method==="discord"?8:6;
  const [code,setCode]=useState("");
  const [state,setState]=useState<"idle"|"checking"|"wrong"|"success"|"expired">("idle");
  const [error,setError]=useState("");

  const verifyEmailOtp:EmailOtpHandler=useCallback((challengeId,kind=defaultMethod)=>new Promise<AuthSession>((resolve,reject)=>{
    if(pending.current){reject(new ApiError(409,"Verification is already open."));return;}
    pending.current={challengeId,method:kind,resolve,reject};setMethod(kind);
    running.current=false;setCode("");setError("");setState("idle");setOpen(true);
  }),[defaultMethod]);

  useEffect(()=>{
    if(open){dialogRef.current?.showModal();inputRef.current?.focus();}
    else if(dialogRef.current?.open)dialogRef.current.close();
  },[open]);
  useEffect(()=>()=>{clearTimeout(timer.current);pending.current?.reject(new ApiError(401,"Verification cancelled."));pending.current=null;},[]);

  const cancel=()=>{
    if(running.current)return;
    const request=pending.current;pending.current=null;setOpen(false);
    request?.reject(new ApiError(401,"Verification cancelled. Sign in or register again to request a new code."));
  };
  async function submit(event:FormEvent){
    event.preventDefault();
    const request=pending.current;
    if(!request||running.current||state==="expired"||code.length!==digits)return;
    running.current=true;setState("checking");setError("");
    try{
      const session=await api.post<AuthSession>(request.method==="email"?"/auth/email-otp/verify":"/auth/discord-mfa/verify",{challengeId:request.challengeId,code});
      if(pending.current!==request)return;
      setState("success");setCode("");
      timer.current=setTimeout(()=>{
        if(pending.current!==request)return;
        pending.current=null;running.current=false;setOpen(false);request.resolve(session);
      },650);
    }catch(err){
      if(pending.current!==request)return;
      const message=err instanceof Error?err.message:"Verification failed. Try again.";
      const expired=err instanceof ApiError&&err.status===401&&/expired|too many|changed/i.test(message);
      const wrong=err instanceof ApiError&&err.status===401&&!expired&&/invalid verification code/i.test(message);
      setState(expired?"expired":"wrong");
      setError(wrong?"Incorrect OTP. Please try again.":message);
      setCode("");running.current=false;
      requestAnimationFrame(()=>inputRef.current?.focus());
    }
  }

  const dialog=<dialog ref={dialogRef} onCancel={event=>{event.preventDefault();cancel();}} aria-labelledby="email-otp-title" aria-describedby="otp-delivery-description"
    className="nimbus-email-otp m-auto w-[min(420px,calc(100vw-32px))] rounded-3xl border border-[var(--nb-border)] bg-[var(--nb-surface-raised)] p-6 text-[var(--nb-text)] shadow-2xl">
    <form onSubmit={submit} className="space-y-5">
      <div className="text-center">
        <div aria-hidden className={"nimbus-otp-indicator mx-auto mb-4 grid size-14 place-items-center rounded-full border text-2xl "+(state==="success"?"nimbus-otp-good":state==="wrong"||state==="expired"?"nimbus-otp-bad":"border-white/15 bg-white/5")}>{state==="success"?"✓":state==="wrong"||state==="expired"?"!":method==="discord"?"DM":"✉"}</div>
        <h2 id="email-otp-title" className="text-xl font-semibold">{method==="discord"?"Check your Discord DMs":"Verify your email"}</h2>
        <p id="otp-delivery-description" className="mt-2 text-sm text-muted">{method==="discord"?"Your 8-digit security code was sent by the Nimbus Discord bot in a direct message.":"Your 6-digit registration code was sent to your email."} It expires in five minutes.</p>
        {method==="discord"&&<p className="mt-3 rounded-xl border border-indigo-400/25 bg-indigo-500/10 p-3 text-xs leading-relaxed">Open Discord → Direct Messages → Nimbus bot. This code is not sent by email. Never share your verification code.</p>}
      </div>
      <div>
        <label className="label" htmlFor="nimbus-email-code">{method==="discord"?"Discord DM code":"Email verification code"}</label>
        <input ref={inputRef} id="nimbus-email-code" value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={digits} pattern={"[0-9]{"+digits+"}"} required
          className={"input w-full text-center font-mono text-2xl tracking-[.35em] "+(state==="wrong"||state==="expired"?"nimbus-otp-input-bad":"")}
          aria-invalid={state==="wrong"||state==="expired"} disabled={state==="checking"||state==="success"||state==="expired"}
          onChange={event=>{setCode(event.target.value.replace(/[^0-9]/g,"").slice(0,digits));if(state==="wrong"){setState("idle");setError("");}}}/>
      </div>
      {state==="success"&&<p role="status" className="nimbus-otp-message-good rounded-xl p-3 text-center text-sm">Verification successful.</p>}
      {error&&<p role="alert" className="nimbus-otp-message-bad rounded-xl p-3 text-center text-sm">{error}</p>}
      <button className="btn-primary w-full" disabled={state==="checking"||state==="success"||state==="expired"||code.length!==digits}>{state==="checking"?"Verifying…":state==="success"?"Verified":"Verify code"}</button>
      <button type="button" className="btn-ghost w-full text-sm" disabled={state==="checking"||state==="success"} onClick={cancel}>{state==="expired"?"Start again":"Cancel and go back"}</button>
    </form>
  </dialog>;
  return {verifyEmailOtp,dialog};
}

export function useEmailOtpVerification(){return useCodeVerification("email");}
export function useDiscordOtpVerification(){return useCodeVerification("discord");}
