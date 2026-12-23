/**
 * 竞品情报源注册与真实检索。
 *
 * 硬规则（LOOP08 §11）：
 * - 不绕过登录、验证码、访问控制、API 权限、审批或速率限制。
 * - 不使用未授权 Cookie，不盗用账号。
 * - 缺失字段一律 UNAVAILABLE，禁止补造。
 * - 每条结果必须写清 collection_method 与 confidence。
 * - Paid Ads 与 Organic 分开管理与评分。
 */

import { audit } from './paths.ts';

export type SourceKind =
  | 'YOUTUBE'
  | 'TIKTOK'
  | 'INSTAGRAM'
  | 'META_AD_LIBRARY'
  | 'USER_IMPORT';

export type AuthState =
  | 'AUTH_REQUIRED'
  | 'AUTHORIZED'
  | 'NOT_SUPPORTED'
  | 'DEGRADED';

export interface SourceStatus {
  sourceId: SourceKind;
  label: string;
  auth: AuthState;
  search: boolean;
  importByUrl: boolean;
  collectionMethod: string;
  fieldsAvailable: string[];
  fieldsUnavailable: string[];
  limitation: string;
  detail: string;
}

export interface Metric {
  value: number | null;
  raw: string | null;
}

export interface CompetitorResult {
  platform: SourceKind;
  videoId: string;
  sourceUrl: string;
  title: string;
  creator: string;
  creatorId: string | null;
  publishedAt: string | null;
  publishedRelative: string | null;
  collectedAt: string;
  durationSec: number | null;
  views: Metric;
  likes: Metric;
  comments: Metric;
  shares: Metric;
  engagementRate: number | null;
  adStatus: 'ORGANIC' | 'PAID' | 'UNKNOWN';
  metricsAvailable: string[];
  collectionMethod: string;
  confidence: number;
  rankScore: number;
  rankFormula: string;
  thumbnailUrl: string | null;
  rawSourceData: Record<string, unknown>;
}

export interface SearchRequest {
  query: string;
  region?: string | undefined;
  language?: string | undefined;
  limit?: number | undefined;
  adStatus?: 'ORGANIC' | 'PAID' | 'ALL' | undefined;
  publishedWithinDays?: number | null | undefined;
}

export interface SearchResult {
  ok: boolean;
  sourceId: SourceKind;
  detail: string;
  collectedAt: string;
  results: CompetitorResult[];
  formulaVersion: string;
}

/* -------------------------------------------------------------------------- */
/* 注册表                                                                      */
/* -------------------------------------------------------------------------- */

const YT_KEY_ENV = 'LIONOS_YOUTUBE_API_KEY';

function youtubeKey(): string | null {
  const v = process.env[YT_KEY_ENV];
  return v && v.trim().length > 10 ? v.trim() : null;
}

export function sourceStatuses(): SourceStatus[] {
  const hasKey = youtubeKey() !== null;
  return [
    {
      sourceId: 'YOUTUBE',
      label: 'YouTube',
      auth: hasKey ? 'AUTHORIZED' : 'DEGRADED',
      search: true,
      importByUrl: true,
      collectionMethod: hasKey
        ? 'OFFICIAL_DATA_API_V3'
        : 'PUBLIC_SEARCH_INDEX',
      fieldsAvailable: hasKey
        ? [
            'title',
            'channel',
            'publishedAt',
            'duration',
            'views',
            'likes',
            'comments',
            'thumbnail',
          ]
        : ['title', 'channel', 'channelId', 'duration', 'views', 'thumbnail', 'publishedRelative'],
      fieldsUnavailable: hasKey
        ? ['shares']
        : ['publishedAt', 'likes', 'comments', 'shares', 'engagementRate'],
      limitation: hasKey
        ? '官方 Data API v3：配额受限（每日 10,000 单位），不返回分享数。'
        : `未配置 ${YT_KEY_ENV}。当前走 YouTube 公开搜索索引（无凭证、无 Cookie、无登录），只能读到公开展示字段；点赞/评论/精确发布时间拿不到，一律标 UNAVAILABLE，不估算。`,
      detail: hasKey
        ? '使用官方 YouTube Data API v3，指标来自 API 返回。'
        : '公开索引仅用于参考，指标缺失为真实缺失。要拿到点赞/评论请配置官方 API Key。',
    },
    {
      sourceId: 'TIKTOK',
      label: 'TikTok',
      auth: 'NOT_SUPPORTED',
      search: false,
      importByUrl: true,
      collectionMethod: 'UNAVAILABLE',
      fieldsAvailable: ['title(仅手工录入)', 'sourceUrl'],
      fieldsUnavailable: [
        'views',
        'likes',
        'comments',
        'shares',
        'publishedAt',
        'duration',
      ],
      limitation:
        'TikTok 没有"全球全站视频关键词搜索"的公开 API。Creative Center / Top Ads、Display API、Commercial Content API、Research API 各自权限范围不同，均需申请与审批。本轮无任何 TikTok 授权。',
      detail:
        '未申请 TikTok 任何 API 权限。禁止把某一类 API 描述成全站搜索，也禁止绕过访问控制抓取。',
    },
    {
      sourceId: 'INSTAGRAM',
      label: 'Instagram',
      auth: 'NOT_SUPPORTED',
      search: false,
      importByUrl: true,
      collectionMethod: 'UNAVAILABLE',
      fieldsAvailable: ['sourceUrl'],
      fieldsUnavailable: ['views', 'likes', 'comments', 'publishedAt', 'duration'],
      limitation:
        'Instagram Business Discovery 只能查询与自身商业账号有关联的公开账号，不是全站 Reels 关键词搜索。本轮无 Meta 应用与权限。',
      detail:
        '不把 Business Discovery 包装成全站 Reels 搜索。仅支持用户手工导入公开链接。',
    },
    {
      sourceId: 'META_AD_LIBRARY',
      label: 'Meta Ad Library',
      auth: 'AUTH_REQUIRED',
      search: false,
      importByUrl: true,
      collectionMethod: 'UNAVAILABLE',
      fieldsAvailable: ['sourceUrl', 'adStatus'],
      fieldsUnavailable: ['views', 'likes', 'comments', 'duration'],
      limitation:
        '需要 Meta 开发者应用与广告资料库访问令牌。无令牌时无法程序化检索。',
      detail: '仅支持用户手工导入广告资料库链接，adStatus 记为 PAID。',
    },
    {
      sourceId: 'USER_IMPORT',
      label: '用户导入',
      auth: 'AUTHORIZED',
      search: false,
      importByUrl: true,
      collectionMethod: 'USER_PROVIDED_URL',
      fieldsAvailable: ['sourceUrl', 'title(oEmbed 可得时)'],
      fieldsUnavailable: ['views', 'likes', 'comments'],
      limitation: '用户自备公开链接或本地文件，指标不补齐。',
      detail: '所有平台都支持用户导入公开链接。',
    },
  ];
}

/* -------------------------------------------------------------------------- */
/* 解析工具                                                                    */
/* -------------------------------------------------------------------------- */

export function parseDuration(text: string | undefined | null): number | null {
  if (!text) return null;
  const parts = text.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  if (parts.length === 2) return parts[0]! * 60 + parts[1]!;
  return null;
}

export function parseCount(text: string | undefined | null): Metric {
  if (!text) return { value: null, raw: null };
  const raw = text.trim();
  const m = raw.replace(/,/g, '').match(/([\d.]+)\s*([KMB])?/i);
  if (!m) return { value: null, raw };
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return { value: null, raw };
  const unit = (m[2] ?? '').toUpperCase();
  const mult = unit === 'K' ? 1e3 : unit === 'M' ? 1e6 : unit === 'B' ? 1e9 : 1;
  return { value: Math.round(n * mult), raw };
}

const RANK_FORMULA = 'organic_rank_v1 = log10(views+1) * 0.7 + duration_fit * 0.3';
const FORMULA_VERSION = 'organic_rank_v1';

function durationFit(sec: number | null): number {
  if (sec === null) return 0;
  // 电商短视频甜区 15–60 秒
  if (sec >= 15 && sec <= 60) return 1;
  if (sec < 15) return 0.6;
  if (sec <= 120) return 0.5;
  return 0.2;
}

function rankOrganic(r: CompetitorResult): number {
  const views = r.views.value ?? 0;
  const score = Math.log10(views + 1) * 0.7 + durationFit(r.durationSec) * 0.3;
  return Math.round(score * 1000) / 1000;
}

/* -------------------------------------------------------------------------- */
/* YouTube 官方 Data API v3                                                    */
/* -------------------------------------------------------------------------- */

async function ytApiSearch(req: SearchRequest, key: string): Promise<SearchResult> {
  const collectedAt = new Date().toISOString();
  const limit = Math.min(Math.max(req.limit ?? 20, 1), 50);
  const params = new URLSearchParams({
    part: 'snippet',
    q: req.query,
    type: 'video',
    maxResults: String(limit),
    key,
  });
  if (req.region) params.set('regionCode', req.region);
  if (req.language) params.set('relevanceLanguage', req.language);
  if (req.publishedWithinDays && req.publishedWithinDays > 0) {
    const d = new Date(Date.now() - req.publishedWithinDays * 86_400_000);
    params.set('publishedAfter', d.toISOString());
  }

  const searchRes = await fetch(
    `https://www.googleapis.com/youtube/v3/search?${params.toString()}`,
  );
  if (!searchRes.ok) {
    return {
      ok: false,
      sourceId: 'YOUTUBE',
      detail: `YouTube Data API 返回 HTTP ${searchRes.status}`,
      collectedAt,
      results: [],
      formulaVersion: FORMULA_VERSION,
    };
  }
  const searchJson = (await searchRes.json()) as {
    items?: Array<{
      id?: { videoId?: string };
      snippet?: {
        title?: string;
        channelTitle?: string;
        channelId?: string;
        publishedAt?: string;
        thumbnails?: { high?: { url?: string } };
      };
    }>;
  };

  const ids = (searchJson.items ?? [])
    .map((i) => i.id?.videoId)
    .filter((v): v is string => typeof v === 'string');

  let stats = new Map<string, { views?: string | undefined; likes?: string | undefined; comments?: string | undefined; duration?: string | undefined }>();
  if (ids.length > 0) {
    const vp = new URLSearchParams({
      part: 'statistics,contentDetails',
      id: ids.join(','),
      key,
    });
    const vr = await fetch(`https://www.googleapis.com/youtube/v3/videos?${vp.toString()}`);
    if (vr.ok) {
      const vj = (await vr.json()) as {
        items?: Array<{
          id?: string;
          statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
          contentDetails?: { duration?: string };
        }>;
      };
      stats = new Map(
        (vj.items ?? []).map((i) => [
          i.id ?? '',
          {
            views: i.statistics?.viewCount,
            likes: i.statistics?.likeCount,
            comments: i.statistics?.commentCount,
            duration: i.contentDetails?.duration,
          },
        ]),
      );
    }
  }

  const isoToSec = (iso?: string): number | null => {
    if (!iso) return null;
    const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (!m) return null;
    return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  };

  const results: CompetitorResult[] = (searchJson.items ?? []).map((item) => {
    const vid = item.id?.videoId ?? '';
    const s = stats.get(vid);
    const views = s?.views ? { value: Number(s.views), raw: s.views } : { value: null, raw: null };
    const likes = s?.likes ? { value: Number(s.likes), raw: s.likes } : { value: null, raw: null };
    const comments = s?.comments
      ? { value: Number(s.comments), raw: s.comments }
      : { value: null, raw: null };
    const r: CompetitorResult = {
      platform: 'YOUTUBE',
      videoId: vid,
      sourceUrl: `https://www.youtube.com/watch?v=${vid}`,
      title: item.snippet?.title ?? 'UNAVAILABLE',
      creator: item.snippet?.channelTitle ?? 'UNAVAILABLE',
      creatorId: item.snippet?.channelId ?? null,
      publishedAt: item.snippet?.publishedAt ?? null,
      publishedRelative: null,
      collectedAt,
      durationSec: isoToSec(s?.duration),
      views,
      likes,
      comments,
      shares: { value: null, raw: null },
      engagementRate: null,
      adStatus: 'ORGANIC',
      metricsAvailable: [
        ...(views.value !== null ? ['views'] : []),
        ...(likes.value !== null ? ['likes'] : []),
        ...(comments.value !== null ? ['comments'] : []),
      ],
      collectionMethod: 'OFFICIAL_DATA_API_V3',
      confidence: 0.95,
      rankScore: 0,
      rankFormula: RANK_FORMULA,
      thumbnailUrl: item.snippet?.thumbnails?.high?.url ?? null,
      rawSourceData: { snippet: item.snippet, statistics: s ?? null },
    };
    if (views.value && (likes.value !== null || comments.value !== null)) {
      r.engagementRate =
        Math.round((((likes.value ?? 0) + (comments.value ?? 0)) / views.value) * 10_000) / 10_000;
    }
    r.rankScore = rankOrganic(r);
    return r;
  });

  results.sort((a, b) => b.rankScore - a.rankScore);
  audit('competitor.search', {
    source: 'YOUTUBE',
    method: 'OFFICIAL_DATA_API_V3',
    query: req.query,
    count: results.length,
  });
  return {
    ok: true,
    sourceId: 'YOUTUBE',
    detail: `官方 Data API v3 返回 ${results.length} 条真实结果`,
    collectedAt,
    results,
    formulaVersion: FORMULA_VERSION,
  };
}

/* -------------------------------------------------------------------------- */
/* YouTube 公开搜索索引（无凭证）                                               */
/* -------------------------------------------------------------------------- */

function extractInitialData(html: string): unknown | null {
  const marker = 'var ytInitialData';
  const i = html.indexOf(marker);
  if (i < 0) return null;
  const start = html.indexOf('{', i);
  if (start < 0) return null;
  // 括号配平，忽略字符串内的花括号
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let p = start; p < html.length; p += 1) {
    const ch = html[p]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, p + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

interface VideoRenderer {
  videoId?: string;
  title?: { runs?: Array<{ text?: string }> };
  ownerText?: { runs?: Array<{ text?: string; navigationEndpoint?: { browseEndpoint?: { browseId?: string } } }> };
  lengthText?: { simpleText?: string };
  publishedTimeText?: { simpleText?: string };
  viewCountText?: { simpleText?: string };
  shortViewCountText?: { simpleText?: string };
  thumbnail?: { thumbnails?: Array<{ url?: string }> };
  badges?: Array<{ metadataBadgeRenderer?: { label?: string } }>;
}

function collectVideoRenderers(node: unknown, out: VideoRenderer[]): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const v of node) collectVideoRenderers(v, out);
    return;
  }
  const rec = node as Record<string, unknown>;
  const vr = rec.videoRenderer;
  if (vr && typeof vr === 'object') out.push(vr as VideoRenderer);
  for (const key of Object.keys(rec)) {
    const v = rec[key];
    if (v && typeof v === 'object') collectVideoRenderers(v, out);
  }
}

async function ytPublicIndexSearch(req: SearchRequest): Promise<SearchResult> {
  const collectedAt = new Date().toISOString();
  const params = new URLSearchParams({ search_query: req.query, hl: 'en', gl: req.region ?? 'US' });
  const url = `https://www.youtube.com/results?${params.toString()}`;

  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      'Accept-Language': req.language ? `${req.language},en;q=0.8` : 'en-US,en;q=0.9',
    },
  });

  if (!res.ok) {
    return {
      ok: false,
      sourceId: 'YOUTUBE',
      detail: `公开搜索索引返回 HTTP ${res.status}`,
      collectedAt,
      results: [],
      formulaVersion: FORMULA_VERSION,
    };
  }

  const html = await res.text();
  const data = extractInitialData(html);
  if (!data) {
    return {
      ok: false,
      sourceId: 'YOUTUBE',
      detail:
        'HTTP 200 但未能解析 ytInitialData —— 页面结构可能已变化，或返回了同意/验证页。不做任何猜测性补数据。',
      collectedAt,
      results: [],
      formulaVersion: FORMULA_VERSION,
    };
  }

  const renderers: VideoRenderer[] = [];
  collectVideoRenderers(data, renderers);

  const limit = Math.min(Math.max(req.limit ?? 20, 1), 40);
  const seen = new Set<string>();
  const results: CompetitorResult[] = [];

  for (const v of renderers) {
    const vid = v.videoId;
    if (!vid || seen.has(vid)) continue;
    seen.add(vid);

    const title = v.title?.runs?.[0]?.text ?? 'UNAVAILABLE';
    const owner = v.ownerText?.runs?.[0];
    const viewsRaw =
      v.viewCountText?.simpleText ?? v.shortViewCountText?.simpleText ?? null;
    const views = parseCount(viewsRaw);
    const durationSec = parseDuration(v.lengthText?.simpleText);
    const badge = (v.badges ?? [])
      .map((b) => b.metadataBadgeRenderer?.label)
      .filter(Boolean)
      .join(',');
    const isPaidBadge = /广告|Ad|Sponsored/i.test(badge);

    const r: CompetitorResult = {
      platform: 'YOUTUBE',
      videoId: vid,
      sourceUrl: `https://www.youtube.com/watch?v=${vid}`,
      title,
      creator: owner?.text ?? 'UNAVAILABLE',
      creatorId: owner?.navigationEndpoint?.browseEndpoint?.browseId ?? null,
      publishedAt: null,
      publishedRelative: v.publishedTimeText?.simpleText ?? null,
      collectedAt,
      durationSec,
      views,
      likes: { value: null, raw: null },
      comments: { value: null, raw: null },
      shares: { value: null, raw: null },
      engagementRate: null,
      adStatus: isPaidBadge ? 'PAID' : 'ORGANIC',
      metricsAvailable: [
        ...(views.value !== null ? ['views'] : []),
        ...(durationSec !== null ? ['duration'] : []),
      ],
      collectionMethod: 'PUBLIC_SEARCH_INDEX',
      confidence: 0.6,
      rankScore: 0,
      rankFormula: RANK_FORMULA,
      thumbnailUrl: v.thumbnail?.thumbnails?.at(-1)?.url ?? null,
      rawSourceData: {
        videoId: vid,
        title,
        owner: owner?.text ?? null,
        viewsText: viewsRaw,
        lengthText: v.lengthText?.simpleText ?? null,
        publishedTimeText: v.publishedTimeText?.simpleText ?? null,
        badges: badge || null,
      },
    };
    r.rankScore = rankOrganic(r);
    results.push(r);
    if (results.length >= limit) break;
  }

  results.sort((a, b) => b.rankScore - a.rankScore);
  audit('competitor.search', {
    source: 'YOUTUBE',
    method: 'PUBLIC_SEARCH_INDEX',
    query: req.query,
    count: results.length,
  });

  return {
    ok: results.length > 0,
    sourceId: 'YOUTUBE',
    detail:
      results.length > 0
        ? `公开搜索索引返回 ${results.length} 条真实结果（无点赞/评论，字段真实缺失）`
        : '公开搜索索引返回 0 条结果',
    collectedAt,
    results,
    formulaVersion: FORMULA_VERSION,
  };
}

/* -------------------------------------------------------------------------- */
/* 入口                                                                        */
/* -------------------------------------------------------------------------- */

export async function searchCompetitors(req: SearchRequest): Promise<SearchResult> {
  const query = (req.query ?? '').trim();
  if (query.length < 2) {
    return {
      ok: false,
      sourceId: 'YOUTUBE',
      detail: '关键词至少 2 个字符',
      collectedAt: new Date().toISOString(),
      results: [],
      formulaVersion: FORMULA_VERSION,
    };
  }
  const key = youtubeKey();
  try {
    let r = key ? await ytApiSearch(req, key) : await ytPublicIndexSearch(req);
    if (r.results.length === 0) {
      // 公开索引偶发返回同意页/空页，重试一次再判定
      await new Promise((res) => setTimeout(res, 1500));
      const again = key ? await ytApiSearch(req, key) : await ytPublicIndexSearch(req);
      if (again.results.length > 0) {
        r = { ...again, detail: `${again.detail}（首次为空，重试后取得）` };
      } else {
        r = { ...r, detail: `${r.detail}；重试一次仍为空，可能被限流或返回了同意页` };
      }
    }
    let out = r.results;
    if (req.adStatus && req.adStatus !== 'ALL') {
      out = out.filter((x) => x.adStatus === req.adStatus);
    }
    return { ...r, results: out };
  } catch (err) {
    audit('competitor.search.error', { query, error: String(err).slice(0, 300) });
    return {
      ok: false,
      sourceId: 'YOUTUBE',
      detail: `检索失败：${String(err).slice(0, 300)}`,
      collectedAt: new Date().toISOString(),
      results: [],
      formulaVersion: FORMULA_VERSION,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* 单链接元数据（URL 导入）                                                     */
/* -------------------------------------------------------------------------- */

export interface UrlMeta {
  ok: boolean;
  platform: SourceKind | null;
  title: string | null;
  creator: string | null;
  thumbnailUrl: string | null;
  durationSec: number | null;
  detail: string;
  method: string;
}

export function classifyUrl(raw: string): SourceKind | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\./, '');
  if (host === 'youtube.com' || host === 'youtu.be' || host === 'm.youtube.com') return 'YOUTUBE';
  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) return 'TIKTOK';
  if (host === 'instagram.com' || host.endsWith('.instagram.com')) return 'INSTAGRAM';
  if (host === 'facebook.com' && u.pathname.includes('ads/library')) return 'META_AD_LIBRARY';
  if (host === 'fb.com' || host.endsWith('.facebook.com')) return 'META_AD_LIBRARY';
  return null;
}

export async function fetchUrlMeta(raw: string): Promise<UrlMeta> {
  const platform = classifyUrl(raw);
  if (!platform) {
    return {
      ok: false,
      platform: null,
      title: null,
      creator: null,
      thumbnailUrl: null,
      durationSec: null,
      detail: '不支持的链接域名。支持：YouTube / TikTok / Instagram / Meta Ad Library。',
      method: 'NONE',
    };
  }

  // YouTube oEmbed 是官方公开端点，无需凭证。
  if (platform === 'YOUTUBE') {
    try {
      const oe = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(raw)}&format=json`,
        { headers: { 'User-Agent': 'LION-OS/1.0' } },
      );
      if (oe.ok) {
        const j = (await oe.json()) as {
          title?: string;
          author_name?: string;
          thumbnail_url?: string;
        };
        return {
          ok: true,
          platform,
          title: j.title ?? null,
          creator: j.author_name ?? null,
          thumbnailUrl: j.thumbnail_url ?? null,
          durationSec: null,
          detail: 'YouTube oEmbed（官方公开端点）返回真实标题与作者；时长需下载后 ffprobe 才能得到。',
          method: 'YOUTUBE_OEMBED',
        };
      }
      return {
        ok: false,
        platform,
        title: null,
        creator: null,
        thumbnailUrl: null,
        durationSec: null,
        detail: `oEmbed 返回 HTTP ${oe.status}。链接可能不存在、私有或受地区限制。`,
        method: 'YOUTUBE_OEMBED',
      };
    } catch (err) {
      return {
        ok: false,
        platform,
        title: null,
        creator: null,
        thumbnailUrl: null,
        durationSec: null,
        detail: `oEmbed 请求失败：${String(err).slice(0, 200)}`,
        method: 'YOUTUBE_OEMBED',
      };
    }
  }

  // TikTok / Instagram / Meta 无可用公开元数据端点。
  const reason: Record<string, string> = {
    TIKTOK:
      'TikTok 无公开元数据端点，且未获得任何 TikTok API 授权。链接已保存，指标记为 UNAVAILABLE。如需分析画面，请把视频文件本身导入。',
    INSTAGRAM:
      'Instagram 公开元数据需 Meta 应用与权限，本轮未授权。链接已保存，指标记为 UNAVAILABLE。如需分析画面，请导入视频文件。',
    META_AD_LIBRARY:
      'Meta Ad Library 程序化访问需访问令牌，本轮未授权。链接已保存，adStatus 记为 PAID，指标 UNAVAILABLE。',
  };
  return {
    ok: false,
    platform,
    title: null,
    creator: null,
    thumbnailUrl: null,
    durationSec: null,
    detail: reason[platform] ?? '该平台无公开元数据端点。',
    method: 'NONE',
  };
}
