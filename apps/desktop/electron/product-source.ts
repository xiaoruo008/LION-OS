/**
 * 从官方商品页提取 Product Truth。
 *
 * 用隐藏的真实 Chromium 窗口加载商品页（不注入脚本、不绕过任何登录或验证码），
 * 页面自身渲染完成后在 DOM 上读取 JSON-LD、图库、变体、规格与评价。
 * 抓不到就如实返回 warnings，不做任何推断补齐。
 */
import { BrowserWindow } from './electron-api.ts';

export interface ProductVariant {
  readonly id: string;
  readonly title: string;
  readonly sku: string | null;
  readonly price: string | null;
  readonly currency: string | null;
  readonly available: boolean | null;
  readonly options: Readonly<Record<string, string>>;
}

export interface ProductImageRef {
  readonly url: string;
  readonly alt: string | null;
  readonly role: string;
}

export interface ProductSourceExtract {
  readonly url: string;
  readonly finalUrl: string | null;
  readonly fetchedAt: string;
  readonly httpStatus: number | null;
  readonly title: string | null;
  readonly vendor: string | null;
  readonly handle: string | null;
  readonly currency: string | null;
  readonly priceMin: string | null;
  readonly priceMax: string | null;
  readonly optionNames: readonly string[];
  readonly variants: readonly ProductVariant[];
  readonly images: readonly ProductImageRef[];
  readonly description: string | null;
  readonly specs: Readonly<Record<string, string>>;
  readonly rating: { value: number; count: number; source: string } | null;
  readonly jsonLd: unknown;
  readonly pageTextSample: string;
  readonly publicVideoCount?: number;
  readonly warnings: readonly string[];
}

/** 在页面上下文里跑的采集函数。必须自包含（会被序列化进渲染进程）。 */
const COLLECT = `(() => {
  const out = { ld: [], images: [], specs: {}, rating: null, desc: null, shop: null, optionNames: [], currency: null };
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();

  for (const el of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { out.ld.push(JSON.parse(el.textContent || '')); } catch (e) { /* 忽略坏 JSON-LD */ }
  }

  // Shopify 运行时对象：真实变体、SKU、价格
  try {
    const sa = window.ShopifyAnalytics && window.ShopifyAnalytics.meta;
    if (sa && sa.product) {
      out.shop = {
        id: sa.product.id, vendor: sa.product.vendor, type: sa.product.type,
        variants: (sa.product.variants || []).map((v) => ({
          id: String(v.id), sku: v.sku || null, price: v.price == null ? null : String(v.price / 100),
          name: v.name || null, public_title: v.public_title || null,
        })),
      };
    }
  } catch (e) { /* 主题可能禁用 */ }

  // 图库：只收官方 CDN 的商品图，按 media id 与文件路径去重
  const seen = new Set();
  const push = (src, alt, scoped) => {
    if (!src || !/\\/cdn\\/shop\\//.test(src)) return;
    const base = src.split('?')[0];
    if (seen.has(base)) return;
    seen.add(base);
    out.images.push({ url: src, alt: alt ? clean(alt) : null, scoped });
  };
  for (const img of document.querySelectorAll('img')) {
    const w = img.naturalWidth || img.width || 0;
    if (w < 300 && !/cdn\\/shop\\/files/.test(img.src || '')) continue;
    push(img.currentSrc || img.src, img.alt, !!img.closest('product-gallery, media-gallery, [data-product-gallery], .product__media-list'));
  }
  for (const a of document.querySelectorAll('a[href*="/cdn/shop/"]')) push(a.href, a.getAttribute('title'), !!a.closest('product-gallery, media-gallery, [data-product-gallery], .product__media-list'));

  // 规格：<tr><td>k</td><td>v</td></tr> / <dt><dd> / 标题+段落成对
  for (const tr of document.querySelectorAll('tr')) {
    const c = tr.querySelectorAll('td, th');
    if (c.length === 2) {
      const k = clean(c[0].textContent), v = clean(c[1].textContent);
      if (k && v && k.length < 48 && v.length < 80) out.specs[k] = v;
    }
  }
  for (const dl of document.querySelectorAll('dl')) {
    const dts = dl.querySelectorAll('dt'), dds = dl.querySelectorAll('dd');
    for (let i = 0; i < Math.min(dts.length, dds.length); i++) {
      const k = clean(dts[i].textContent), v = clean(dds[i].textContent);
      if (k && v && k.length < 48 && v.length < 80) out.specs[k] = v;
    }
  }
  for (const h of document.querySelectorAll('h3, h4, h5, strong, .h4')) {
    const k = clean(h.textContent);
    if (!k || k.length > 40) continue;
    const sib = h.nextElementSibling;
    if (sib && /^(P|DIV|SPAN)$/.test(sib.tagName)) {
      const v = clean(sib.textContent);
      if (v && v.length < 80 && v !== k) out.specs[k] = v;
    }
  }

  // 选项名（Shopify 变体选择器）：真实 name="options[Tires]" 里的名字
  out.optionNames = [];
  for (const el of document.querySelectorAll('[name^="options["]')) {
    const nm = /options\[(.*)\]/.exec(el.getAttribute('name') || '');
    if (nm && nm[1] && !out.optionNames.includes(nm[1])) out.optionNames.push(nm[1]);
  }
  try { out.currency = (window.Shopify && window.Shopify.currency && window.Shopify.currency.active) || null; } catch (e) { out.currency = null; }

  // 主描述
  const d = document.querySelector('[class*="product__description"], .product-single__description, [data-product-description]');
  if (d) out.desc = clean(d.innerText).slice(0, 4000);
  if (!out.desc) {
    const md = document.querySelector('meta[name="description"], meta[property="og:description"]');
    if (md) out.desc = clean(md.getAttribute('content') || '') || null;
  }

  // 评价：只认页面上真实渲染出来的分值
  const cands = [
    ['[data-average-rating]', '[data-review-count], [data-number-of-reviews]', 'widget-dataset'],
    ['.jdgm-rev-widg__summary-average', '.jdgm-rev-widg__summary-total', 'judge.me'],
    ['.spr-badge [class*="average"], .spr-badge [class*="count"]', null, 'shopify-product-reviews'],
  ];
  for (const [sel, cntSel, source] of cands) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const raw = el.getAttribute('data-average-rating') || el.textContent || '';
    const val = parseFloat(String(raw).replace(/[^0-9.]/g, ''));
    if (!isFinite(val) || val <= 0) continue;
    let count = 0;
    if (cntSel) {
      const c = document.querySelector(cntSel);
      const craw = c ? (c.getAttribute('data-review-count') || c.getAttribute('data-number-of-reviews') || c.textContent || '') : '';
      count = parseInt(String(craw).replace(/[^0-9]/g, ''), 10) || 0;
    }
    if (!count) {
      const m = (document.body.innerText || '').match(/([0-9,]+)\\s*(reviews|ratings|评价)/i);
      if (m) count = parseInt(m[1].replace(/,/g, ''), 10) || 0;
    }
    out.rating = { value: val, count, source };
    break;
  }

  out.title = (document.querySelector('h1') && clean(document.querySelector('h1').textContent)) || null;
  out.pageTextSample = (document.body.innerText || '').slice(0, 6000);
  const candidates = new Set();
  const addVideo = value => {
    if (typeof value !== 'string') return;
    try { const media = new URL(value,location.href); if (media.protocol==='https:' && /\\.(mp4|webm|m3u8)$/i.test(media.pathname)) candidates.add(media.href); } catch {}
  };
  for (const video of document.querySelectorAll('video, video source')) addVideo(video.currentSrc || video.src);
  const visit = entry => {
    if (Array.isArray(entry)) entry.forEach(visit);
    else if (entry && typeof entry === 'object') {
      if (String(entry['@type']).includes('VideoObject')) addVideo(entry.contentUrl);
      for (const group of Object.values(entry)) if (group && typeof group === 'object') visit(group);
    }
  };
  out.ld.forEach(visit);
  out.publicVideoCount = candidates.size;
  return out;
})()`;

/**
 * 从页面纯文本里抽规格表。
 *
 * 该主题把规格渲染成无表格元素的两列文本块，DOM 选择器抓不到，
 * 因此退一步按文本行成对解析：锚定规格小节标题，遇到下一个区块标题就停。
 * 只接受短键 + 短值，长句子一律不收 —— 宁可少收，也不把营销文案当规格。
 */
const SPEC_TERMINATORS = new Set(['Size Guide', 'More Information', 'IN THE BOX', 'SHIPPING', 'SUPPORT', 'Reviews', 'FAQs']);
/** 只用最具体的标题，避免命中导航里的 "Specs"。 */
const SPEC_ANCHORS = [/^technical specifications$/i, /^specifications$/i];

function parseSpecsFromText(text: string): Record<string, string> {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let start = -1;
  for (const re of SPEC_ANCHORS) {
    const idx = lines.findIndex((l) => re.test(l));
    if (idx >= 0) {
      start = idx;
      break;
    }
  }
  if (start < 0) return {};
  const out: Record<string, string> = {};
  let i = start + 1;
  while (i < lines.length - 1) {
    const key = lines[i];
    const val = lines[i + 1];
    if (key === undefined || val === undefined) break;
    if (SPEC_TERMINATORS.has(key)) break;
    // 规格键一定是短标签：不含价格符号、不是纯数字、不是整句、不超过 4 个词。
    const words = key.split(/\s+/).length;
    const isDimKey = /[*x×]/.test(key);
    if (key.length > 40 || (words > 4 && !isDimKey) || /[$€£]/.test(key) || /^[\d\s.,]+$/.test(key)) {
      i += 1;
      continue;
    }
    if (val.length > 90 || /[$€£]/.test(val)) {
      i += 1;
      continue;
    }
    if (/[.;]$/.test(key)) {
      i += 1;
      continue;
    }
    out[key] = val;
    i += 2;
  }
  return out;
}

function pickLdProduct(ld: unknown[]): Record<string, unknown> | null {
  const flat: Record<string, unknown>[] = [];
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (n && typeof n === 'object') {
      const o = n as Record<string, unknown>;
      flat.push(o);
      if (o['@graph']) walk(o['@graph']);
    }
  };
  walk(ld);
  const products = flat.filter((o) => [o['@type']].flat().some((type) =>
    typeof type === 'string' && /^(?:https?:\/\/schema\.org\/)?Product$/i.test(type)));
  return products.length === 1 ? products[0]! : null;
}


function offerStock(value: unknown): boolean | null {
  if (typeof value !== 'string') return null;
  const token = value.trim().replace(/^https?:\/\/schema\.org\//i, '');
  return token === 'InStock' ? true : token === 'OutOfStock' ? false : null;
}

// 结构化图片仅按网页同源或可见的 Shopify CDN 匹配。没有声明时只允许图库区域内的图片。
function selectedImages(
  product: Record<string, unknown> | null,
  page: string,
  gallery: { url: string; alt: string | null; scoped: boolean }[],
): { url: string; alt: string | null }[] {
  const origin = new URL(page).origin;
  const unique = new Map<string, { url: string; alt: string | null }>();
  function add(src: unknown) {
    if (typeof src !== 'string' || !src.trim() || src.length > 4096) return;
    try {
      const parsed = new URL(src, page);
      if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) return;
      const match = gallery.find(g => g.url === parsed.href);
      if (parsed.origin !== origin && !(match && parsed.origin === 'https://cdn.shopify.com')) return;
      parsed.hash = '';
      unique.set(parsed.href, { url: parsed.href, alt: match?.alt ?? null });
    } catch { /* 不跟随无效或不可识别的 URL。 */ }
  }
  for (const entry of [product?.image].flat().slice(0, 80)) {
    const obj = entry && typeof entry === 'object' ? entry as Record<string, unknown> : null;
    add(obj ? obj.contentUrl ?? obj.url : entry);
  }
  if (!product?.image) for (const g of gallery) if (g.scoped) add(g.url);
  return [...unique.values()];
}

export async function extractProductFromUrl(url: string, timeoutMs = 45000, referenceOnly = false): Promise<ProductSourceExtract> {
  const warnings: string[] = [];
  const fetchedAt = new Date().toISOString();
  let httpStatus: number | null = null;

  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: false,
    webPreferences: { offscreen: false, sandbox: true, contextIsolation: true, javascript: true, images: true,
      ...(referenceOnly ? { partition: 'lion-public-reference' } : {}) },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  let deadline: ReturnType<typeof setTimeout> | undefined;

  let failed: string | null = null;
  win.webContents.on('did-navigate', (_e, _u, code) => {
    if (typeof code === 'number' && code > 0) httpStatus = code;
  });
  win.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
    // 只关心主文档；子框架（支付跳转等）被 CSP/网络拦掉不影响商品页内容。
    if (isMainFrame !== false) failed = `${code} ${desc}`;
  });

  try {
    await Promise.race([win.loadURL(url), new Promise<never>((_resolve,reject) => {
      deadline = setTimeout(() => reject(new Error('公开页面未在等待时间内加载')),timeoutMs);
    })]);
    if (failed) warnings.push(`页面加载未完成：${failed}`);
    if (httpStatus && httpStatus >= 400) throw new Error(`官方页返回 HTTP ${httpStatus}，页面内容不可信。`);
    // 等主题脚本把变体/图库渲染出来；不做无限轮询。
    await new Promise((r) => setTimeout(r, 3500));
    const finalUrl = win.webContents.getURL();

    const raw = (await win.webContents.executeJavaScript(COLLECT, true)) as {
      ld: unknown[];
      images: { url: string; alt: string | null; scoped: boolean }[];
      specs: Record<string, string>;
      rating: { value: number; count: number; source: string } | null;
      desc: string | null;
      shop: {
        id?: string;
        vendor?: string;
        variants?: { id: string; sku: string | null; price: string | null; name: string | null; public_title: string | null }[];
      } | null;
      title?: string;
      pageTextSample?: string;
      optionNames?: string[];
      currency?: string | null;
      publicVideoCount?: number;
    };

    const ldProduct = pickLdProduct(raw.ld ?? []);
    const offers = (ldProduct?.offers ?? null) as Record<string, unknown> | Record<string, unknown>[] | null;
    const offerArr = Array.isArray(offers) ? offers : offers ? [offers] : [];
    const prices = offerArr
      .map((o) => Number(o.price ?? o.lowPrice))
      .filter((n) => Number.isFinite(n) && n > 0);
    const currency = (offerArr.find((o) => typeof o.priceCurrency === 'string')?.priceCurrency as string) ?? null;

    // 变体：优先 Shopify 运行时，其次 JSON-LD offers
    let variants: ProductVariant[] = [];
    if (raw.shop?.variants?.length) {
      variants = raw.shop.variants.map((v) => ({
        id: v.id,
        title: v.public_title ?? v.name ?? '(默认)',
        sku: v.sku ?? null,
        price: v.price,
        currency,
        available: (() => {
          if (!v.sku) return null;
          const matches = offerArr.filter(o => o.sku === v.sku);
          return matches.length === 1 ? offerStock(matches[0]?.availability) : null;
        })(),
        options: {},
      }));
    } else if (offerArr.length) {
      variants = offerArr.map((o, i) => ({
        id: String(o.sku ?? `offer-${i}`),
        title: String(o.name ?? '(默认)'),
        sku: (o.sku as string) ?? null,
        price: o.price == null ? null : String(o.price),
        currency,
        available: offerStock(o.availability),
        options: {},
      }));
    }

    // 该主题的规格块不是 table，DOM 里的「标题+段落」会把营销文案混进来。
    // 只要文本规格表解析成功（>=5 条），就完全以它为准，不掺 DOM 噪声。
    const textSpecs = parseSpecsFromText(raw.pageTextSample ?? '');
    const specs: Record<string, string> =
      Object.keys(textSpecs).length >= 8 ? { ...textSpecs } : { ...(raw.specs ?? {}), ...textSpecs };

    if (!ldProduct) warnings.push('未找到 Product 类型 JSON-LD，字段可能不完整。');
    // 变体的价格是真实数字，JSON-LD 缺失时用它兜底。
    const varPrices = variants.map((v) => Number(v.price)).filter((n) => Number.isFinite(n) && n > 0);
    const priceMin = prices.length ? String(Math.min(...prices)) : varPrices.length ? String(Math.min(...varPrices)) : null;
    const priceMax = prices.length ? String(Math.max(...prices)) : varPrices.length ? String(Math.max(...varPrices)) : null;
    const cur = currency ?? raw.currency ?? null;

    // 用真实选项名把 "SunF Knobby / Black / Bike Only" 拆成结构化选项。
    const names = (raw.optionNames ?? []).filter(Boolean);
    if (names.length) {
      variants = variants.map((v) => {
        const parts = v.title.split(' / ');
        if (parts.length !== names.length) return v;
        const options: Record<string, string> = {};
        names.forEach((n, i) => { const part = parts[i]; if (part !== undefined) options[n] = part; });
        return { ...v, options };
      });
    }

    if (!variants.length) warnings.push('未取到变体数据（UNAVAILABLE）。');
    if (!Object.keys(specs).length) warnings.push('未解析到规格表（UNAVAILABLE）。');
    if (!raw.rating) warnings.push('页面无可读评价分值（UNAVAILABLE）。');
    if (!raw.desc) warnings.push('未取到独立商品描述块，description 为空。');

    const name = (ldProduct?.name as string) ?? raw.title ?? null;
    const selected = selectedImages(ldProduct, finalUrl, raw.images ?? []);
    if (!selected.length) warnings.push('未能核实商品图归属，请人工确认。');
    const brand = ldProduct?.brand as Record<string, unknown> | string | undefined;
    const vendor =
      (typeof brand === 'object' && brand ? String(brand.name ?? '') : typeof brand === 'string' ? brand : null) ??
      raw.shop?.vendor ??
      null;

    return {
      url,
      finalUrl,
      fetchedAt,
      httpStatus,
      title: name,
      vendor: vendor || null,
      handle: /\/products\/([^/?#]+)/.exec(finalUrl ?? url)?.[1] ?? null,
      currency: cur,
      priceMin,
      priceMax,
      optionNames: names,
      variants,
      images: selected.slice(0, 40).map((i) => ({
        url: i.url,
        alt: i.alt,
        role: /engine|motor/i.test(i.url + (i.alt ?? ''))
          ? 'ENGINE_DETAIL'
          : /brake/i.test(i.url + (i.alt ?? ''))
            ? 'BRAKE_DETAIL'
            : /tire|wheel/i.test(i.url + (i.alt ?? ''))
              ? 'TIRE_DETAIL'
              : 'GALLERY',
      })),
      description: raw.desc ?? (ldProduct?.description as string) ?? null,
      specs,
      rating: raw.rating,
      jsonLd: ldProduct ?? null,
      pageTextSample: raw.pageTextSample ?? '',
      publicVideoCount: raw.publicVideoCount ?? 0,
      warnings,
    };
  } catch (err) {
    warnings.push(`页面加载失败：${String(err).slice(0, 200)}`);
    return {
      url,
      finalUrl: null,
      fetchedAt,
      httpStatus,
      title: null,
      vendor: null,
      handle: null,
      currency: null,
      priceMin: null,
      priceMax: null,
      optionNames: [],
      variants: [],
      images: [],
      description: null,
      specs: {},
      rating: null,
      jsonLd: null,
      pageTextSample: '',
      warnings,
    };
  } finally {
    clearTimeout(deadline);
    win.destroy();
  }
}
