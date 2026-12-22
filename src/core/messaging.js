/**
 * 拾光 RSS — 页面与后台 service worker 之间的消息封装
 */

/**
 * 向后台发送请求并解包结果。后台约定返回 { ok, data } 或 { ok:false, error }。
 * @template T
 * @param {string} type
 * @param {object} [payload]
 * @returns {Promise<T>}
 */
export async function sendToBackground(type, payload = {}) {
  let response;
  try {
    response = await chrome.runtime.sendMessage({ type, payload });
  } catch (error) {
    const message = error?.message || String(error);
    if (/Receiving end does not exist|Could not establish connection/i.test(message)) {
      throw new Error('后台服务尚未就绪，请稍后重试');
    }
    throw error;
  }
  if (!response || response.ok !== true) {
    throw new Error(response?.error || '操作失败，请稍后重试');
  }
  return response.data;
}

/** 监听后台广播事件（dataChanged / refreshState 等）。 */
export function onBackgroundEvent(handler) {
  const listener = (message) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'dataChanged' || message.type === 'refreshState') {
      handler(message);
    }
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}

/** 在扩展页面中安全打开阅读器（支持附带查询参数）。 */
export async function openReaderPage(query = '') {
  try {
    const suffix = query ? (query.startsWith('?') ? query : `?${query}`) : '';
    await sendToBackground('openReader', { query: suffix });
  } catch {
    // 后台不可用时退回直接打开当前扩展页面
    const url = chrome.runtime.getURL(`reader.html${query ? (query.startsWith('?') ? query : `?${query}`) : ''}`);
    await chrome.tabs.create({ url });
  }
}
