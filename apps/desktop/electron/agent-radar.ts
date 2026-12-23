import path from 'node:path';
import fs from 'node:fs';
import {appDataRoot} from './paths.ts';
const stable=/^v?\d+\.\d+\.\d+$/;
const version=(val:unknown)=>typeof val==='string'&&stable.test(val)?val.replace(/^v/,''):null;
export async function agentRadar(prepare:boolean){
 const script=process.env.LION_PORTABLE_HERMES_SCRIPT;
 const root=script?path.resolve(path.dirname(script),'..'):'';
 const offline=process.env.LION_EXPLICIT_OFFLINE==='1';
 const file=path.join(appDataRoot(),'agent-radar.json');
 function read(p:string){try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return {}}}
 const manifest=root?read(path.join(root,'RELEASE_MANIFEST.json')):{};
 const cache=read(file);
 const installed=[version(manifest.agents?.hermes),root?version(read(path.join(root,'runtime/pi/node_modules/@earendil-works/pi-coding-agent/package.json')).version):null];
 const urls=['https://api.github.com/repos/NousResearch/hermes-agent/releases/latest','https://registry.npmjs.org/@earendil-works/pi-coding-agent/latest'];
 const latest=offline?[version(cache.hermes),version(cache.pi)]:await Promise.all(urls.map(async (url,i)=>{
   try{
     const r=await fetch(url,{signal:AbortSignal.timeout(10000),redirect:'error',credentials:'omit',headers:{'User-Agent':'LION-Release-Radar'}});
     if(!r.ok)return null;
     const body=await r.json() as {version:string;tag_name:string;prerelease:boolean;draft:boolean};
     return version(i?body.version:!body.draft&&!body.prerelease&&body.tag_name);
   }catch{return null}
 }));
 const checkedAt=offline?String(cache.checkedAt??'未查询').slice(0,32):new Date().toISOString();
 if(!offline&&latest.every(Boolean))fs.writeFileSync(file,JSON.stringify({hermes:latest[0],pi:latest[1],checkedAt}));
 const agents=['Hermes','Pi'].map((name,i)=>{
   const current=installed[i]??null,target=latest[i]??null;
   const cmp=current&&target?target.localeCompare(current,'en',{numeric:true}):null;
   return {name,current,target,status:cmp===null?'待核实':cmp===0?'已是该版本':cmp>0?'有更新':'本机版本较高'};
 });
 const prepared=prepare&&!offline&&latest.every(Boolean)&&agents.some(a=>a.status==='有更新');
 if(prepared)fs.writeFileSync(path.join(appDataRoot(),'ota-review-'+Date.now()+'.json'),JSON.stringify({
   agents,checkedAt,build:manifest.build,stage:'INTERNAL_REVIEW',published:false,signature:null,
   requires:['compatibility','rollback','signature','release authorization']
 },null,2),{flag:'wx'});
 return {agents,checkedAt,offline,prepared};
}
