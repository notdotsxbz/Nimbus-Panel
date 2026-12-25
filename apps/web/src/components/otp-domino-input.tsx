"use client";

import "./otp-domino-input.css";
import {useRef,type CSSProperties,type ChangeEvent,type RefObject} from "react";

type VerificationState="idle"|"checking"|"wrong"|"success"|"expired";

type OtpDominoInputProps={
  digits:number;
  value:string;
  onChange:(value:string)=>void;
  disabled?:boolean;
  state:VerificationState;
  id?:string;
  inputRef?:RefObject<HTMLInputElement|null>;
};

/**
 * Nimbus-native animated OTP input.
 * One real input remains the source of truth for keyboard entry, paste,
 * mobile one-time-code autofill and screen readers. The domino row is visual only.
 */
export function OtpDominoInput({digits,value,onChange,disabled=false,state,id="nimbus-otp-code",inputRef}:OtpDominoInputProps){
  const localInput=useRef<HTMLInputElement>(null);
  const input=inputRef??localInput;
  const normalized=Number.isInteger(digits)&&digits>=4&&digits<=10?digits:6;
  function changed(event:ChangeEvent<HTMLInputElement>){
    onChange(event.target.value.replace(/[^0-9]/g,"").slice(0,normalized));
  }
  return (
    <div
      className="nimbus-domino-input"
      data-state={state}
      data-complete={value.length===normalized}
      style={{"--otp-count":normalized,"--otp-progress":String((value.length/normalized)*100)} as CSSProperties}
      onClick={()=>input.current?.focus({preventScroll:true})}
    >
      <input
        ref={input}
        id={id}
        className="nimbus-domino-native"
        value={value}
        onChange={changed}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern={"[0-9]{"+normalized+"}"}
        maxLength={normalized}
        minLength={normalized}
        aria-label="One-time verification code"
        aria-describedby={id+"-hint"}
        aria-invalid={state==="wrong"||state==="expired"}
        disabled={disabled}
        required
        spellCheck={false}
      />
      <div className="nimbus-domino-stage" aria-hidden="true">
        <span className="nimbus-domino-track"/>
        <span className="nimbus-domino-ball"/>
        <div className="nimbus-domino-tiles">
          {Array.from({length:normalized},(_,index)=>{
            const filled=Boolean(value[index]);
            return (
              <span
                className="nimbus-domino-tile"
                data-filled={filled}
                data-active={index===value.length&&value.length<normalized}
                key={index}
                style={{"--tile-index":index} as CSSProperties}
              >
                <span className="nimbus-domino-face">{value[index]??""}</span>
                <span className="nimbus-domino-edge"/>
              </span>
            );
          })}
        </div>
      </div>
      <span id={id+"-hint"} className="sr-only">Enter {normalized} digits. Paste the complete code or type one digit at a time.</span>
    </div>
  );
}
