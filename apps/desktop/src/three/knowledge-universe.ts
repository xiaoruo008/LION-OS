/**
 * LOOP04 PHASE 6 — 历史 UI 恢复：V7 `createScene()` 逐字搬运。
 * 来源：reports/PHASE35_UI_HISTORY_RECOVERY/UI_CANDIDATE_EVIDENCE/v7_829665a1/src_renderer_app.js
 * 原 commit 829665a1ad86c84f275c777db2927dcf4c12daae（用户认可版本）。
 * 仅替换 5 个外部触点（host / detailEl / getLowMotion / onNodeFocus / onActivity），
 * 新增 rafId/disposed/ro/stats 以支持 React 卸载与只读性能验证。场景本体一行未改。
 */
import * as THREE from 'three';

export interface KuOptions {
  readonly host: HTMLElement;
  readonly detailEl: HTMLElement | null;
  readonly getLowMotion: () => boolean;
  readonly onNodeFocus: (node: string) => void;
  readonly onActivity: (text: string) => void;
}

export interface KnowledgeUniverseHandle {
  resize(): void;
  pulse(): void;
  setState(s: 'IDLE' | 'LISTENING' | 'THINKING' | 'WORKING' | 'WAITING_APPROVAL' | 'DONE' | 'ERROR'): void;
  reset(): void;
  dispose(): void;
  readonly stats: { frames: number; startedAt: string; gpuRenderer: string };
}

export const kuProcessStats = (): { created: number; disposed: number } => ({
  created: processStats.created, disposed: processStats.disposed,
});
const processStats = { created: 0, disposed: 0 };

export function createKnowledgeUniverse(opts: KuOptions): KnowledgeUniverseHandle {
const { host, detailEl, getLowMotion, onNodeFocus, onActivity } = opts;
const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(42,1,.1,100),renderer=new THREE.WebGLRenderer({antialias:false,alpha:true});renderer.setPixelRatio(Math.min(devicePixelRatio,host.clientWidth>1000?.75:1.25));host.appendChild(renderer.domElement);camera.position.set(0,0,13);const group=new THREE.Group();scene.add(group);const core=new THREE.Mesh(new THREE.IcosahedronGeometry(1.22,3),new THREE.MeshPhongMaterial({color:0x8c8efc,emissive:0x4033ad,shininess:100,transparent:true,opacity:.85,wireframe:true}));group.add(core);const glow=new THREE.Mesh(new THREE.SphereGeometry(1.05,32,32),new THREE.MeshBasicMaterial({color:0x7865ee,transparent:true,opacity:.22}));group.add(glow);
 const inner=new THREE.Mesh(new THREE.IcosahedronGeometry(.72,2),new THREE.MeshPhongMaterial({color:0x263987,emissive:0x253f9a,emissiveIntensity:.55,flatShading:true}));group.add(inner);
 const orbits: THREE.Mesh[]=[];([[2.05,.12,.35],[2.5,1.2,.35],[2.92,.62,1.3]] as const).forEach(([radius,rx,ry],i)=>{const orbit=new THREE.Mesh(new THREE.TorusGeometry(radius,.012,6,128),new THREE.MeshBasicMaterial({color:i===1?0x33d1ff:0x7a5cff,transparent:true,opacity:.3,blending:THREE.AdditiveBlending}));orbit.rotation.set(rx,ry,.15);group.add(orbit);orbits.push(orbit)});
 for(const [radius,opacity] of [[1.25,.1],[1.55,.055]] as const){const halo=new THREE.Mesh(new THREE.SphereGeometry(radius,24,24),new THREE.MeshBasicMaterial({color:0x7a5cff,transparent:true,opacity:Number(opacity),depthWrite:false,blending:THREE.AdditiveBlending}));group.add(halo)}
 scene.add(new THREE.AmbientLight(0xaaaaff,2));const light=new THREE.PointLight(0x9f87ff,80);light.position.set(2,3,5);scene.add(light);const names=['Agents','Tasks','Skills','Memory','Works','Tools'] as const,colors=[0x7cc7ff,0xa58aff,0x74e0d0,0xc8a5ff,0xffb8d5,0xffd4a7] as const,nodes: THREE.Mesh[]=[];names.forEach((name,i)=>{const a=i*Math.PI*2/6,pos=new THREE.Vector3(Math.cos(a)*3.5,Math.sin(a)*2.4,Math.sin(a*2)*.8);const mesh=new THREE.Mesh(new THREE.IcosahedronGeometry(.34,1),new THREE.MeshPhongMaterial({color:colors[i]!,emissive:colors[i]!,emissiveIntensity:.4,flatShading:true}));mesh.position.copy(pos);mesh.userData={name};group.add(mesh);nodes.push(mesh);const points=[new THREE.Vector3(),pos];const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineBasicMaterial({color:colors[i]!,transparent:true,opacity:.38}));group.add(line)});const particles=new THREE.BufferGeometry(),arr=[];for(let i=0;i<350;i++){const r=2+Math.random()*4,a=Math.random()*Math.PI*2;arr.push(Math.cos(a)*r,(Math.random()-.5)*6,Math.sin(a)*r)}particles.setAttribute('position',new THREE.Float32BufferAttribute(arr,3));const dust=new THREE.Points(particles,new THREE.PointsMaterial({color:0xaaa5ff,size:.028,transparent:true,opacity:.65}));scene.add(dust);
 const streamArray=new Float32Array(96*3),streamGeo=new THREE.BufferGeometry();streamGeo.setAttribute('position',new THREE.BufferAttribute(streamArray,3));const streams=new THREE.Points(streamGeo,new THREE.PointsMaterial({color:0x33d1ff,size:.055,transparent:true,opacity:.7,blending:THREE.AdditiveBlending,depthWrite:false}));group.add(streams);
 let focusPoint=new THREE.Vector3(),lookPoint=new THREE.Vector3(),streamBoost=0;let rotation={x:.12,y:0},zoom=13,drag=false,last={x:0,y:0},moved=false;renderer.domElement.addEventListener('pointerdown',e=>{drag=true;moved=false;last={x:e.clientX,y:e.clientY};renderer.domElement.setPointerCapture(e.pointerId)});renderer.domElement.addEventListener('pointermove',e=>{if(!drag)return;const dx=e.clientX-last.x,dy=e.clientY-last.y;if(Math.abs(dx)+Math.abs(dy)>2)moved=true;rotation.y+=dx*.006;rotation.x=Math.max(-.8,Math.min(.8,rotation.x+dy*.006));last={x:e.clientX,y:e.clientY}});renderer.domElement.addEventListener('pointerup',e=>{drag=false;if(moved)return;const rect=renderer.domElement.getBoundingClientRect(),mouse=new THREE.Vector2((e.clientX-rect.left)/rect.width*2-1,-(e.clientY-rect.top)/rect.height*2+1),ray=new THREE.Raycaster();ray.setFromCamera(mouse,camera);const hit=ray.intersectObjects(nodes)[0];if(hit){const name=hit.object.userData.name;if(detailEl) detailEl.innerHTML=`<b>${name} · 节点已聚焦</b><span>拖拽探索与 ${name} 关联的知识网络</span>`;zoom=10;focusPoint.copy(hit.object.position).multiplyScalar(.4);onNodeFocus(name);onActivity(`聚焦 ${name} 节点`)}});renderer.domElement.addEventListener('wheel',e=>{e.preventDefault();zoom=Math.max(7,Math.min(20,zoom+e.deltaY*.012))},{passive:false});function resize(){const w=host.clientWidth,h=host.clientHeight;if(!w||!h)return;camera.aspect=w/h;camera.updateProjectionMatrix();renderer.setSize(w,h)}const ro = new ResizeObserver(resize); ro.observe(host);resize();let intensity=0,frameAt=0,disposed=false,rafId=0,frameCount=0;function animate(frameTime = 0){if(disposed)return;rafId=requestAnimationFrame(animate);if(getLowMotion()&&frameTime-frameAt<66)return;frameAt=frameTime;frameCount++;group.rotation.x+=(rotation.x-group.rotation.x)*.08;group.rotation.y+=(rotation.y-group.rotation.y)*.08;if(!getLowMotion())rotation.y+=.0015;camera.position.z+=(zoom-camera.position.z)*.08;lookPoint.lerp(focusPoint,.07);camera.lookAt(lookPoint);orbits.forEach((o,i)=>{if(!getLowMotion())o.rotation.z+=(i%2?-.0015:.0018)});core.rotation.y+=getLowMotion()?0:.007;core.rotation.x+=getLowMotion()?0:.003;const scale=1+(getLowMotion()?0:Math.sin(performance.now()*.002)*.07)+intensity;glow.scale.setScalar(scale);intensity*=.95;dust.rotation.y+=getLowMotion()?0:.0004;const now=getLowMotion()?0:performance.now()*.00025;for(let j=0;j<96;j++){const node=nodes[j%6]!.position,t=(now+j/96*5)%1,k=j*3;streamArray[k]=node.x*t;streamArray[k+1]=node.y*t;streamArray[k+2]=node.z*t}streamGeo.getAttribute('position').needsUpdate=true;streams.material.opacity=.48+streamBoost*.42;streamBoost*=.97;renderer.render(scene,camera)}animate();const handle: KnowledgeUniverseHandle = {resize,pulse(){intensity=.45;streamBoost=1},setState(s){const c=s==='WORKING'?0x69d7ff:s==='DONE'?0x6cf5cf:s==='ERROR'?0xff719b:s==='WAITING_APPROVAL'?0xffb347:s==='THINKING'?0xb58aff:s==='LISTENING'?0x33d1ff:0x7865ee;glow.material.color.setHex(c);core.material.emissive.setHex(c)},reset(){rotation={x:.12,y:0};zoom=13;focusPoint.set(0,0,0)},
  dispose() {
    disposed = true;
    cancelAnimationFrame(rafId);
    ro.disconnect();
    renderer.dispose();
    renderer.domElement.remove();
    processStats.disposed += 1;
  },
  stats: {
    get frames() { return frameCount; },
    startedAt: new Date().toISOString(),
    gpuRenderer: 'WebGL2',
  },
};
processStats.created += 1;
return handle;
}
