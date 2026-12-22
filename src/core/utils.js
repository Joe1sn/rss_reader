/**
 * 拾光 RSS — 通用工具函数（无 DOM 依赖，可在后台、页面与 Node 测试中使用）
 */

import { FEED_COLORS } from './constants.js';

/** 生成一个短随机 ID，例如 f_lx2k9a_4f8c2d。 */
export function uid(prefix = 'id') {
  const time = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${time}_${rand}`;
}

/** FNV-1a 32 位哈希，返回 base36 字符串。 */
export function hashString(input, seed = 0x811c9dc5) {
  let hash = seed >>> 0;
  const text = String(input ?? '');
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * 生成稳定的文章 ID：同一订阅源内按 guid / 链接 / 标题去重。
 * 使用两段哈希降低碰撞概率。
 */
export function makeArticleId(feedId, { guid, link, title, publishedAt } = {}) {
  const identity = String(guid || link || `${title || ''}|${publishedAt || ''}`).trim();
  const key = `${feedId}::${identity}`;
  return `a_${hashString(key)}${hashString(key, 0x9e3779b1)}`;
}

/**
 * 规范化 URL：补全协议、解析相对地址、去掉 hash 与末尾斜杠。
 * 仅接受 http / https；无效地址返回空字符串。
 */
export function normalizeUrl(input, base) {
  if (typeof input !== 'string') return '';
  let raw = input.trim();
  if (!raw) return '';
  if (base) {
    try {
      raw = new URL(raw, base).href;
    } catch {
      return '';
    }
  } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
    raw = `https://${raw.replace(/^\/+/, '')}`;
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  url.hash = '';
  const pathname = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host}${pathname}${url.search}`;
}

/** 判断是否为可请求的 http(s) 地址。 */
export function isHttpUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** 解析相对地址；无效或非 http(s) 时返回空字符串。 */
export function resolveUrl(value, base) {
  return normalizeUrl(value, base);
}

export function getHostname(value) {
  try {
    return new URL(value).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function isSameUrl(a, b) {
  const na = normalizeUrl(a);
  const nb = normalizeUrl(b);
  return Boolean(na && nb && na === nb);
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
};

/** 轻量解码 HTML 实体（用于不依赖 DOM 的纯文本处理）。 */
export function decodeEntities(value) {
  return String(value ?? '').replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity) => {
    if (entity[0] === '#') {
      const hex = entity[1]?.toLowerCase() === 'x';
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/** 去掉 HTML 标签，返回可读纯文本。复杂 HTML 优先使用 DOM 的 textContent。 */
export function stripHtml(value) {
  return decodeEntities(
    String(value ?? '')
      .replace(/<(script|style|noscript|template)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6]|blockquote|tr|figure)>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 将纯文本转为适合展示的一行摘要。 */
export function normalizeWhitespace(value) {
  return String(value ?? '')
    .replace(/[\u00a0\u2000-\u200b\u3000]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function truncate(value, max = 160) {
  const text = String(value ?? '');
  if (max <= 0 || text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** 估算阅读时间（分钟）：中文约 400 字/分钟，英文约 220 词/分钟。 */
export function estimateReadingTime(text) {
  const content = String(text ?? '');
  const cjk = (content.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || []).length;
  const words = (content.replace(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g, ' ').match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) || []).length;
  const minutes = cjk / 400 + words / 220;
  return Math.max(1, Math.round(minutes));
}

export function formatReadingTime(minutes) {
  const n = Math.max(1, Number(minutes) || 1);
  return `约 ${n} 分钟`;
}

/** 中文相对时间，例如“刚刚”“12 分钟前”“昨天”。 */
export function formatRelativeTime(timestamp, now = Date.now()) {
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diff = Math.max(0, now - ts);
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 2 * day) return '昨天';
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
  return formatShortDate(ts, now);
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

/** 2026年12月22日 */
export function formatFullDate(timestamp) {
  const date = new Date(Number(timestamp));
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

/** 12月22日；跨年时带上年份。 */
export function formatShortDate(timestamp, now = Date.now()) {
  const date = new Date(Number(timestamp));
  if (Number.isNaN(date.getTime())) return '';
  const current = new Date(now);
  const sameYear = date.getFullYear() === current.getFullYear();
  const base = `${date.getMonth() + 1}月${date.getDate()}日`;
  return sameYear ? base : `${date.getFullYear()}年${base}`;
}

/** 2026年12月22日 09:30 */
export function formatDateTime(timestamp) {
  const date = new Date(Number(timestamp));
  if (Number.isNaN(date.getTime())) return '';
  return `${formatFullDate(timestamp)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function formatClock(timestamp) {
  const date = new Date(Number(timestamp));
  if (Number.isNaN(date.getTime())) return '';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 根据字符串稳定地选择一个主题色。 */
export function colorForString(value) {
  const hash = Number.parseInt(hashString(value), 36);
  return FEED_COLORS[hash % FEED_COLORS.length];
}

/** 取标题首字符作为头像文字（兼容中文、英文与 emoji）。 */
export function getInitial(value) {
  const text = String(value ?? '').trim();
  if (!text) return 'R';
  return Array.from(text)[0].toUpperCase();
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function debounce(fn, wait = 200) {
  let timer = null;
  const debounced = (...args) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, wait);
  };
  debounced.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return debounced;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 以有限并发执行异步任务，保持结果顺序。 */
export async function mapWithConcurrency(items, limit, worker) {
  const list = Array.from(items);
  const results = new Array(list.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, limit), list.length) }, async () => {
    while (cursor < list.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(list[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

export function safeJsonParse(text, fallback = null) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
