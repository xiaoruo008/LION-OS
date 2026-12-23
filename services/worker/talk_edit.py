"""Offline interview cut. The imported original and every delivered revision are immutable."""
import json, os, re, sys, subprocess as sp, time, hashlib, shutil, math, traceback
from pathlib import Path
root=Path(__file__).resolve().parents[2]
stack=root/'runtime/local-stack'
ffdir=stack/'runtimes/ffmpeg/ffmpeg-9.1-essentials_build/bin'
ff=ffdir/'ffmpeg.exe'
probe=ffdir/'ffprobe.exe'
src=Path(sys.argv[1]).resolve()
dest=Path.cwd()
task=dest.parent
cache=task/'timing.json'
t0=time.monotonic()
def put(p,data):
    p=Path(p)
    tmp=p.with_suffix(p.suffix+'.tmp')
    tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2),'utf8')
    tmp.replace(p)
def load(p):return json.loads(Path(p).read_text('utf8'))
def emit(role,pct,**extra):
    print(json.dumps(dict(role=role,pct=pct,secs=round(time.monotonic()-t0,2),**extra)), flush=True)
def safe():
    paused=False
    while (task/'control.txt').exists():
        cmd=(task/'control.txt').read_text('utf8').strip()
        if cmd=='cancel':raise SystemExit(3)
        if cmd!='pause':return
        if not paused:emit('paused',None)
        paused=True;time.sleep(.16)
def call(cmd,timeout=900):
    safe()
    with open('processing.log','ab') as log:
        p=sp.Popen([str(s) for s in cmd],stdin=sp.DEVNULL,stdout=sp.PIPE,stderr=log,creationflags=sp.CREATE_NO_WINDOW)
        end=time.monotonic()+timeout
        try:
            while True:
                try:out=p.communicate(timeout=.4)[0];break
                except sp.TimeoutExpired:
                    safe()
                    if time.monotonic()>end:raise TimeoutError()
            if p.returncode:raise RuntimeError(Path(cmd[0]).name)
            return out
        finally:
            if p.poll() is None:p.kill();p.wait()
def movie(*args):return call([ff,'-v','error','-xerror','-nostdin','-y','-filter_complex_threads','3',*args])
def meta(path):
    data=json.loads(call([probe,'-v','error','-show_streams','-show_format','-of','json',path]))
    v=next(x for x in data['streams'] if x['codec_type']=='video')
    a=next(x for x in data['streams'] if x['codec_type']=='audio')
    rotation=next((s['rotation'] for s in v.get('side_data_list',[]) if 'rotation' in s),0)
    return dict(w=v['width'],h=v['height'],sec=float(data['format']['duration']),fps=v['avg_frame_rate'],nominal=v['r_frame_rate'],rotation=rotation,audio=a['codec_name'],video=v['codec_name'],audioSeconds=float(a.get('duration',0)),videoSeconds=float(v.get('duration',0)))
def recognize():
    from faster_whisper import WhisperModel
    engine=WhisperModel(str(stack/'models/asr/whisper-large-v3'),device='cpu',compute_type='int8',local_files_only=True,cpu_threads=min(8,os.cpu_count() or 2))
    parts,info=engine.transcribe(str(src),beam_size=5,word_timestamps=True,condition_on_previous_text=True,initial_prompt=load('request.json').get('terms') or None)
    words=[]
    for seg in parts:
        safe()
        for w in seg.words or []:
            if w.word.strip():words.append(dict(a=round(w.start,3),b=round(w.end,3),w=w.word,p=round(w.probability,3)))
        emit('listen',min(47,9+int(38*seg.end/info.duration)),words=len(words))
    if not words:raise ValueError('no speech')
    return dict(engine='faster-whisper/large-v3',language=info.language,words=words)
def analyze():
    data=meta(src)
    if not 1<=data['sec']<=900:raise ValueError('duration')
    times=call([probe,'-v','error','-select_streams','v:0','-show_entries','packet=duration_time','-of','csv=p=0',src])
    lengths={round(float(x),3) for x in times.decode().splitlines() if re.fullmatch(r'\d+\.\d+',x)}
    data['variableDuration']=len(lengths)>1 and max(lengths)-min(lengths)>.001
    emit('listen',6)
    result=recognize()
    result['probe']=data
    put(cache,result)
    return result
def arrange(data):
    import numpy as np
    words=data['words'];end=data['probe']['sec']
    raw=movie('-i',src,'-map','0:a:0','-ar','16000','-ac','1','-f','s16le','-')
    audio=np.frombuffer(raw,dtype='<i2').astype('float32')
    rms=np.sqrt((audio[:len(audio)//320*320].reshape(-1,320)**2).mean(1))
    quiet=rms<max(70,min(600,np.percentile(rms,85)*.065))
    switches=np.diff(quiet.astype(int),prepend=0,append=0)
    cuts=[];drop=set()
    for a,b in zip(np.where(switches==1)[0],np.where(switches==-1)[0]):
        a,b=float(a)/50,float(b)/50
        if b-a>=.50 and a>0 and b<end and not any(w['a']<b-.2 and w['b']>a+.2 and w['b']-w['a']<.48 for w in words):
            cuts.append((round(a+.14,3),round(b-.15,3),'quiet'))
    # Only remove a verbatim adjacent retrace with strong word evidence. Keep negations, figures and conditional expressions.
    norm=lambda s:re.sub(r'[\W_]+','',s).lower()
    for i in range(len(words)):
        for n in range(min(12,(len(words)-i)//2),0,-1):
            left,right=words[i:i+n],words[i+n:i+n*2]
            phrase=norm(''.join(w['w'] for w in left))
            if len(phrase)<4 or phrase!=norm(''.join(w['w'] for w in right)):continue
            if re.search(r'不|别|没|无|若|如果|除非|只要|万|元|[零一二三四五六七八九十\d]|no|not|never|if|unless',phrase):continue
            a,b=left[0]['a'],right[0]['a']
            if b-a<.5 or right[0]['a']-left[-1]['b']>.55 or min(w['p'] for w in left+right)<.68 or any(x<b+.02 and y>a-.02 for x,y,_ in cuts):continue
            if i>0 and words[i-1]['b']>a+.04:continue
            drop.update(range(i,i+n));cuts.append((a,b,'retrace'));break
    spans=[];at=0;to=0
    for x,y,why in sorted(cuts)+[(end,end,'end')]:
        if x-at>.034:
            spans.append(dict(source=round(at,3),target=round(to,3),duration=round(x-at,3)))
            to+=x-at
        at=y
    def remap(v):return round(v-sum(max(0,min(y,v)-x) for x,y,_ in cuts),3)
    kept=[{**w,'a':remap(w['a']),'b':remap(w['b'])} for i,w in enumerate(words) if i not in drop]
    lines=[];group=[]
    def finish():
        if not group:return
        s=''.join(w['w'] for w in group).strip()
        start=max(0,group[0]['a'])
        if lines and start<=lines[-1]['a']+.12:
            lines[-1]['text']+=s;lines[-1]['b']=max(lines[-1]['b'],group[-1]['b'])
        else:
            lines.append(dict(text=s,a=start,b=group[-1]['b'],review=bool(min(w['p'] for w in group)<.69 or re.search(r'省|市|县|名叫|我叫|公司|品牌|[A-Z0-9]',s))))
        group.clear()
    # Select boundaries globally, favoring punctuation, pauses and complete phrases.
    scores=[(0,0)]
    for j in range(1,len(kept)+1):
        choices=[]
        for i in range(j-1,max(-1,j-36),-1):
            text=''.join(t['w'] for t in kept[i:j]).strip()
            width=sum(1 if ord(c)>127 else .56 for c in text)
            duration=kept[j-1]['b']-kept[i]['a']
            if i<j-1 and (width>18 or duration>4.8):break
            penalty=4+(width-11)**2*.055+max(0,.95-duration)*6
            if j<len(kept):
                gap=max(0,kept[j]['a']-kept[j-1]['b'],kept[j]['b']-kept[j]['a']-.31)
                penalty-=min(gap*15,5)
                if re.search(r'[。！？!?.，,；;]$',text):penalty-=6
                if re.search(r'[的和跟在于我也从就而你这]$',text):penalty+=4
                if re.match(r'[a-zA-Z]',kept[j]['w']) and re.search(r'[a-zA-Z]$',text):penalty+=9
                if re.match('我|但是|其实|甚至|比如|所以|也就是|虽然|那么|还是|这个',kept[j]['w']):penalty-=2
            choices.append((scores[i][0]+penalty,i))
        scores.append(min(choices))
    j=len(kept);groups=[]
    while j:
        i=scores[j][1];groups.append(kept[i:j]);j=i
    for group in reversed(groups):finish()
    for i,x in enumerate(lines):
        x['b']=round(min(max(x['b']+.09,x['a']+.55), lines[i+1]['a'] if i+1<len(lines) else to),3)
        x['section']='opening' if i==0 else 'closing' if i==len(lines)-1 else 'body'
    return dict(spans=spans,removed=sorted(cuts),lines=lines,source=data['probe'],seconds=round(to,3),language=data['language'])
def stamp(s,ass=False):
    n=round(s*(100 if ass else 1000));q,r=divmod(n,100 if ass else 1000)
    return ('%d:%02d:%02d.%02d' if ass else '%02d:%02d:%02d,%03d')%(q//3600,q//60%60,q%60,r)
def subtitles(plan):
    ass="""[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Voice,Microsoft YaHei,64,&H00FFFFFF,&H00FFFFFF,&H55100C07,&H88000000,-1,0,0,0,100,100,1,0,1,3,2,5,110,110,0,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    srt=''
    for i,x in enumerate(plan['lines']):
        a,b,s=x['a'],x['b'],x['text']
        srt+=f'{i+1}\n{stamp(a)} --> {stamp(b)}\n{s}\n\n'
        clean=re.sub(r'[{}\\\r\n]','',s)
        if sum(1 if ord(c)>127 else .54 for c in clean)>12:
            k=min(range(4,len(clean)-3),key=lambda j:abs(j-len(clean)/2)+(12 if clean[j-1:j+1].isascii() and clean[j-1:j+1].isalnum() else 0)-(4 if clean[j-1] in '，。；、, ' else 0))
            clean=clean[:k]+r'\N'+clean[k:]
        if len(clean.encode())>64:clean=r'{\fs48}'+clean
        if x['section']!='body':clean=r'{\c&H95E5FF&}'+clean
        ass+=f'Dialogue: 0,{stamp(a,True)},{stamp(b,True)},Voice,,0,0,0,,{{\\pos(510,1400)}}{clean}\n'
    Path('captions.srt').write_text(srt,'utf-8-sig')
    Path('captions.ass').write_text(ass,'utf8')
    Path('edited.txt').write_text('\n'.join(x['text'] for x in plan['lines']),'utf8')
def clean_video(plan):
    movie('-i',src,'-vn','-ac','2','-ar','48000','-c:a','pcm_s16le','voice.wav')
    parts=[];pins=''
    for i,p in enumerate(plan['spans']):
        a=p['source'];d=p['duration']
        parts+=[f'[0:v]trim=start={a}:duration={d},setpts=PTS-STARTPTS,fps=30[v{i}]',
                f'[1:a]atrim=start={a}:duration={d},asetpts=PTS-STARTPTS,afade=t=in:d=0.008,afade=t=out:st={max(0,d-.009)}:d=0.008[a{i}]']
        pins+=f'[v{i}][a{i}]'
    parts.append(pins+f"concat=n={len(plan['spans'])}:v=1:a=1[cut][voice]")
    parts+=['[cut]split[front][back]','[back]scale=180:320:force_original_aspect_ratio=increase,crop=180:320,gblur=sigma=14,eq=brightness=-0.21:saturation=.65,scale=1080:1920,setsar=1[backdrop]',
        '[front]scale=1080:1920:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[person]',
        '[backdrop][person]overlay=(W-w)/2:(H-h)/2:shortest=1,format=yuv420p[picture]',
        '[voice]highpass=f=65,afftdn=nr=5:nf=-40,loudnorm=I=-16:LRA=9:TP=-1.5,aresample=48000[sound]']
    movie('-i',src,'-i','voice.wav','-filter_complex',';'.join(parts),'-map','[picture]','-map','[sound]','-c:v','libx264','-threads','6','-crf','18','-preset','veryfast','-c:a','aac','-b:a','192k','-movflags','+faststart','clean.mp4')
def draft_title(text):
    # CapCut CJK lint applies per physical line. Preserve words and cue boundaries.
    if not re.search(r'[\u3400-\u9fff]',text):return text
    out=[]
    for line in text.split('\n'):
        while len(line)>16:
            slots=(len(line)+15)//16
            target=len(line)/slots
            def cost(i):
                inside=line[i-1:i+1].isascii() and line[i-1:i+1].isalnum()
                return abs(i-target)+8*inside+8*(line[i] in '，。！？、,.?!')-2*(line[i-1] in '，。；、, ')
            i=min(range(max(1,len(line)-16*(slots-1)),17),key=cost)
            out.append(line[:i]);line=line[i:]
        out.append(line)
    return '\n'.join(out)
def project_media(file):
    try:return os.path.relpath(file,dest).replace('\\','/')
    except ValueError:
        if file.drive.casefold()==dest.drive.casefold():raise
    # A path on another volume has no relative spelling. Stage in this new revision.
    copy=dest/('linked-video'+file.suffix)
    if shutil.disk_usage(dest).free<file.stat().st_size*2:raise OSError('PROJECT_SPACE')
    with file.open('rb') as inp,copy.open('xb') as out:
        shutil.copyfileobj(inp,out,1024*1024)
    with file.open('rb') as inp,copy.open('rb') as out:
        if hashlib.file_digest(inp,'sha256').digest()!=hashlib.file_digest(out,'sha256').digest():
            raise ValueError('PROJECT_COPY_MISMATCH')
    return copy.name
def project(plan):
    sys.path.insert(0,str(root/'tools/otio'))
    import opentimelineio as ot
    tl=ot.schema.Timeline(name=task.name)
    rt=lambda v:ot.opentime.RationalTime(round(v*1000),1000)
    tr=lambda a,d:ot.opentime.TimeRange(rt(a),rt(d))
    tracks=[]
    for typ,file in [('video',src),('audio',dest/'voice.wav')]:
        track=ot.schema.Track(name=typ,kind=typ.title());items=[]
        rel=project_media(file)
        for i,p in enumerate(plan['spans']):
            ref=ot.schema.ExternalReference(target_url=rel,available_range=tr(0,plan['source']['sec']))
            track.append(ot.schema.Clip(name=f'{typ}-{i+1}',media_reference=ref,source_range=tr(p['source'],p['duration'])))
            items.append(dict(path=rel,start=p['target'],duration=p['duration'],sourceStart=p['source'],volume=int(typ=='audio')))
        tl.tracks.append(track);tracks.append(dict(type=typ,items=items))
    titles=[]
    for x in plan['lines']:
        titles.append(dict(text=draft_title(x['text']),start=x['a'],duration=round(x['b']-x['a'],3),fontSize=16,y=-.48))
        tl.tracks.markers.append(ot.schema.Marker(name=x['text'],marked_range=tr(x['a'],x['b']-x['a'])))
    tracks.append(dict(type='text',items=titles))
    ot.adapters.write_to_file(tl,'story.otio')
    check=ot.adapters.read_from_file('story.otio')
    assert len(check.tracks)==2 and len(check.tracks.markers)==len(titles)
    put('edit.json',dict(name='LION '+dest.name+' '+task.name[-8:],width=1080,height=1920,fps=30,tracks=tracks))
    cli=[root/'runtime/node/node.exe',root/'tools/capcut-cli/dist/index.js']
    try:
        os.environ['PATH']=str(ffdir)+os.pathsep+os.environ['PATH']
        call(cli+['compile','edit.json','--out','draft','--template','bundled'])
        info=load('draft/draft_content.json')
        counts={x['type']:len(x['segments']) for x in info['tracks']}
        if counts.get('text')!=len(titles) or any(counts.get(k)!=len(plan['spans']) for k in ['video','audio']):raise ValueError('tracks')
        plan['draft']=counts
    except Exception:plan['draft']=None
def main():
    emit('inspect',2)
    req=load('request.json')
    if req.get('base'):
        prev=task/req['base']
        plan=load(prev/'plan.json')
        i=req['index'];text=req['text']
        if i<0 or i>=len(plan['lines']) or not text.strip() or len(text)>42:raise ValueError('line')
        plan['revision']=dict(index=i,before=plan['lines'][i]['text'],after=text,base=prev.name)
        plan['lines'][i]['text']=text
        for name in ['clean.mp4','voice.wav','original.txt']:shutil.copyfile(prev/name,name)
    else:
        data=load(cache) if cache.exists() else analyze()
        emit('cut',48)
        plan=arrange(data)
        Path('original.txt').write_text(''.join(w['w'] for w in data['words']),'utf8')
        clean_video(plan)
    emit('titles',68)
    subtitles(plan)
    movie('-i','clean.mp4','-vf','ass=captions.ass','-c:v','libx264','-preset','veryfast','-crf','17','-threads','6','-c:a','copy','-movflags','+faststart','vertical.mp4')
    emit('draft',87)
    project(plan)
    emit('verify',93)
    for name in ['clean.mp4','vertical.mp4']:
        f=meta(name)
        if (f['w'],f['h'])!=(1080,1920) or abs(f['sec']-plan['seconds'])>.18 or abs(f['audioSeconds']-f['videoSeconds'])>.12:raise ValueError('AV check')
        movie('-i',name,'-map','0:v:0','-map','0:a:0','-f','null','-')
        with open(name,'rb') as stream:f['sha256']=hashlib.file_digest(stream,'sha256').hexdigest()
        plan[name]=f
    safe();put('plan.json',plan);emit('verified',100,frames=round(plan['seconds']*30),captions=len(plan['lines']))
if __name__=='__main__':
    try:main()
    except Exception:
        with open('processing.log','a',encoding='utf8') as f:traceback.print_exc(file=f)
        raise SystemExit(1)

