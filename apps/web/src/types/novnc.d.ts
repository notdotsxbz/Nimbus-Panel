declare module "@novnc/novnc" {
  export default class RFB {
    constructor(target:HTMLElement,url:string,options?:{credentials?:{password?:string}});
    scaleViewport:boolean;
    disconnect():void;
    addEventListener(name:string,callback:()=>void):void;
  }
}
