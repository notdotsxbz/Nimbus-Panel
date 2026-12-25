"use client";

import {useCallback,useEffect,useRef,useState} from "react";
import {api,ApiError,type AuthSession,type EmailOtpHandler} from "@/lib/api";
import {OtpDomino as OtpDominoSix} from "@/components/otp-domino";
import {OtpDomino as OtpDominoEight} from "@/components/otp-domino-eight";

type Pending={
  challengeId:string;
  method:"email"|"discord";
  resolve:(session:AuthSession)=>void;
  reject:(error:Error)=>void;
};

/** The original panel challenge remains the authority; the animation only presents its result. */
function useCodeVerification(defaultMethod:"email"|"discord"){
  const pending=useRef<Pending|null>(null);
  const verifiedSession=useRef<AuthSession|null>(null);
  const dialogRef=useRef<HTMLDialogElement>(null);
  const attemptsLeft=useRef(5);
  const [open,setOpen]=useState(false);
  const [method,setMethod]=useState(defaultMethod);
  const [busy,setBusy]=useState(false);
  const [theme,setTheme]=useState<"light"|"dark">("dark");
  const [accent,setAccent]=useState("#4C7DFF");

  const verifyCode=useCallback(async(code:string):Promise<{ok:boolean;attemptsLeft:number}>=>{
    const request=pending.current;
    if(!request)throw new ApiError(401,"Verification challenge is no longer active.");
    setBusy(true);
    let animationPending=false;
    try{
      const endpoint=request.method==="email"?"/auth/email-otp/verify":"/auth/discord-mfa/verify";
      const session=await api.post<AuthSession>(endpoint,{challengeId:request.challengeId,code});
      if(pending.current!==request)throw new ApiError(401,"Verification was cancelled.");
      verifiedSession.current=session;
      animationPending=true;
      return {ok:true,attemptsLeft:5};
    }catch(error){
      if(error instanceof ApiError&&error.status===401){
        const message=error.message.toLowerCase();
        if(message.includes("expired")||message.includes("too many attempts")){
          attemptsLeft.current=0;
          return {ok:false,attemptsLeft:0};
        }
        if(message.includes("invalid verification code")){
          attemptsLeft.current=Math.max(0,attemptsLeft.current-1);
          return {ok:false,attemptsLeft:attemptsLeft.current};
        }
      }
      throw error;
    }finally{
      if(!animationPending)setBusy(false);
    }
  },[]);

  const verifyEmailOtp:EmailOtpHandler=useCallback((challengeId,kind=defaultMethod)=>new Promise<AuthSession>((resolve,reject)=>{
    if(pending.current){reject(new ApiError(409,"Verification is already open."));return;}
    attemptsLeft.current=5;
    verifiedSession.current=null;
    pending.current={challengeId,method:kind,resolve,reject};
    setMethod(kind);
    setBusy(false);
    setOpen(true);
  }),[defaultMethod]);

  const finishVerified=useCallback(()=>{
    const request=pending.current;
    const session=verifiedSession.current;
    if(!request||!session)return;
    pending.current=null;
    verifiedSession.current=null;
    setBusy(false);
    setOpen(false);
    request.resolve(session);
  },[]);

  const cancel=useCallback(()=>{
    if(busy)return;
    const request=pending.current;
    pending.current=null;
    verifiedSession.current=null;
    setOpen(false);
    request?.reject(new ApiError(401,"Verification cancelled. Sign in or register again to request a new code."));
  },[busy]);

  useEffect(()=>{
    if(open){
      if(!dialogRef.current?.open)dialogRef.current?.showModal();
    }else if(dialogRef.current?.open){
      dialogRef.current.close();
    }
  },[open]);

  useEffect(()=>{
    const updateTheme=()=>{
      setTheme(document.documentElement.getAttribute("data-color-mode")==="light"?"light":"dark");
      const primary=getComputedStyle(document.documentElement).getPropertyValue("--nb-primary").trim();
      setAccent(primary||"#4C7DFF");
    };
    updateTheme();
    const observer=new MutationObserver(updateTheme);
    observer.observe(document.documentElement,{attributes:true,attributeFilter:["data-color-mode","style","class"]});
    return ()=>observer.disconnect();
  },[]);

  useEffect(()=>()=>{pending.current?.reject(new ApiError(401,"Verification cancelled."));pending.current=null;},[]);

  const Domino=method==="discord"?OtpDominoEight:OtpDominoSix;
  const dialog=<dialog
    ref={dialogRef}
    onCancel={event=>{event.preventDefault();cancel();}}
    aria-label={method==="discord"?"Discord two-factor verification":"Email verification"}
    className="nimbus-email-otp m-auto w-[min(440px,calc(100vw-24px))] rounded-3xl border border-[var(--nb-border)] bg-[var(--nb-surface-raised)] p-3 text-[var(--nb-text)] shadow-2xl backdrop:bg-black/65"
  >
    <div className="space-y-3">
      <div className="nimbus-domino-fit">
        <div className="nimbus-domino-scaled">
          <Domino
            key={method}
            theme={theme}
            accent={accent}
            destination={method==="discord"?"Code sent to your Discord DMs":"Code sent to your registered email"}
            attempts={5}
            resendAfter={30}
            autoFocus
            sound={false}
            showResend={false}
            verify={verifyCode}
            resend={async()=>{}}
            onVerified={finishVerified}
          />
        </div>
      </div>
      <button type="button" className="btn-ghost w-full" disabled={busy} onClick={cancel}>
        Cancel and go back
      </button>
    </div>
  </dialog>;
  return {verifyEmailOtp,dialog};
}

export function useEmailOtpVerification(){return useCodeVerification("email");}
export function useDiscordOtpVerification(){return useCodeVerification("discord");}
