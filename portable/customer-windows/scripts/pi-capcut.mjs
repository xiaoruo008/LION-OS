export async function inspectCapcutInputs(env) {
  const url=new URL(env.LION_CAPCUT_URL);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.pathname!=='/invoke'||url.username||url.password||
     url.search||url.hash||!/^[a-f0-9]{64}$/.test(env.LION_CAPCUT_TOKEN))throw Error('Missing local scope');
  const res=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
    headers:{authorization:'Bearer '+env.LION_CAPCUT_TOKEN,'Content-Type':'application/json'},
    body:JSON.stringify({name:'lion_capcut_preflight',arguments:{}})});
  if(!res.ok)throw Error('Operator unavailable');
  const data=await res.json();
  if(data.operation!=='CAPCUT_SOURCE_INVENTORY'||data.editAuthorized!==false)throw Error('No inventory receipt');
  return data;
}
export default function(pi) {
  if(process.env.LION_CAPCUT_PREFLIGHT_ONLY==='1') {
    pi.on('session_start',async(_event,ctx)=>{
      try { await inspectCapcutInputs(process.env); }
      finally { ctx.shutdown(); }
    });
  }
  pi.registerTool({name:'lion_capcut_preflight',label:'CapCut media check',
    description:'Check current project media readiness without editing or publishing.',
    parameters:{type:'object',properties:{},additionalProperties:false},
    async execute(){const details=await inspectCapcutInputs(process.env);return {content:[{type:'text',text:JSON.stringify(details)}],details}}});
}

