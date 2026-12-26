"use client";

/** Vector recreation of the supplied four-second Nimbus crown/ripple intro.
 * The SVG is inlined so no media download, codec, font asset or autoplay is required. */
export function NativeIntroAnimation({onComplete}:{onComplete?:()=>void}) {
  return <svg className="nimbus-ripple-intro" viewBox="0 -10 320 200" aria-hidden="true"
    onAnimationEnd={event=>{if(event.target===event.currentTarget&&event.animationName==="nimbus-ripple-lifetime")onComplete?.();}}>
    <g className="nimbus-ripple-rings" fill="none" stroke="white">
      <circle className="nimbus-ripple-outer" cx="160" cy="90" r="94" strokeWidth=".85"/>
      <circle className="nimbus-ripple-middle" cx="160" cy="90" r="94" strokeWidth="1.1"/>
      <circle className="nimbus-ripple-inner" cx="160" cy="90" r="94" strokeWidth="8"/>
    </g>
    <g className="nimbus-ripple-crown">
      <g transform="translate(150 82)" fill="none" stroke="white" strokeWidth=".9" strokeLinecap="round" strokeLinejoin="round">
        <path d="M1.5 5.2 4 12.4Q10 10.4 16 12.4L18.5 5.2 13.2 9.2 10 1.9 6.8 9.2Z"/>
        <path d="M4.2 14.1Q10 12.1 15.8 14.1"/>
        <circle cx="1.5" cy="4.5" r="1" fill="black"/><circle cx="10" cy="1.5" r="1.15" fill="black"/><circle cx="18.5" cy="4.5" r="1" fill="black"/>
      </g>
    </g>
    <circle className="nimbus-ripple-dot" cx="160" cy="90" r="1.6" fill="white"/>
    <text className="nimbus-ripple-title" x="128" y="101" fill="white" fontSize="32" fontWeight="800" letterSpacing="-.45" fontFamily="Arial, Helvetica, sans-serif">Nimbus</text>
  </svg>;
}
