"""Build the static Pages branch in an empty sibling directory. Requires Markdown 3.11.4."""
from pathlib import Path as P
import html, re, shutil, markdown, os
os.chdir(P(__file__).resolve().parents[1])
site=P('../public-site')
site.mkdir(exist_ok=True)
root='https://github.com/xiaoruo008/LION-OS'
for name in ['theme.css','site.js']:
 shutil.copyfile(P('docs')/name,site/name)
shutil.copytree('media',site/'media',dirs_exist_ok=True)
(site/'.nojekyll').touch()
groups={'Start here':'QUICKSTART INSTALLATION WORKFLOWS TROUBLESHOOTING','Inside LION':'ARCHITECTURE AGENTS MEMORY VISION MODEL_PROVIDERS COMPUTER_USE PLUGIN_DEVELOPMENT','Community':'ROADMAP CONTRIBUTING COMMUNITY SPONSORS SECURITY CHANGELOG','Release':'AUDIT THIRD_PARTY RELEASE RESEARCH'}
names=' '.join(groups.values()).split()
def title(n):return n.replace('_',' ').title()
def page(name,label,body,zh=False):
 lang='zh-CN' if zh else 'en'
 switch='index.html' if zh else 'zh.html'
 docs='快速入门' if zh else 'Docs'
 (site/(name+'.html')).write_text(f"""<!doctype html><html lang="{lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{label} · LION OS</title><meta name="description" content="Local catalog workflows for cross-border commerce. Inspect the Windows source preview, bilingual drafts and architecture."><meta property="og:image" content="https://xiaoruo008.github.io/LION-OS/media/social.png"><link rel="icon" href="media/logo.png"><link rel="stylesheet" href="theme.css"><script src="site.js" defer></script></head>
<body><header><a class="brand" href="{'zh' if zh else 'index'}.html"><img alt="" src="media/logo.png">LION OS</a><nav><a href="QUICKSTART.html">{docs}</a><a href="{switch}">{'English' if zh else '中文'}</a><a href="{root}">GitHub ↗</a></nav></header><main class="wrap">{body}</main><footer><span>LION OS · Windows preview</span><a href="SECURITY.html">Security</a><a href="{root}/blob/main/LICENSE">Apache-2.0</a><a href="{root}/discussions">Community ↗</a></footer></body></html>""",encoding='utf8')
for zh in (False,True):
 def t(a,b):return b if zh else a
 cards=[('WORKFLOWS','prompt','Describe the job','输入任务','Ask in Chinese to organize a folder and check duplicates.','用一句中文指令整理图片，检查重复项。'),('MEMORY','edited','Review both titles','核对双语标题','Edit the Chinese and English fields and save your correction.','亲自编辑并保存中英文标题。'),('QUICKSTART','reopen','Pick up tomorrow','重启后继续','Reopen the saved draft and resolve remaining review flags.','重新打开草稿，处理待核对项。')]
 tiles=''.join(f'<a class="tile" href="{n}.html"><img alt="{t(a,b)}" src="media/{img}.png"><h3>{t(a,b)} ↗</h3><p>{t(c,d)}</p></a>' for n,img,a,b,c,d in cards)
 page('zh' if zh else 'index',t('Commerce workspace','跨境电商工作台'),f"""
<section class="hero"><div><span class="tag">01 / {t('Windows source preview','Windows 源码预览')}</span><h1>{t('One operator.','一个人。')}<br><em>{t('An entire AI<br>commerce team.','一支 AI 电商团队。')}</em></h1><p>{t('Open-source AI workforce for cross-border commerce. Turn a folder of product images into a bilingual draft you can review and reopen.','面向跨境电商的开源 AI 员工系统。从一个商品图片目录开始，检查重复文件，编辑双语标题，随时重新打开草稿。')}</p><div class="actions"><a class="btn primary" href="#demo">▶ {t('Watch 30 seconds','观看 30 秒演示')}</a><a class="btn" href="INSTALLATION.html">{t('Build locally','本地构建')} →</a></div></div><img alt="LION OS" src="media/logo.png"></section>
<section class="stage" id="demo"><span class="tag">02 / {t('Recorded desktop','真实窗口录制')}</span><h2>{t('Four files. One duplicate. One draft.','4 张图片，1 张重复，1 份草稿。')}</h2><p>{t('Original logo files, automated folder selection and title entry. Edited Chinese UI footage with English captions and no audio. No model calls or live publishing.','使用原创标志图，测试程序自动选择目录并输入标题。真实中文界面剪辑，英文字幕，无声。本次没有模型调用或对外发布。')}</p><video controls playsinline preload="none" poster="media/prompt.png" src="media/demo-30.mp4"></video><p><a href="media/demo-60.mp4">{t('Watch the complete 60-second walkthrough','观看 60 秒完整流程')} ↗</a></p></section>
<div class="grid">{tiles}</div><section><span class="tag">03 / {t('System design','系统架构')}</span><h2>{t('Keep the operator in control.','每一步都能复核。')}</h2><p>{t('The local catalog path runs on CPU. Optional agents, visual models and export tools need separate validation.','本地整理流程使用 CPU。智能体、视觉模型和视频导出需要单独验证。')}</p><img style="width:100%" alt="Architecture" src="media/architecture.png"><div class="actions"><a class="btn" href="ARCHITECTURE.html">{t('Architecture','架构文档')}</a><a class="btn" href="CONTRIBUTING.html">{t('Contribute','社区贡献')}</a><a class="btn" href="SPONSORS.html">{t('Support LION','赞助与合作')}</a></div></section>""",zh)
def link(m):
 url=m[1]
 if url.startswith(('http','#','media/')):return m[0]
 if url.endswith('.md') and url[:-3] in names:return 'href="'+url[:-3]+'.html"'
 return 'href="'+root+'/blob/main/'+url+'"'
for i,n in enumerate(names):
 side='<aside><details open><summary>Browse guides</summary><input type="search" placeholder="Filter guides…" aria-label="Filter guides">'
 for group,items in groups.items():
  side+='<small>'+group+'</small>'
  for k in items.split():
   active=' aria-current="page"' if k==n else ''
   side+=f'<a{active} href="{k}.html" data-search="{title(k).lower()}">{title(k)}</a>'
 article=markdown.markdown(P(n+'.md').read_text(encoding='utf8'),extensions=['tables','fenced_code'])
 article=re.sub('href="([^"]+)"',link,article)
 nxt=names[(i+1)%len(names)]
 page(n,title(n),f'<div class="layout">{side}</details></aside><article><span class="tag">LION OS / {i+1:02} &nbsp; · &nbsp; <a href="{root}/blob/main/{n}.md">Source ↗</a></span>{article}<a class="next" href="{nxt}.html">Next · {title(nxt)} →</a></article></div>')
for f in site.glob('*.html'):
 for u in re.findall('(?:src|href)="([^"]+)"',f.read_text(encoding='utf8')):
  if not u.startswith(('https:','#')):assert (site/u).is_file(),(f,u)
print('Validated',len(list(site.glob('*.html'))),'pages')
