import {BrowserWindow} from 'electron';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID,createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {workspaceAssetDir} from './paths.ts';
import type {WorksRepo} from './works-repo.ts';

const hash=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
const wait=(n:number)=>new Promise(resolve=>setTimeout(resolve,n));
const read=(p:string)=>JSON.parse(fs.readFileSync(p,'utf8'));
const write=(p:string,x:unknown)=>fs.writeFileSync(p,JSON.stringify(x,null,2),{flag:'wx'});
const plain=(s:string)=>s.replace(/[<>&"']/g,'').slice(0,75);
const active=new Set<string>();
let inputOwner:string|undefined;
export const prepareIntent=/^(?:请|帮我)?把这条广告改成适合不同海外平台的版本[，, ]*准备文案和发布计划[。！]?$/;
export const inspectIntent=/^(?:请|帮我)?打开本地商品页[，, ]*播放广告并修改询盘按钮[。！]?$/;

// This is a new local browser document, never a handle to an arbitrary site.
// Only the two named controls are eligible. The action is preview-only.
function page(product:string){
 return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src 'self' file:; img-src 'self' file:; script-src 'self' file:; style-src 'unsafe-inline'; form-action 'none';base-uri 'none'"><meta name="viewport" content="width=device-width,initial-scale=1"><title>本地商品页 · LION</title>
<style>*{box-sizing:border-box}body{margin:auto;max-width:1320px;background:#f7f5ee;color:#172e2b;font:16px system-ui}header,footer{padding:24px 4%;display:flex;align-items:center;justify-content:space-between;gap:14px}header{border-bottom:1px solid #ccc9bd}main{display:grid;grid-template-columns:60% 1fr;gap:4%;align-items:center;padding:44px 4%}video{width:100%;border-radius:9px;background:#162821}h1{font:46px/1.04 Georgia;margin:20px 0}p{line-height:1.65}button,input{color:inherit;background:transparent;border:1px solid #879b93;border-radius:8px;font:inherit;padding:10px 14px;cursor:pointer}input{width:100%}#cta{color:white;background:#274e42;margin-top:18px}#target{outline:3px solid #17856b;outline-offset:6px;position:fixed;pointer-events:none;transition:all 180ms;border-radius:6px;display:none}footer{background:#122d27;color:#fff;flex-wrap:wrap}small{color:#6d766d}#help{font-size:13px;color:#c5dfd8}#play{margin-top:13px}label{display:block;margin:12px 0}aside{padding:18px 4%;color:#5f6d64}@media(max-width:760px){main{grid-template-columns:1fr;gap:14px;padding:14px}h1{font-size:32px}}</style>
<header><b>${plain(product)}</b><small>LION　/　本地商品页预览　·　未发布</small></header>
<main><div><video id="film" playsinline controls poster="cover.jpg" src="review.mp4"></video><button id="play">播放作品</button></div>
<div><small>PRODUCT FILM</small><h1>A closer look.</h1><p>Watch the product in use. For specifications and availability, contact our team.</p><label for="copy">询盘按钮文案</label><input id="copy" maxlength="40" value="Ask us"><button id="cta" disabled>Ask us</button></div></main>
<footer><strong id="status">仅本页 · 可随时接管</strong><div id="help">空格暂停 / 恢复　按 Esc 停止　点击接管</div></footer><aside>本地草稿。询盘入口未连接账号，不能发送消息。</aside><div id="target"></div><script src="review.js"></script>`;
}
const script=`const $=id=>document.getElementById(id),film=$('film'),edit=$('copy');
window.proof={clicked:false,typed:0,events:[]};
$('play').onclick=e=>{window.proof.clicked=e.isTrusted;film.play().catch(()=>{});$('play').textContent='播放中'};
edit.onfocus=()=>edit.select();
edit.oninput=e=>{if(e.isTrusted)window.proof.typed++;$('cta').textContent=edit.value};
window.mark=(id,label)=>{const t=$('target');$('status').textContent=label;t.style.display='none';
if(!id)return;const r=$(id).getBoundingClientRect();Object.assign(t.style,{display:'block',left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px'});
const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);return document.elementFromPoint(x,y)===$(id)?[x,y]:null};
window.result=()=>({...window.proof,time:film.currentTime,decoded:film.getVideoPlaybackQuality().totalVideoFrames,copy:$('cta').textContent,focused:document.activeElement===edit});`;
export async function prepareLocal(repo:WorksRepo,projectId:string,assetId:string,ff:string){
 const source=repo.getAsset(assetId);
 if(!source||source.projectId!==projectId||source.kind!=='video'||source.role!=='review_draft')throw Error('请先在作品库中导出审阅版。');
 const base=fs.realpathSync(workspaceAssetDir(projectId)),p=path.resolve(base,source.relPath);
 if(!p.startsWith(base+path.sep)||fs.realpathSync(p)!==p||fs.lstatSync(p).isSymbolicLink()||path.extname(p).toLowerCase()!=='.mp4')throw Error('SOURCE');
 const digest=hash(fs.readFileSync(p));if(digest!==source.digest.replace(/^sha256[-:]/i,''))throw Error('HASH');
 const title=plain(repo.getProductTruth(projectId)?.name||'Product collection');
 const id='share-'+hash(JSON.stringify([digest,assetId,title,'v1'])).slice(0,24);
 const folder=path.join(base,id),receipt=path.join(folder,'plan.json');
 if(active.has(projectId))throw Error('已在处理本项目');
 if(fs.existsSync(folder)){
   if(fs.realpathSync(folder)!==folder||!fs.existsSync(receipt))throw Error('INCOMPLETE_DRAFT');
   const r=read(receipt);
   if(r.assetId!==assetId||r.digest!==digest||r.id!==id||!['review.mp4','vertical.mp4','square.mp4','cover.jpg'].every(n=>hash(fs.readFileSync(path.join(folder,n)))===r.files[n]))throw Error('CHANGED');
   return r;
 }
 const temp=path.join(base,'.prep-'+randomUUID());
 active.add(projectId);
 try{
  fs.mkdirSync(temp);fs.copyFileSync(p,path.join(temp,'review.mp4'),fs.constants.COPYFILE_EXCL);
  if(hash(fs.readFileSync(path.join(temp,'review.mp4')))!==digest)throw Error('CHANGED');
  const encode=async(...args:string[])=>promisify(execFile)(ff,['-v','error','-nostdin','-xerror','-n',...args],{cwd:temp,windowsHide:true,timeout:200000});
  const start=Date.now();
  await encode('-i','review.mp4','-frames:v','1','-q:v','2','cover.jpg');
  const targets=[];
  for(const [network,h,output] of [['Instagram',1080,'square.mp4'],['TikTok',1920,'vertical.mp4']] as const){
   const filter='[0:v]split=2[bg][fg];[bg]scale=270:'+h/4+':force_original_aspect_ratio=increase,crop=270:'+h/4+',gblur=sigma=20,eq=brightness=-0.16:saturation=0.64,scale=1080:'+h+',setsar=1[b];[fg]scale=1080:'+h+':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[f];[b][f]overlay=(W-w)/2:(H-h)/2:shortest=1,format=yuv420p[out]';
   await encode('-i','review.mp4','-filter_complex',filter,'-map','[out]','-map','0:a?','-c:a','aac','-ar','48000','-b:a','192k','-c:v','libx264','-preset','veryfast','-threads','5','-crf','17','-movflags','+faststart',output);
   await encode('-i',output,'-f','null','-');
   targets.push({network,file:output,width:1080,height:h,status:'LOCAL_DRAFT',title,
     copy:network==='Instagram'?title+' • A closer look at the details. Message us for dimensions and availability. #ProductDetails':title+' in action. What would you like to see up close? #ProductDemo',
     disclosure:'Check AI and advertising labels with the account owner before release.',scheduledAt:null,externalId:null});
  }
  fs.writeFileSync(path.join(temp,'index.html'),page(title));fs.writeFileSync(path.join(temp,'review.js'),script);
  const files=Object.fromEntries(fs.readdirSync(temp).map(n=>[n,hash(fs.readFileSync(path.join(temp,n)))]));
  write(path.join(temp,'plan.json'),{id,assetId,digest,targets,files,remote:'EXTERNAL_AUTH_REQUIRED',elapsedMs:Date.now()-start});
  fs.renameSync(temp,folder);return read(receipt);
 }finally{active.delete(projectId)}
}

export async function inspectLocal(repo:WorksRepo,projectId:string,info:{id:string;assetId:string},authorized:boolean){
 if(inputOwner||!authorized||!/^share-[a-f0-9]{24}$/.test(info.id))throw Error('DENIED');
 const dir=path.join(fs.realpathSync(workspaceAssetDir(projectId)),info.id);
 const title=plain(repo.getProductTruth(projectId)?.name||'Product collection');
 const entry=path.join(dir,'index.html');
 if(fs.realpathSync(dir)!==dir||![page(title),page(title).replace('按 Esc 停止','双击 Esc 停止')].includes(fs.readFileSync(entry,'utf8'))||fs.readFileSync(path.join(dir,'review.js'),'utf8')!==script)throw Error('CHANGED');
 const id=randomUUID(),evidence=path.join(dir,id);fs.mkdirSync(evidence);
 const win=new BrowserWindow({title:'LION · 浏览器预览',width:1120,height:760,show:false,autoHideMenuBar:true,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,partition:'local-preview-'+id,backgroundThrottling:false}});
 inputOwner=id;
 const wc=win.webContents,url=pathToFileURL(entry).href,events:object[]=[];
 const start=Date.now();
 let paused=false,stop='',busy=false;
 const mark=(name:string,label:string)=>wc.executeJavaScript('window.mark('+JSON.stringify(name)+','+JSON.stringify(label)+')');
 const record=(action:string,more={})=>{events.push({at:Date.now(),action,...more});fs.writeFileSync(path.join(evidence,'actions.json'),JSON.stringify(events))};
 const abort=(why:string)=>{if(!stop){stop=why;record('halt',{reason:stop})}};
 const check=async()=>{
   while(paused&&!stop&&Date.now()-start<28000)await wait(80);
   if(Date.now()-start>=28000)abort('timeout');
   if(stop||win.isDestroyed()||!win.isFocused()||wc.getURL()!==url||inputOwner!==id)throw Error(stop||'window');
 };
 wc.setWindowOpenHandler(()=>({action:'deny'}));
 wc.on('will-navigate',e=>{e.preventDefault();abort('navigation')});
 wc.on('before-input-event',(e,k)=>{
  if(k.type!=='keyDown'||k.isAutoRepeat)return;
  if(k.key==='Escape'){e.preventDefault();abort('escape')}
  else if(k.key===' '){e.preventDefault();paused=!paused;record(paused?'pause':'resume');void mark('',paused?'已暂停 · 空格继续':'已恢复')}
  else abort('manual');
 });
 wc.on('before-mouse-event',(_e,m)=>{if(m.type==='mouseDown'&&!busy)abort('manual')});
 win.on('blur',()=>abort('blur'));win.on('resize',()=>abort('resize'));win.on('closed',()=>abort('closed'));
 let capturing=false;
 const timer=setInterval(async()=>{
  if(capturing||win.isDestroyed()||!win.isVisible()||wc.getURL()!==url)return;
  capturing=true;
  try{const at=Date.now(),frame=await wc.capturePage();if(!frame.isEmpty())fs.writeFileSync(path.join(evidence,at+'.jpg'),frame.resize({width:1040}).toJPEG(86))}catch{abort('capture')}finally{capturing=false}
 },140);
 const tap=async(name:'play'|'copy',label:string)=>{
   await check();const pos=await mark(name,label);if(!pos)throw Error('obstructed');
   record('observe',{target:name,pos});await wait(1350);await check();
   if(JSON.stringify(pos)!==JSON.stringify(await mark(name,label)))throw Error('moved');
   await check();const [x,y]=pos;
   busy=true;
   try{for(const type of ['mouseDown','mouseUp'] as const)wc.sendInputEvent({type,x,y,button:'left',clickCount:1})}
   finally{busy=false}
   record('mouse',{target:name,x,y});await wait(360);
 };
 try{
   await win.loadURL(url);win.show();await wait(750);await check();
   await tap('play','已定位作品 · 播放并核对解码结果');
   const playback=await wc.executeJavaScript('window.result()');record('playback',playback);
   if(!playback.clicked||!playback.decoded)throw Error('playback');
   await tap('copy','已定位询盘文案 · 只编辑预览');
   const text='Get details';
   for(const keyCode of text){
    await check();if(!(await wc.executeJavaScript('window.result().focused')))throw Error('focus');
    await check();wc.sendInputEvent({type:'char',keyCode});record('keyboard',{keyCode});await wait(110);
   }
   await check();const result=await wc.executeJavaScript('window.result()');record('readback',result);
   if(result.copy!==text||result.typed!==text.length||result.time<=playback.time)throw Error('readback');
   await check();
   write(path.join(evidence,'preview.json'),{id,result,source:info.assetId,published:false});
   fs.writeFileSync(path.join(evidence,'applied.html'),page(title).replaceAll('Ask us',text).replace('src="review.mp4"','src="../review.mp4"').replace('src="review.js"','src="../review.js"').replace('poster="cover.jpg"','poster="../cover.jpg"'),{flag:'wx'});
   await mark('','已核对播放与文案 · 仅保存为本地预览');await wait(1500);
   return {id,ok:true,copy:text,time:result.time};
 }catch(e){abort(String(e).slice(0,70));return {id,ok:false,reason:stop}}
 finally{clearInterval(timer);try{if(!win.isDestroyed()){win.removeAllListeners('closed');win.removeAllListeners('blur');win.destroy()}}finally{if(inputOwner===id)inputOwner=undefined}}
}

