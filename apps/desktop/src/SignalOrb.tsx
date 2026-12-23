import {useEffect, useRef} from 'react';

export type Phase='idle'|'listening'|'thinking'|'analysis'|'waiting'|'render'|'paused'|'done'|'error';
const speed={idle:.22,listening:1.45,thinking:.96,analysis:.84,waiting:.16,render:.72,paused:0,done:.35,error:.12};

export function SignalOrb({phase,small,level,tint}:{phase:Phase;small:boolean;level?:{current:number};tint?:number}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const over=useRef(false), elapsed=useRef(0);
  useEffect(()=>{
    const el=canvas.current!;
    const ctx=el.getContext('2d');
    if (!ctx) return;
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    const light=navigator.hardwareConcurrency<=4 || small;
    const scale=small?.52:Math.min(devicePixelRatio*1.5,2.5);
    el.width=el.height=480*scale;
    ctx.setTransform(scale,0,0,scale,240*scale,240*scale);
    const tau=Math.PI*2;
    let frame=0,last=0,hover=0;
    const hue=phase==='error'?14:phase==='done'?168:phase==='waiting'?212:tint??202;
    const ink=(a:number,l=76)=>'hsla('+hue+',95%,'+l+'%,'+a+')';
    function draw(c:CanvasRenderingContext2D,now:number) {
      const still=reduced.matches || !speed[phase];
      if (!still) frame=requestAnimationFrame(t=>draw(c,t));
      if (!still && last && now-last<(light?78:32)) return;
      const dt=last?Math.min(.12,(now-last)/1000):0;
      last=now;
      hover+=((over.current?1:0)-hover)*.12;
      elapsed.current+=dt*(speed[phase]+hover*.5);
      const t=elapsed.current;
      c.clearRect(-240,-240,480,480);
      c.save();
      c.scale(1+hover*.045,1+hover*.045);
      const mic=phase==='listening'?Math.min(1,level?.current??0):0;
      const r=139+Math.sin(t*3)*2.3+mic*16;
      const halo=c.createRadialGradient(0,0,0,0,0,235);
      halo.addColorStop(0,'#0b1627');halo.addColorStop(.49,'#101a2b');halo.addColorStop(.6,ink(.22,52));halo.addColorStop(1,ink(0));
      c.fillStyle=halo;c.fillRect(-236,-236,472,472);
      function arc(radius:number,angle:number,len:number,width:number,color:string) {
        c.strokeStyle=color;c.lineWidth=width;c.beginPath();c.arc(0,0,radius,angle,angle+len);c.stroke();
      }
      for (let i=0;i<180;i++) {
        const a=i*tau/180+t*.1;
        arc(183,a,.003,i%15===0?9:i%5===0?4:2,ink(i%15===0?.84:.23));
        if(i%15===0) arc(171,a+.04,.44,.6,ink(.32));
      }
      for(let i=0;i<(light?30:154);i++){
        const a=i*2.39996+t*(.2+(i%10)*.03),d=145+Math.sin(i*59)*62;
        c.fillStyle=ink(.4+.34*Math.sin(t*3+i));c.fillRect(Math.cos(a)*d,Math.sin(a)*d,i%10===1?2:1,1);
      }
      const g=c.createRadialGradient(-46,-58,0,0,0,r);
      for(const [s,v] of [[0,'#263b54'],[.42,'#111f32'],[.7,'#06101c'],[.88,'#0c213b'],[.975,'#295275'],[1,'#a4d7fe']] as const)g.addColorStop(s,v);
      c.fillStyle=g;c.beginPath();c.arc(0,0,r,0,tau);c.fill();
      c.save();c.rotate(-.31+Math.sin(t*.7)*.12);
      // Latitude bands follow a rotating sphere. Point size and brightness fall off on the far side.
      const count=light?30:62;
      for(let i=0;i<count;i++) {
        const u=(i+.5)/count*Math.PI;
        const ring=Math.sin(u), y=Math.cos(u);
        const n=Math.floor(ring*(light?65:142));
        c.fillStyle=ink(.44+.22*Math.sin(i*.3+t),86);
        c.beginPath();
        for(let j=0;j<n;j++){
          const a=j*tau/n+t*.55;
          const x=ring*Math.cos(a), z=ring*Math.sin(a);
          if(z*.94+y*.34<0)continue;
          const wave=Math.sin(x*4+y*6+t*2)*Math.sin(u)*(.08+hover*.04);
          const v=(y*.94-z*.34+z*wave);
          const s=(1.5+.55*Math.cos(i*.4+t))*(light?1.6:1);
          c.rect(x*r,v*r,s,s);
        }
        c.fill();
      }
      c.restore();
      c.globalCompositeOperation='lighter';
      for(let i=0;i<4;i++) {
        c.save();c.rotate(-.45+i*.78+t*.055);
        c.scale(1,.38+.12*Math.cos(t+i*2));
        arc(r+20,0,tau,.85,ink(.5));
        const a=t*(i%2===0?.65:-.75)+i*1.56;
        for(let j=0;j<22;j++)arc(r+20,a+j*.052,.053,1+j*.11,ink(j*.034,85));
        c.scale(1,2);
        const x=Math.cos(a+1.14)*(r+20),y=Math.sin(a+1.14)*(r+20)/2;
        const flare=c.createRadialGradient(x,y,0,x,y,11);
        flare.addColorStop(0,'#fff');flare.addColorStop(.22,ink(.9));flare.addColorStop(1,ink(0));
        c.fillStyle=flare;c.fillRect(x-12,y-12,24,24);
        c.restore();
      }
      for(let i=0;i<5;i++)arc(r+4+i*2,t+i*1.26,.67,.65,ink(.5));
      if(mic>0){
        c.strokeStyle=ink(.94,90);c.lineWidth=2.2;c.beginPath();
        for(let i=-90;i<=90;i++){const y=mic*32*Math.cos(i/90*Math.PI/2)*Math.sin(i*.15-t*7);if(i===-90)c.moveTo(i,y);else c.lineTo(i,y)}
        c.stroke()
      }
      if (phase==='analysis') {
        const y=Math.sin(t*2)*r;
        const x=Math.sqrt(r*r-y*y);
        c.fillStyle=ink(.7);c.fillRect(-x,y,2*x,1.6);
      }
      c.restore();
    }
    const restart=()=>{cancelAnimationFrame(frame);last=0;if (!document.hidden)draw(ctx,performance.now());};
    restart();document.addEventListener('visibilitychange',restart);reduced.addEventListener('change',restart);
    return ()=>{cancelAnimationFrame(frame);document.removeEventListener('visibilitychange',restart);reduced.removeEventListener('change',restart);};
  },[phase,small,tint,level]);
  return <canvas className="orb" ref={canvas} onPointerEnter={()=>over.current=true} onPointerLeave={()=>over.current=false} aria-hidden="true"/>;
}
