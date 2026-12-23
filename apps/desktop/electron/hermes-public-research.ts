import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { createServer, type Server } from 'node:http';
import { connect, BlockList, isIP, type Socket } from 'node:net';
import { BrowserWindow } from './electron-api.ts';

const excluded = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) excluded.addSubnet(address, bits);

export async function resolveCatalogHost(origin:string){
 const u=publicUrl(origin);
 if(origin!==u.origin)throw Error('请输入 HTTPS 域名，不带路径。');
 const rows=await lookup(u.hostname,{all:true,family:4});
 if(!rows.length||rows.some(r=>excluded.check(r.address,'ipv4')))throw Error('模型目录地址不可用。');
 return rows[0]!.address;
}
function publicUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      isIP(url.hostname) || url.hostname.startsWith('[') ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) || /\.(local|internal|localhost|home|lan|test|invalid|onion)$/i.test(url.hostname)) {
    throw new Error('Only public HTTPS sites are allowed.');
  }
  return url;
}

export async function listenLocal(server: Server): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address !== 'string') resolve(address.port);
      else reject(new Error('Unable to open local research service.'));
    });
  });
}

// Each tunnel uses the validated DNS address, with TLS still verified by Chromium
// against the original hostname. No application cookies or local paths are shared.
async function browserProxy() {
  const server = createServer((_request, response) => { response.writeHead(403).end(); });
  const sockets = new Set<Socket>();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  });
  let tunnels = 0;
  server.on('connect', (request, downstream, head) => {
    void (async () => {
      const target = request.url ?? '';
      if (++tunnels > 120 || !/^[a-z0-9.-]+:443$/i.test(target)) throw new Error('Rejected tunnel.');
      const hostname = publicUrl('https://' + target.slice(0, -4)).hostname;
      const addresses = await lookup(hostname, { family: 4, all: true });
      if (!addresses[0] || addresses.some(entry => excluded.check(entry.address))) throw new Error('Private destination.');
      if (downstream.destroyed) return;
      const upstream = connect(443, addresses[0].address);
      sockets.add(upstream);
      upstream.setTimeout(18_000, () => upstream.destroy());
      upstream.on('error', () => downstream.destroy());
      upstream.on('close', () => { sockets.delete(upstream); downstream.destroy(); });
      downstream.on('close', () => upstream.destroy());
      upstream.once('connect', () => {
        downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        upstream.pipe(downstream).pipe(upstream);
      });
    })().catch(() => downstream.destroy());
  });
  const port = await listenLocal(server);
  return { port, close: () => { server.close(); for (const socket of sockets) socket.destroy(); } };
}

const inspect = (search: boolean) => {
  const clean = (text: string) => text.replace(/\s+/g, ' ').trim();
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>(search ? 'a.result__a, a.result-link, li.b_algo h2 a' : 'main a[href], article a[href], a[href]'))
    .slice(0, 100).flatMap(link => {
      let url = link.href;
      if (search) {
        const redirect = new URL(url);
        url = redirect.searchParams.get('uddg') ?? url;
        const target = redirect.hostname.endsWith('.bing.com') ? redirect.searchParams.get('u') : null;
        if (target?.startsWith('a1')) {
          try { url = atob(target.slice(2).replace(/-/g, '+').replace(/_/g, '/')); }
          catch { return []; }
        }
      }
      const title = clean(link.textContent ?? '');
      return title && url.startsWith('https:') ? [{ title: title.slice(0, 180), url }] : [];
    }).slice(0, search ? 7 : 15);
  const evidence: { type: string; value: string }[] = [];
  const add = (type: string, value: string | null) => {
    if (!value || value.length > 550 || evidence.length >= 14 || evidence.some(item => item.value === value)) return;
    evidence.push({ type, value });
  };
  for (const element of document.querySelectorAll('video, video source, iframe, embed, object, [data-video-id], [data-media-id], [data-wistia-id], wistia-player, [class*="wistia_async_"], meta[property^="og:video"]')) {
    if (element instanceof HTMLIFrameElement && !/video|play|embed|media|wistia|vimeo|youtube/i.test(element.src + ' ' + element.title)) continue;
    add(element.tagName.toLowerCase(), element.getAttribute('src') ?? element.getAttribute('data') ?? element.getAttribute('content') ??
      element.getAttribute('data-video-id') ?? element.getAttribute('media-id') ?? element.getAttribute('data-wistia-id') ??
      element.getAttribute('data-media-id') ?? element.className.toString().match(/wistia_async_[a-z0-9]+/i)?.[0] ?? null);
  }
  for (const script of document.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"], script[src*="wistia"], script[type="application/json"]')) {
    if (script.src) add('player_script', script.src);
    const data = (script.textContent ?? '').slice(0, 500_000);
    for (const match of data.matchAll(/https?:\/\/[^"\\\s<>]{1,430}(?:\.mp4|\.webm|\.m3u8|\/embed\/(?:iframe|medias)\/[a-z0-9]+)/gi)) add('published_metadata', match[0]);
  }
  for (const button of document.querySelectorAll('button[aria-label], button[title], [role=button][aria-label]')) {
    const label = clean(button.getAttribute('aria-label') ?? button.getAttribute('title') ?? '');
    if (/\b(play|watch)\b.*\bvideo\b|\bvideo\s+\d+\b/i.test(label)) add('player_control', label);
  }
  return {
    title: clean(document.title).slice(0, 200),
    text: search ? '' : clean((document.querySelector('main, article') as HTMLElement | null)?.innerText ?? document.body?.innerText ?? '').slice(0, 2900),
    links, publicMedia: evidence,
  };
};

export async function inspectPublicPage(rawUrl: string, search = false) {
  if (process.env.LION_EXPLICIT_OFFLINE === '1') throw new Error('This workspace was started offline.');
  const requested = publicUrl(rawUrl);
  const proxy = await browserProxy();
  let win: InstanceType<typeof BrowserWindow> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let httpStatus: number | null = null;
  try {
    win = new BrowserWindow({ show: false, webPreferences: {
      partition: 'lion-research-' + randomUUID(), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
    } });
    const contents = win.webContents;
    const session = contents.session;
    session.setPermissionRequestHandler((_page, _permission, respond) => respond(false));
    session.setPermissionCheckHandler(() => false);
    session.on('will-download', event => event.preventDefault());
    session.webRequest.onBeforeRequest((request, respond) => {
      try { publicUrl(request.url); respond({ cancel: false }); }
      catch { respond({ cancel: true }); }
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await session.setProxy({ mode: 'fixed_servers', proxyRules: '127.0.0.1:' + proxy.port, proxyBypassRules: '<-loopback>' });
    contents.on('did-navigate', (_event, _url, status) => { httpStatus = status; });
    session.webRequest.onCompleted(details => {
      if (details.resourceType === 'mainFrame') httpStatus = details.statusCode;
    });
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Public browser timed out. Try another source.')), 17_000);
    });
    const ready = new Promise<void>(resolve => contents.once('dom-ready', () => resolve()));
    const navigating = contents.loadURL(requested.href);
    await Promise.race([timedOut, ready, navigating]);
    await Promise.race([timedOut, new Promise<void>(resolve => setTimeout(resolve, 900))]);
    const page = await Promise.race([timedOut, contents.executeJavaScript('(' + inspect.toString() + ')(' + search + ')')]) as ReturnType<typeof inspect>;
    const finalUrl = publicUrl(contents.getURL()).href;
    const ok = typeof httpStatus === 'number' && Number(httpStatus) < 400 &&
      !/access denied|captcha|just a moment|security challenge|robot check/i.test(page.title);
    return { ok, requestedUrl: requested.href, finalUrl, httpStatus, ...page, mediaAnalyzed: false, externalContentUntrusted: true };
  } catch (error) {
    const cause = error as {code?:unknown; errno?:unknown};
    const code = typeof cause.code === 'string' && /^ERR_[A-Z_]+$/.test(cause.code) ? cause.code : 'PUBLIC_PAGE_UNAVAILABLE';
    return {ok:false,requestedUrl:requested.href,finalUrl:null,httpStatus,title:'',text:'',links:[],publicMedia:[],
      error:code,mediaAnalyzed:false,externalContentUntrusted:true};
  } finally {
    if (timer) clearTimeout(timer);
    win?.destroy();
    proxy.close();
  }
}

export async function searchPublicWeb(query: string, engine: string) {
  const sources = engine === 'bing'
    ? ['https://www.bing.com/search?q=', 'https://html.duckduckgo.com/html/?q=']
    : ['https://html.duckduckgo.com/html/?q=', 'https://www.bing.com/search?q='];
  const first = await inspectPublicPage(sources[0]! + encodeURIComponent(query), true);
  if (first.ok && first.links.length) return first;
  const second = await inspectPublicPage(sources[1]! + encodeURIComponent(query), true);
  return { ...second, attempts: [first, second].map(page => ({url:page.requestedUrl,httpStatus:page.httpStatus,
    resultCount:page.links.length,title:page.title.slice(0,150)})) };
}
