'use strict';

const VIEWER_PATH = 'src/viewer.html';

function getViewerURL(pdfUrl) {
  return chrome.runtime.getURL(VIEWER_PATH) + '?file=' + encodeURIComponent(pdfUrl);
}

function isPdfUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.pathname.toLowerCase().endsWith('.pdf');
  } catch {
    return url.toLowerCase().endsWith('.pdf');
  }
}

// ── Intercept PDF navigation by URL extension ──────────────────────────
chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  if (details.frameId !== 0) return;
  const url = details.url;

  if (url.includes(chrome.runtime.id)) return;
  if (url.startsWith('chrome-extension://')) return;
  if (url.startsWith('chrome://')) return;
  if (url.startsWith('about:')) return;
  if (url.startsWith('devtools://')) return;

  if (isPdfUrl(url)) {
    chrome.tabs.update(details.tabId, { url: getViewerURL(url) });
  }
});

// ── Detect PDFs served with application/pdf content-type ───────────────
const pdfContentUrls = new Map();

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.type !== 'main_frame') return;
    if (details.url.includes(chrome.runtime.id)) return;

    const ct = details.responseHeaders?.find(
      h => h.name.toLowerCase() === 'content-type'
    );
    if (ct && ct.value && ct.value.toLowerCase().includes('application/pdf')) {
      pdfContentUrls.set(details.url, details.tabId);
    }
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

chrome.webNavigation.onCompleted.addListener((details) => {
  if (details.frameId !== 0) return;
  if (pdfContentUrls.has(details.url)) {
    const tabId = pdfContentUrls.get(details.url);
    pdfContentUrls.delete(details.url);
    chrome.tabs.update(tabId, { url: getViewerURL(details.url) });
  }
});

// ── Extension icon click — open blank viewer ───────────────────────────
chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL(VIEWER_PATH) });
});

// ── Periodic cleanup ───────────────────────────────────────────────────
setInterval(() => pdfContentUrls.clear(), 60000);
