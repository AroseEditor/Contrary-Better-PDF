'use strict';

/* ═══════════════════════════════════════════════════════════════
   PdfEngine — PDF.js wrapper with virtual scrolling
   Handles document loading, page rendering, zoom, text layers.
   ═══════════════════════════════════════════════════════════════ */

class PdfEngine {
  constructor(viewerEl, wrapEl) {
    this.viewer = viewerEl;       // #viewer — holds page containers
    this.wrap = wrapEl;           // #viewer-wrap — scroll container
    this.pdfDoc = null;
    this.pages = new Map();       // pageNum -> { canvas, textDiv, annoUnder, annoOver, rendered, zoom }
    this.currentPage = 1;
    this.totalPages = 0;
    this.zoom = 1.0;
    this.viewMode = 'continuous'; // 'continuous' | 'single'
    this.dpr = window.devicePixelRatio || 1;
    this.pageGap = 12;
    this._listeners = {};
    this._io = null;              // IntersectionObserver
    this._renderQueue = new Set();
    this._rendering = false;
    this._pageEls = [];
    this._textContents = new Map();
    this._rafId = null;
    this._scrollTick = false;

    // Track current page via scroll
    this.wrap.addEventListener('scroll', () => this._onScroll(), { passive: true });
  }

  /* ── Events ─────────────────────────────────────────────── */
  on(evt, fn) { (this._listeners[evt] ||= []).push(fn); }
  off(evt, fn) { this._listeners[evt] = (this._listeners[evt] || []).filter(f => f !== fn); }
  emit(evt, data) { (this._listeners[evt] || []).forEach(fn => fn(data)); }

  /* ── Load Document ──────────────────────────────────────── */
  async loadDocument(source) {
    // source: URL string or ArrayBuffer
    const params = typeof source === 'string' ? { url: source } : { data: source };
    params.cMapUrl = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/';
    params.cMapPacked = true;

    const task = pdfjsLib.getDocument(params);
    this.pdfDoc = await task.promise;
    this.totalPages = this.pdfDoc.numPages;
    this.currentPage = 1;

    this._buildPageContainers();
    this._setupIntersectionObserver();
    this._renderVisiblePages();

    this.emit('loaded', { totalPages: this.totalPages });
    return this.totalPages;
  }

  /* ── Build placeholder containers for every page ────────── */
  _buildPageContainers() {
    this.viewer.innerHTML = '';
    this._pageEls = [];
    this.pages.clear();
    this._textContents.clear();

    for (let i = 1; i <= this.totalPages; i++) {
      const el = document.createElement('div');
      el.className = 'page-container';
      el.dataset.page = i;
      // A4 estimate: 595x842pt → pixels at zoom=1  (96/72 scaling)
      const w = Math.round(595 * this.zoom * (96 / 72));
      const h = Math.round(842 * this.zoom * (96 / 72));
      el.style.width = w + 'px';
      el.style.height = h + 'px';
      this.viewer.appendChild(el);
      this._pageEls.push(el);
    }

    this._applySinglePageMode();
  }

  /* ── IntersectionObserver for virtual scrolling ─────────── */
  _setupIntersectionObserver() {
    if (this._io) this._io.disconnect();

    this._io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const num = +entry.target.dataset.page;
          if (entry.isIntersecting) {
            this._renderQueue.add(num);
          }
        }
        this._processQueue();
      },
      { root: this.wrap, rootMargin: '150% 0px', threshold: 0 }
    );

    for (const el of this._pageEls) this._io.observe(el);
  }

  /* ── Render queue ───────────────────────────────────────── */
  _processQueue() {
    if (this._rendering) return;
    this._rendering = true;
    this._drainQueue();
  }

  async _drainQueue() {
    while (this._renderQueue.size > 0) {
      const num = this._nextPriority();
      this._renderQueue.delete(num);
      await this._renderPage(num);
    }
    this._rendering = false;
  }

  /** Pick the page closest to current viewport center first */
  _nextPriority() {
    if (this._renderQueue.size === 1) return this._renderQueue.values().next().value;
    const center = this.currentPage;
    let best = null, bestDist = Infinity;
    for (const n of this._renderQueue) {
      const d = Math.abs(n - center);
      if (d < bestDist) { bestDist = d; best = n; }
    }
    return best;
  }

  /* ── Render Single Page ─────────────────────────────────── */
  async _renderPage(num) {
    const el = this._pageEls[num - 1];
    if (!el) return;

    const existing = this.pages.get(num);
    if (existing?.rendered && existing.zoom === this.zoom) return;

    try {
      const page = await this.pdfDoc.getPage(num);
      const scale = this.zoom * (96 / 72);
      const vp = page.getViewport({ scale });

      el.style.width = Math.round(vp.width) + 'px';
      el.style.height = Math.round(vp.height) + 'px';

      // Clear old content (keep annotation data in AnnotationManager)
      el.innerHTML = '';

      // ── Canvas ──
      const canvas = document.createElement('canvas');
      canvas.className = 'page-canvas';
      canvas.width = Math.round(vp.width * this.dpr);
      canvas.height = Math.round(vp.height * this.dpr);
      canvas.style.width = Math.round(vp.width) + 'px';
      canvas.style.height = Math.round(vp.height) + 'px';
      const ctx = canvas.getContext('2d');
      ctx.scale(this.dpr, this.dpr);
      el.appendChild(canvas);

      await page.render({ canvasContext: ctx, viewport: vp }).promise;

      // ── Annotation underlay (highlights, underlines) ──
      const annoUnder = document.createElement('div');
      annoUnder.className = 'annotation-underlay';
      el.appendChild(annoUnder);

      // ── Text layer ──
      const textDiv = document.createElement('div');
      textDiv.className = 'text-layer';
      el.appendChild(textDiv);

      const textContent = await page.getTextContent();
      this._textContents.set(num, textContent);

      // PDF.js 3.x renderTextLayer
      if (typeof pdfjsLib.renderTextLayer === 'function') {
        const tl = pdfjsLib.renderTextLayer({
          textContent,
          container: textDiv,
          viewport: vp,
          textDivs: [],
        });
        if (tl.promise) await tl.promise;
      }

      // ── Annotation overlay canvas ──
      const annoCanvas = document.createElement('canvas');
      annoCanvas.className = 'annotation-overlay';
      annoCanvas.width = Math.round(vp.width * this.dpr);
      annoCanvas.height = Math.round(vp.height * this.dpr);
      annoCanvas.style.width = Math.round(vp.width) + 'px';
      annoCanvas.style.height = Math.round(vp.height) + 'px';
      el.appendChild(annoCanvas);

      this.pages.set(num, {
        canvas, textDiv, annoUnder, annoCanvas,
        page, viewport: vp,
        rendered: true, zoom: this.zoom,
      });

      this.emit('pagerendered', { pageNum: num, viewport: vp, container: el });

    } catch (err) {
      console.error(`[PdfEngine] Error rendering page ${num}:`, err);
    }
  }

  /* ── Force render visible pages (used after zoom, mode change) ── */
  _renderVisiblePages() {
    if (!this._io || !this._pageEls.length) return;
    this._io.disconnect();
    this._setupIntersectionObserver();
  }

  /* ── Scroll tracking ────────────────────────────────────── */
  _onScroll() {
    if (this._scrollTick) return;
    this._scrollTick = true;
    requestAnimationFrame(() => {
      this._scrollTick = false;
      this._updateCurrentPage();
    });
  }

  _updateCurrentPage() {
    const rect = this.wrap.getBoundingClientRect();
    const centerY = rect.top + rect.height / 2;

    for (let i = 0; i < this._pageEls.length; i++) {
      const pr = this._pageEls[i].getBoundingClientRect();
      if (pr.top <= centerY && pr.bottom >= centerY) {
        const page = i + 1;
        if (page !== this.currentPage) {
          this.currentPage = page;
          this.emit('pagechange', { page });
        }
        return;
      }
    }
  }

  /* ── Navigation ─────────────────────────────────────────── */
  goToPage(num) {
    num = Math.max(1, Math.min(num, this.totalPages));
    if (!this._pageEls[num - 1]) return;

    if (this.viewMode === 'single') {
      this._showSinglePage(num);
    } else {
      this._pageEls[num - 1].scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    this.currentPage = num;
    this.emit('pagechange', { page: num });
  }

  prevPage() { this.goToPage(this.currentPage - 1); }
  nextPage() { this.goToPage(this.currentPage + 1); }

  /* ── Zoom ────────────────────────────────────────────────── */
  setZoom(level) {
    level = Math.max(0.25, Math.min(5.0, level));
    if (level === this.zoom) return;

    const scrollRatio = this.wrap.scrollTop / (this.wrap.scrollHeight || 1);
    this.zoom = level;

    // Invalidate all rendered pages
    for (const [, info] of this.pages) info.rendered = false;
    this._renderQueue.clear();

    // Resize all containers
    for (let i = 0; i < this._pageEls.length; i++) {
      const num = i + 1;
      const info = this.pages.get(num);
      if (info?.page) {
        const vp = info.page.getViewport({ scale: this.zoom * (96 / 72) });
        this._pageEls[i].style.width = Math.round(vp.width) + 'px';
        this._pageEls[i].style.height = Math.round(vp.height) + 'px';
      } else {
        const w = Math.round(595 * this.zoom * (96 / 72));
        const h = Math.round(842 * this.zoom * (96 / 72));
        this._pageEls[i].style.width = w + 'px';
        this._pageEls[i].style.height = h + 'px';
      }
    }

    // Restore scroll position proportionally
    requestAnimationFrame(() => {
      this.wrap.scrollTop = scrollRatio * this.wrap.scrollHeight;
      this._renderVisiblePages();
    });

    this.emit('zoomchange', { zoom: level });
  }

  zoomIn() { this.setZoom(Math.round((this.zoom + 0.15) * 100) / 100); }
  zoomOut() { this.setZoom(Math.round((this.zoom - 0.15) * 100) / 100); }
  resetZoom() { this.setZoom(1.0); }

  fitWidth() {
    if (!this.pdfDoc) return;
    const wrapW = this.wrap.clientWidth - 40; // padding
    const pageW = 595 * (96 / 72); // A4 width at zoom 1
    this.setZoom(wrapW / pageW);
  }

  fitPage() {
    if (!this.pdfDoc) return;
    const wrapW = this.wrap.clientWidth - 40;
    const wrapH = this.wrap.clientHeight - 40;
    const pageW = 595 * (96 / 72);
    const pageH = 842 * (96 / 72);
    this.setZoom(Math.min(wrapW / pageW, wrapH / pageH));
  }

  /* ── View Mode ──────────────────────────────────────────── */
  setViewMode(mode) {
    this.viewMode = mode;
    this._applySinglePageMode();
    this.emit('viewmodechange', { mode });

    if (mode === 'single') {
      this._showSinglePage(this.currentPage);
    } else {
      for (const el of this._pageEls) el.style.display = '';
      this._renderVisiblePages();
    }
  }

  toggleViewMode() {
    this.setViewMode(this.viewMode === 'continuous' ? 'single' : 'continuous');
  }

  _applySinglePageMode() {
    this.viewer.classList.toggle('single-page', this.viewMode === 'single');
  }

  _showSinglePage(num) {
    for (let i = 0; i < this._pageEls.length; i++) {
      this._pageEls[i].style.display = (i === num - 1) ? '' : 'none';
    }
    this._renderQueue.add(num);
    this._processQueue();
    this.wrap.scrollTop = 0;
  }

  /* ── Text Extraction ────────────────────────────────────── */
  async getPageText(num) {
    if (this._textContents.has(num)) {
      return this._textContentToString(this._textContents.get(num));
    }
    const page = await this.pdfDoc.getPage(num);
    const tc = await page.getTextContent();
    return this._textContentToString(tc);
  }

  async getAllText() {
    const parts = [];
    for (let i = 1; i <= this.totalPages; i++) {
      parts.push(await this.getPageText(i));
    }
    return parts.join('\n\n--- Page Break ---\n\n');
  }

  _textContentToString(tc) {
    return tc.items.map(item => item.str).join(' ');
  }

  /* ── Outline / Bookmarks ────────────────────────────────── */
  async getOutline() {
    if (!this.pdfDoc) return [];
    try {
      const outline = await this.pdfDoc.getOutline();
      return outline || [];
    } catch { return []; }
  }

  async getDestinationPage(dest) {
    try {
      if (typeof dest === 'string') {
        dest = await this.pdfDoc.getDestination(dest);
      }
      if (!dest) return 1;
      const ref = dest[0];
      const pageIndex = await this.pdfDoc.getPageIndex(ref);
      return pageIndex + 1;
    } catch { return 1; }
  }

  /* ── Thumbnail Rendering ────────────────────────────────── */
  async renderThumbnail(num, canvas) {
    const page = await this.pdfDoc.getPage(num);
    const thumbScale = 0.3;
    const vp = page.getViewport({ scale: thumbScale * (96 / 72) });
    canvas.width = Math.round(vp.width * this.dpr);
    canvas.height = Math.round(vp.height * this.dpr);
    canvas.style.width = Math.round(vp.width) + 'px';
    canvas.style.height = Math.round(vp.height) + 'px';
    const ctx = canvas.getContext('2d');
    ctx.scale(this.dpr, this.dpr);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
  }

  /* ── Get page element ───────────────────────────────────── */
  getPageElement(num) { return this._pageEls[num - 1] || null; }
  getPageInfo(num) { return this.pages.get(num) || null; }

  /* ── Cleanup ────────────────────────────────────────────── */
  destroy() {
    if (this._io) this._io.disconnect();
    if (this._rafId) cancelAnimationFrame(this._rafId);
    this.viewer.innerHTML = '';
    this.pages.clear();
    this._textContents.clear();
    this._renderQueue.clear();
    this._listeners = {};
  }
}

// Expose globally
window.PdfEngine = PdfEngine;
