/**
 * 拾光 RSS — 全文提取（网络请求 + 正文提取）
 *
 * 只允许 http/https；带 Accept 头、超时中止、限制 5MB、校验 Content-Type，
 * 失败统一抛出 FullTextError（中文错误），UI 捕获后回退到订阅源正文。
 */

import { FULLTEXT_TIMEOUT_MS } from './constants.js';
import { extractArticle } from './extract.js';
import { isHttpUrl } from './utils.js';

/** 单页最大响应大小：5 MB。 */
export const FULLTEXT_MAX_BYTES = 5 * 1024 * 1024;

/** 全文提取错误。 */
export class FullTextError extends Error {
  constructor(message, code = 'FULLTEXT_ERROR') {
    super(message);
    this.name = 'FullTextError';
    this.code = code;
  }
}

function isHtmlContentType(contentType) {
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (!mime) return true; // 缺失时结合正文判断
  return mime === 'text/html' || mime === 'application/xhtml+xml';
}

function looksLikeHtmlDocument(text) {
  const head = String(text || '').slice(0, 8192);
  return /<(?:!doctype\s+html|html|head|body|article|main|div|p|h1|section)\b/i.test(head);
}

function getHeader(headers, name) {
  if (!headers) return '';
  const wanted = name.toLowerCase();
  if (typeof headers.get === 'function') {
    try {
      const value = headers.get(name);
      if (value != null) return String(value);
    } catch {
      /* ignore */
    }
  }
  if (typeof headers === 'object') {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === wanted) {
        const value = headers[key];
        return value == null ? '' : String(value);
      }
    }
  }
  return '';
}

function byteLengthOf(text) {
  try {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  } catch {
    /* ignore */
  }
  return text.length;
}

function timeoutLabel(timeoutMs) {
  if (timeoutMs >= 1000) {
    const seconds = Math.round(timeoutMs / 100) / 10;
    return `${seconds} 秒`;
  }
  return `${timeoutMs} 毫秒`;
}

/**
 * 抓取文章页并提取正文。
 *
 * @param {string} url 文章地址（仅 http/https）
 * @param {{ fetchImpl?: Function, timeoutMs?: number, document?: Document, window?: Window }} [options]
 * @returns {Promise<{ ok:true, title:string, contentHtml:string, contentText:string, excerpt:string,
 *   byline:string, siteName:string, length:number, readingTime:number, fetchedAt:number, url:string }>}
 * @throws {FullTextError}
 */
export async function fetchFullText(url, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const rawUrl = typeof url === 'string' ? url.trim() : '';
  if (!rawUrl || !isHttpUrl(rawUrl)) {
    throw new FullTextError('仅支持提取 http/https 链接的全文', 'INVALID_URL');
  }
  let normalizedUrl;
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = '';
    normalizedUrl = parsed.href;
  } catch {
    throw new FullTextError('文章链接格式不正确，无法提取全文', 'INVALID_URL');
  }

  const fetchImpl = opts.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : null);
  if (typeof fetchImpl !== 'function') {
    throw new FullTextError('当前环境不支持网络请求，无法提取全文', 'NO_FETCH');
  }

  const timeoutMs = Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0
    ? Number(opts.timeoutMs)
    : FULLTEXT_TIMEOUT_MS;
  const controller = typeof globalThis.AbortController === 'function' ? new globalThis.AbortController() : null;

  const task = (async () => {
    let response;
    try {
      response = await fetchImpl(normalizedUrl, {
        method: 'GET',
        headers: { Accept: 'text/html,application/xhtml+xml' },
        redirect: 'follow',
        signal: controller ? controller.signal : undefined,
      });
    } catch (error) {
      if (controller && controller.signal && controller.signal.aborted) {
        throw new FullTextError(`获取全文超时（${timeoutLabel(timeoutMs)}），请稍后重试`, 'TIMEOUT');
      }
      const detail = error && error.message ? `：${error.message}` : '';
      throw new FullTextError(`获取全文失败：网络请求出错${detail}`, 'NETWORK_ERROR');
    }
    if (!response) {
      throw new FullTextError('获取全文失败：服务器没有返回响应', 'NETWORK_ERROR');
    }

    const status = Number(response.status);
    const ok = typeof response.ok === 'boolean'
      ? response.ok
      : (Number.isFinite(status) ? status >= 200 && status < 300 : true);
    if (!ok) {
      const statusText = response.statusText ? ` ${response.statusText}` : '';
      throw new FullTextError(
        `获取全文失败：服务器返回 ${Number.isFinite(status) ? status : '错误'}${statusText}`,
        'HTTP_ERROR',
      );
    }

    const contentType = getHeader(response.headers, 'content-type');
    if (contentType && !isHtmlContentType(contentType)) {
      throw new FullTextError(
        `获取全文失败：目标地址不是 HTML 页面（Content-Type: ${contentType.split(';')[0].trim()}）`,
        'NOT_HTML',
      );
    }

    const contentLength = Number(getHeader(response.headers, 'content-length'));
    if (Number.isFinite(contentLength) && contentLength > FULLTEXT_MAX_BYTES) {
      throw new FullTextError(
        `获取全文失败：页面过大（${(contentLength / 1024 / 1024).toFixed(1)} MB，超过 5 MB 限制）`,
        'TOO_LARGE',
      );
    }

    let text;
    try {
      text = await response.text();
    } catch {
      throw new FullTextError('获取全文失败：读取页面内容时出错', 'READ_ERROR');
    }
    if (typeof text !== 'string') text = String(text ?? '');
    if (text.length > FULLTEXT_MAX_BYTES || byteLengthOf(text) > FULLTEXT_MAX_BYTES) {
      throw new FullTextError('获取全文失败：页面过大（超过 5 MB 限制）', 'TOO_LARGE');
    }
    if (!contentType && text.trim() && !looksLikeHtmlDocument(text)) {
      throw new FullTextError('获取全文失败：目标地址返回的内容不是 HTML 页面', 'NOT_HTML');
    }

    let finalUrl = normalizedUrl;
    if (typeof response.url === 'string' && isHttpUrl(response.url)) {
      finalUrl = response.url;
    }
    return { text, finalUrl };
  })();

  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try {
        if (controller) controller.abort();
      } catch {
        /* ignore */
      }
      reject(new FullTextError(`获取全文超时（${timeoutLabel(timeoutMs)}），请稍后重试`, 'TIMEOUT'));
    }, timeoutMs);
  });

  let result;
  try {
    result = await Promise.race([task, timeoutPromise]);
  } catch (error) {
    if (error instanceof FullTextError) throw error;
    if (controller && controller.signal && controller.signal.aborted) {
      throw new FullTextError(`获取全文超时（${timeoutLabel(timeoutMs)}），请稍后重试`, 'TIMEOUT');
    }
    const detail = error && error.message ? `：${error.message}` : '';
    throw new FullTextError(`获取全文失败：网络请求出错${detail}`, 'NETWORK_ERROR');
  } finally {
    if (timer) clearTimeout(timer);
  }

  let article = null;
  try {
    article = extractArticle(result.text, result.finalUrl, {
      document: opts.document,
      window: opts.window,
    });
  } catch {
    article = null;
  }
  if (!article || !article.ok) {
    throw new FullTextError('没有提取到可读的正文，可能页面需要登录或由脚本渲染', 'EXTRACT_FAILED');
  }

  return {
    ok: true,
    title: article.title,
    contentHtml: article.contentHtml,
    contentText: article.contentText,
    excerpt: article.excerpt,
    byline: article.byline,
    siteName: article.siteName,
    length: article.length,
    readingTime: article.readingTime,
    fetchedAt: Date.now(),
    url: result.finalUrl,
  };
}

export default fetchFullText;
