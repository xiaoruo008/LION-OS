import { useEffect, useRef, useState } from 'react';
import { call } from './api.ts';

export function useLocalDictation(lang: 'zh' | 'en', onText: (text: string) => void, onFailure: () => void) {
  const [state, setState] = useState<'idle' | 'opening' | 'recording' | 'transcribing'>('idle');
  const capture = useRef<{ recorder: MediaRecorder; stream: MediaStream; timeout: number } | null>(null);
  const generation = useRef(0);
  const level=useRef(0);
  const disposeMeter=useRef(()=>{});
  function observe(stream:MediaStream,recorder:MediaRecorder,hold:boolean){
    const ctx=new AudioContext(),node=ctx.createAnalyser();node.fftSize=1024;
    ctx.createMediaStreamSource(stream).connect(node);
    const buf=new Float32Array(node.fftSize);
    let spoken=0,quiet=0;
    const timer=window.setInterval(()=>{
      node.getFloatTimeDomainData(buf);
      const rms=Math.sqrt(buf.reduce((v,n)=>v+n*n,0)/buf.length);
      level.current=Math.max(level.current*.66,Math.min(1,rms*8));
      if(rms>.025){spoken++;quiet=0}else quiet++;
      if(!hold&&spoken>9&&quiet>37&&recorder.state==='recording')recorder.stop()
    },50);
    disposeMeter.current=()=>{level.current=0;window.clearInterval(timer);node.disconnect();void ctx.close();disposeMeter.current=()=>{}}
  }

  function cancel(update = true) {
    disposeMeter.current();generation.current++;
    const active = capture.current;
    capture.current = null;
    if (active) {
      clearTimeout(active.timeout);
      if (active.recorder.state !== 'inactive') active.recorder.stop();
      active.stream.getTracks().forEach(track => track.stop());
    }
    if (update) setState('idle');
  }
  useEffect(() => () => cancel(false), []);

  async function record(hold=false) {
    if (state === 'recording') { if(capture.current?.recorder.state==='recording')capture.current.recorder.stop(); return; }
    if (state !== 'idle') return;
    const current = ++generation.current;
    setState('opening');
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (generation.current !== current) { stream.getTracks().forEach(track => track.stop()); return; }
      const recorder = new MediaRecorder(stream);
      const acquired = stream;
      const chunks: Blob[] = [];
      const timeout = window.setTimeout(() => {
        if (generation.current !== current || recorder.state !== 'recording') return;
        if (hold) { cancel(); onFailure(); return; }
        recorder.stop();
      }, 60_000);
      capture.current = { recorder, stream, timeout };
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => { if (generation.current === current) { cancel(); onFailure(); } };
      recorder.onstop = async () => {
        clearTimeout(timeout);
        acquired.getTracks().forEach(track => track.stop());
        if (generation.current !== current) return;
        disposeMeter.current();
        capture.current = null;
        setState('transcribing');
        try {
          const blob = new Blob(chunks, { type: recorder.mimeType });
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });
          if (generation.current !== current) return;
          const response = await call<{ ok: boolean; output: { transcript?: string } | null }>('companion:transcribe', {
            audioBase64: base64, mimeType: recorder.mimeType, lang,
          });
          if (generation.current !== current) return;
          if (!response.ok || !response.output?.transcript?.trim()) { onFailure(); return; }
          onText(response.output.transcript.trim());
        } catch { if (generation.current === current) onFailure(); }
        finally { if (generation.current === current) setState('idle'); }
      };
      recorder.start();try{observe(acquired,recorder,hold)}catch{}
      setState('recording');
    } catch {
      stream?.getTracks().forEach(track => track.stop());
      if (generation.current === current) { cancel(); onFailure(); }
    }
  }
  return { state, record, cancel, level };
}
