'use strict';

/* ═══════════════════════════════════════════════════════════════
   AnnotationManager — rewritten with working tool modes:
   Select, Highlight, Draw, TextBox, Eraser.
   Draw canvas covers viewport and redraws on scroll.
   Highlights & text boxes stored in normalized page coordinates.
   Save as PDF via pdf-lib.
   ═══════════════════════════════════════════════════════════════ */

class AnnotationManager {
  constructor(engine) {
    this.engine = engine;
    this.mode = 'select';
    this.drawColor = '#ef4444';
    this.highlightColor = '#ffe066';
    this.strokeWidth = 3;

    // Annotation data
    this.drawings = [];    // [{id, points:[{x,y}], color, strokeWidth, zoom}]
    this.highlights = [];  // [{id, pageNum, rects:[{x,y,w,h}], color, text}]  (normalized 0-1)
    this.textBoxes = [];   // [{id, pageNum, nx,ny,nw,nh, text}]  (normalized 0-1)

    this._undoStack = [];
    this._redoStack = [];
    this._docId = '';
    this._pdfBytes = null;
    this._autosaveTimer = null;
    this._toastFn = null;

    // Drawing state
    this._drawing = false;
    this._currentPath = [];
    this._dragStart = null; // for textbox drag

    // Canvas refs
    this._canvas = document.getElementById('draw-canvas');
    this._ctx = this._canvas.getContext('2d');

    this._init();
  }

  /* ── Init ────────────────────────────────────────────────── */
  _init() {
    this._resizeCanvas();
    window.addEventListener('resize', () => this._resizeCanvas());

    // Scroll → redraw drawings
    this.engine.wrap.addEventListener('scroll', () => {
      if (!this._drawing) {
        requestAnimationFrame(() => this._redrawCanvas());
      }
    }, { passive: true });

    // Canvas pointer events (for draw/textbox/eraser modes)
    this._canvas.addEventListener('pointerdown', (e) => this._onDown(e));
    this._canvas.addEventListener('pointermove', (e) => this._onMove(e));
    this._canvas.addEventListener('pointerup', (e) => this._onUp(e));
    this._canvas.addEventListener('pointerleave', (e) => this._onUp(e));

    // Highlight: detect text selection anywhere in the viewer
    document.addEventListener('mouseup', () => {
      if (this.mode === 'highlight') {
        setTimeout(() => this._highlightSelection(), 10);
      }
    });

    // Re-render page annotations on page re-render (zoom, scroll back in)
    this.engine.on('pagerendered', ({ pageNum }) => {
      this._rerenderPage(pageNum);
    });
  }

  /* ── Canvas sizing ──────────────────────────────────────── */
  _resizeCanvas() {
    const wrap = this.engine.wrap;
    this._canvas.width = wrap.clientWidth;
    this._canvas.height = wrap.clientHeight;
    this._redrawCanvas();
  }

  /* ── Mode switching ─────────────────────────────────────── */
  setMode(mode) {
    this.mode = mode;
    const c = this._canvas;

    if (mode === 'draw') {
      c.style.pointerEvents = 'auto';
      c.style.cursor = 'crosshair';
    } else if (mode === 'textbox') {
      c.style.pointerEvents = 'auto';
      c.style.cursor = 'crosshair';
    } else if (mode === 'eraser') {
      c.style.pointerEvents = 'auto';
      c.style.cursor = 'pointer';
    } else {
      // select / highlight — canvas transparent to clicks
      c.style.pointerEvents = 'none';
      c.style.cursor = 'default';
    }
  }

  setPdfBytes(bytes) { this._pdfBytes = bytes; }
  setToast(fn) { this._toastFn = fn; }

  /* ══════════════════════════════════════════════════════════
     POINTER EVENTS ON DRAW CANVAS
     ══════════════════════════════════════════════════════════ */
  _onDown(e) {
    if (this.mode === 'draw') {
      this._drawing = true;
      this._currentPath = [this._scrollPoint(e)];
      this._canvas.setPointerCapture(e.pointerId);
    } else if (this.mode === 'textbox') {
      this._dragStart = { clientX: e.clientX, clientY: e.clientY };
      this._drawing = true;
      this._canvas.setPointerCapture(e.pointerId);
    } else if (this.mode === 'eraser') {
      this._eraseAt(e.clientX, e.clientY);
    }
  }

  _onMove(e) {
    if (!this._drawing) return;

    if (this.mode === 'draw') {
      const pt = this._scrollPoint(e);
      this._currentPath.push(pt);
      // Incremental draw for performance
      const prev = this._currentPath[this._currentPath.length - 2];
      const ctx = this._ctx;
      ctx.beginPath();
      ctx.strokeStyle = this.drawColor;
      ctx.lineWidth = this.strokeWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const wrap = this.engine.wrap;
      ctx.moveTo(prev.x - wrap.scrollLeft, prev.y - wrap.scrollTop);
      ctx.lineTo(pt.x - wrap.scrollLeft, pt.y - wrap.scrollTop);
      ctx.stroke();
    } else if (this.mode === 'textbox' && this._dragStart) {
      // Draw preview rectangle
      this._redrawCanvas();
      const ctx = this._ctx;
      const cr = this._canvas.getBoundingClientRect();
      const sx = this._dragStart.clientX - cr.left;
      const sy = this._dragStart.clientY - cr.top;
      const ex = e.clientX - cr.left;
      const ey = e.clientY - cr.top;
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = this.drawColor;
      ctx.lineWidth = 2;
      ctx.strokeRect(
        Math.min(sx, ex), Math.min(sy, ey),
        Math.abs(ex - sx), Math.abs(ey - sy)
      );
      ctx.setLineDash([]);
    }
  }

  _onUp(e) {
    if (!this._drawing) return;
    this._drawing = false;

    if (this.mode === 'draw') {
      if (this._currentPath.length >= 2) {
        const drawing = {
          id: this._genId(),
          points: [...this._currentPath],
          color: this.drawColor,
          strokeWidth: this.strokeWidth,
          zoom: this.engine.zoom,
        };
        this.drawings.push(drawing);
        this._pushUndo({ type: 'add', cat: 'drawings', item: drawing });
        this._scheduleAutosave();
      }
      this._currentPath = [];
      this._redrawCanvas();
    } else if (this.mode === 'textbox' && this._dragStart) {
      this._createTextBox(this._dragStart, e);
      this._dragStart = null;
      this._redrawCanvas();
    }
  }

  /* ── Coordinate helpers ─────────────────────────────────── */
  _scrollPoint(e) {
    const cr = this._canvas.getBoundingClientRect();
    const wrap = this.engine.wrap;
    return {
      x: (e.clientX - cr.left) + wrap.scrollLeft,
      y: (e.clientY - cr.top) + wrap.scrollTop,
    };
  }

  _findPageForClient(cx, cy) {
    for (let i = 0; i < this.engine._pageEls.length; i++) {
      const el = this.engine._pageEls[i];
      const r = el.getBoundingClientRect();
      if (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) {
        return {
          pageNum: i + 1, el, rect: r,
          localX: cx - r.left,
          localY: cy - r.top,
        };
      }
    }
    return null;
  }

  /* ══════════════════════════════════════════════════════════
     HIGHLIGHT FROM TEXT SELECTION
     ══════════════════════════════════════════════════════════ */
  _highlightSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) return;

    const range = sel.getRangeAt(0);
    const clientRects = Array.from(range.getClientRects());
    const text = sel.toString();

    // Group rects by page
    const byPage = new Map();

    for (const cr of clientRects) {
      if (cr.width < 2 || cr.height < 2) continue;
      const cx = cr.left + cr.width / 2;
      const cy = cr.top + cr.height / 2;
      const pg = this._findPageForClient(cx, cy);
      if (!pg) continue;

      if (!byPage.has(pg.pageNum)) byPage.set(pg.pageNum, { el: pg.el, rects: [] });
      const pW = pg.rect.width;
      const pH = pg.rect.height;
      byPage.get(pg.pageNum).rects.push({
        x: (cr.left - pg.rect.left) / pW,
        y: (cr.top - pg.rect.top) / pH,
        w: cr.width / pW,
        h: cr.height / pH,
      });
    }

    for (const [pageNum, data] of byPage) {
      const hl = {
        id: this._genId(),
        pageNum,
        rects: data.rects,
        color: this.highlightColor,
        text,
      };
      this.highlights.push(hl);
      this._renderHighlight(hl);
      this._pushUndo({ type: 'add', cat: 'highlights', item: hl });
    }

    sel.removeAllRanges();
    this._scheduleAutosave();
    if (byPage.size > 0) this._toastFn?.('Text highlighted');
  }

  _renderHighlight(hl) {
    const pageEl = this.engine._pageEls[hl.pageNum - 1];
    if (!pageEl) return;

    let underlay = pageEl.querySelector('.annotation-underlay');
    if (!underlay) {
      underlay = document.createElement('div');
      underlay.className = 'annotation-underlay';
      const textLayer = pageEl.querySelector('.text-layer');
      if (textLayer) pageEl.insertBefore(underlay, textLayer);
      else pageEl.appendChild(underlay);
    }

    const pW = pageEl.clientWidth;
    const pH = pageEl.clientHeight;

    for (const r of hl.rects) {
      const div = document.createElement('div');
      div.className = 'anno-hl';
      div.dataset.hlId = hl.id;
      div.style.cssText = `position:absolute;left:${r.x * pW}px;top:${r.y * pH}px;width:${r.w * pW}px;height:${r.h * pH}px;background:${hl.color};opacity:0.35;pointer-events:none;border-radius:2px;mix-blend-mode:multiply;`;
      underlay.appendChild(div);
    }
  }

  _removeHighlightEls(hlId) {
    document.querySelectorAll(`[data-hl-id="${hlId}"]`).forEach(el => el.remove());
  }

  /* ══════════════════════════════════════════════════════════
     TEXT BOX
     ══════════════════════════════════════════════════════════ */
  _createTextBox(start, endEvt) {
    const x1 = Math.min(start.clientX, endEvt.clientX);
    const y1 = Math.min(start.clientY, endEvt.clientY);
    const w = Math.abs(endEvt.clientX - start.clientX);
    const h = Math.abs(endEvt.clientY - start.clientY);

    if (w < 30 || h < 20) return; // too small

    const pg = this._findPageForClient(x1, y1);
    if (!pg) {
      this._toastFn?.('Place text box on a PDF page');
      return;
    }

    const pW = pg.rect.width;
    const pH = pg.rect.height;

    const tb = {
      id: this._genId(),
      pageNum: pg.pageNum,
      nx: (x1 - pg.rect.left) / pW,
      ny: (y1 - pg.rect.top) / pH,
      nw: Math.min(w / pW, 1),
      nh: Math.min(h / pH, 1),
      text: '',
    };

    this.textBoxes.push(tb);
    this._renderTextBox(tb);
    this._pushUndo({ type: 'add', cat: 'textBoxes', item: tb });
    this._scheduleAutosave();
  }

  _renderTextBox(tb) {
    const pageEl = this.engine._pageEls[tb.pageNum - 1];
    if (!pageEl) return;

    // Remove if already rendered
    pageEl.querySelector(`[data-tb-id="${tb.id}"]`)?.remove();

    const pW = pageEl.clientWidth;
    const pH = pageEl.clientHeight;

    const div = document.createElement('div');
    div.className = 'text-box-overlay';
    div.contentEditable = 'true';
    div.spellcheck = false;
    div.dataset.tbId = tb.id;
    div.style.left = (tb.nx * pW) + 'px';
    div.style.top = (tb.ny * pH) + 'px';
    div.style.width = (tb.nw * pW) + 'px';
    div.style.minHeight = (tb.nh * pH) + 'px';
    div.style.borderColor = this.drawColor;
    if (tb.text) div.textContent = tb.text;

    div.addEventListener('input', () => {
      tb.text = div.textContent;
      this._scheduleAutosave();
    });

    // Allow paste
    div.addEventListener('paste', (e) => {
      e.preventDefault();
      const text = (e.clipboardData || window.clipboardData).getData('text/plain');
      document.execCommand('insertText', false, text);
    });

    pageEl.appendChild(div);
    div.focus();
    tb._el = div;
  }

  /* ══════════════════════════════════════════════════════════
     ERASER
     ══════════════════════════════════════════════════════════ */
  _eraseAt(cx, cy) {
    const threshold = 20;

    // Check drawings (scroll-space)
    const cr = this._canvas.getBoundingClientRect();
    const wrap = this.engine.wrap;
    const vx = cx - cr.left;
    const vy = cy - cr.top;

    for (let i = this.drawings.length - 1; i >= 0; i--) {
      const d = this.drawings[i];
      for (const pt of d.points) {
        const pvx = pt.x - wrap.scrollLeft;
        const pvy = pt.y - wrap.scrollTop;
        if (Math.abs(vx - pvx) < threshold && Math.abs(vy - pvy) < threshold) {
          const removed = this.drawings.splice(i, 1)[0];
          this._pushUndo({ type: 'remove', cat: 'drawings', item: removed, idx: i });
          this._redrawCanvas();
          this._scheduleAutosave();
          this._toastFn?.('Drawing removed');
          return;
        }
      }
    }

    // Check highlights & text boxes on page
    const pg = this._findPageForClient(cx, cy);
    if (!pg) return;
    const nx = pg.localX / pg.rect.width;
    const ny = pg.localY / pg.rect.height;

    for (let i = this.highlights.length - 1; i >= 0; i--) {
      const hl = this.highlights[i];
      if (hl.pageNum !== pg.pageNum) continue;
      for (const r of hl.rects) {
        if (nx >= r.x && nx <= r.x + r.w && ny >= r.y && ny <= r.y + r.h) {
          const removed = this.highlights.splice(i, 1)[0];
          this._removeHighlightEls(removed.id);
          this._pushUndo({ type: 'remove', cat: 'highlights', item: removed, idx: i });
          this._scheduleAutosave();
          this._toastFn?.('Highlight removed');
          return;
        }
      }
    }

    for (let i = this.textBoxes.length - 1; i >= 0; i--) {
      const tb = this.textBoxes[i];
      if (tb.pageNum !== pg.pageNum) continue;
      if (nx >= tb.nx && nx <= tb.nx + tb.nw && ny >= tb.ny && ny <= tb.ny + tb.nh) {
        const removed = this.textBoxes.splice(i, 1)[0];
        if (removed._el) removed._el.remove();
        this._pushUndo({ type: 'remove', cat: 'textBoxes', item: removed, idx: i });
        this._scheduleAutosave();
        this._toastFn?.('Text box removed');
        return;
      }
    }
  }

  /* ══════════════════════════════════════════════════════════
     DRAW CANVAS REDRAW
     ══════════════════════════════════════════════════════════ */
  _redrawCanvas() {
    const ctx = this._ctx;
    const w = this._canvas.width;
    const h = this._canvas.height;
    ctx.clearRect(0, 0, w, h);

    const wrap = this.engine.wrap;
    const sx = wrap.scrollLeft;
    const sy = wrap.scrollTop;

    for (const d of this.drawings) {
      if (d.points.length < 2) continue;
      ctx.beginPath();
      ctx.strokeStyle = d.color;
      ctx.lineWidth = d.strokeWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.moveTo(d.points[0].x - sx, d.points[0].y - sy);
      for (let i = 1; i < d.points.length; i++) {
        ctx.lineTo(d.points[i].x - sx, d.points[i].y - sy);
      }
      ctx.stroke();
    }
  }

  /* ══════════════════════════════════════════════════════════
     RE-RENDER PAGE ANNOTATIONS (after zoom / page re-render)
     ══════════════════════════════════════════════════════════ */
  _rerenderPage(pageNum) {
    for (const hl of this.highlights) {
      if (hl.pageNum === pageNum) this._renderHighlight(hl);
    }
    for (const tb of this.textBoxes) {
      if (tb.pageNum === pageNum) this._renderTextBox(tb);
    }
  }

  /* ══════════════════════════════════════════════════════════
     UNDO / REDO
     ══════════════════════════════════════════════════════════ */
  _pushUndo(entry) {
    this._undoStack.push(entry);
    this._redoStack = [];
    if (this._undoStack.length > 100) this._undoStack.shift();
  }

  undo() {
    const e = this._undoStack.pop();
    if (!e) return;

    if (e.type === 'add') {
      const list = this[e.cat];
      const idx = list.findIndex(x => x.id === e.item.id);
      if (idx !== -1) list.splice(idx, 1);
      if (e.cat === 'highlights') this._removeHighlightEls(e.item.id);
      if (e.cat === 'textBoxes' && e.item._el) e.item._el.remove();
    } else if (e.type === 'remove') {
      this[e.cat].splice(e.idx ?? this[e.cat].length, 0, e.item);
      if (e.cat === 'highlights') this._renderHighlight(e.item);
      if (e.cat === 'textBoxes') this._renderTextBox(e.item);
    }

    this._redoStack.push(e);
    this._redrawCanvas();
    this._scheduleAutosave();
  }

  redo() {
    const e = this._redoStack.pop();
    if (!e) return;

    if (e.type === 'add') {
      this[e.cat].push(e.item);
      if (e.cat === 'highlights') this._renderHighlight(e.item);
      if (e.cat === 'textBoxes') this._renderTextBox(e.item);
    } else if (e.type === 'remove') {
      const list = this[e.cat];
      const idx = list.findIndex(x => x.id === e.item.id);
      if (idx !== -1) list.splice(idx, 1);
      if (e.cat === 'highlights') this._removeHighlightEls(e.item.id);
      if (e.cat === 'textBoxes' && e.item._el) e.item._el.remove();
    }

    this._undoStack.push(e);
    this._redrawCanvas();
    this._scheduleAutosave();
  }

  /* ══════════════════════════════════════════════════════════
     SAVE AS PDF (pdf-lib)
     ══════════════════════════════════════════════════════════ */
  async savePdf(filename) {
    if (!this._pdfBytes) { this._toastFn?.('No PDF loaded to save'); return; }
    if (typeof PDFLib === 'undefined') { this._toastFn?.('pdf-lib not loaded'); return; }

    const { PDFDocument, rgb, StandardFonts } = PDFLib;
    const pdfDoc = await PDFDocument.load(this._pdfBytes);
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const pages = pdfDoc.getPages();

    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      const { width: pw, height: ph } = page.getSize();
      const pageNum = i + 1;

      // ── Highlights ──
      for (const hl of this.highlights) {
        if (hl.pageNum !== pageNum) continue;
        const c = this._hex2rgb(hl.color);
        for (const r of hl.rects) {
          page.drawRectangle({
            x: r.x * pw,
            y: ph - (r.y + r.h) * ph,
            width: r.w * pw,
            height: r.h * ph,
            color: rgb(c[0] / 255, c[1] / 255, c[2] / 255),
            opacity: 0.35,
          });
        }
      }

      // ── Drawings ──
      const pageEl = this.engine._pageEls[i];
      if (pageEl) {
        const pTop = pageEl.offsetTop;
        const pLeft = pageEl.offsetLeft;
        const pW = pageEl.clientWidth;
        const pH_el = pageEl.clientHeight;

        for (const d of this.drawings) {
          const c = this._hex2rgb(d.color);
          for (let j = 1; j < d.points.length; j++) {
            const p1 = d.points[j - 1];
            const p2 = d.points[j];

            // Check if segment is on this page
            if (p1.y >= pTop && p1.y <= pTop + pH_el &&
                p1.x >= pLeft && p1.x <= pLeft + pW) {
              const nx1 = (p1.x - pLeft) / pW;
              const ny1 = (p1.y - pTop) / pH_el;
              const nx2 = Math.max(0, Math.min(1, (p2.x - pLeft) / pW));
              const ny2 = Math.max(0, Math.min(1, (p2.y - pTop) / pH_el));

              page.drawLine({
                start: { x: nx1 * pw, y: ph - ny1 * ph },
                end: { x: nx2 * pw, y: ph - ny2 * ph },
                thickness: d.strokeWidth * 0.75,
                color: rgb(c[0] / 255, c[1] / 255, c[2] / 255),
              });
            }
          }
        }
      }

      // ── Text boxes ──
      for (const tb of this.textBoxes) {
        if (tb.pageNum !== pageNum || !tb.text) continue;
        const lines = tb.text.split('\n');
        let yOff = 0;
        for (const line of lines) {
          page.drawText(line, {
            x: tb.nx * pw + 4,
            y: ph - (tb.ny * ph + 14 + yOff),
            size: 12,
            font,
            color: rgb(0, 0, 0),
          });
          yOff += 15;
        }
      }
    }

    const bytes = await pdfDoc.save();
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const baseName = (filename || 'document').replace(/\.pdf$/i, '');
    a.href = url;
    a.download = baseName + '_edit.pdf';
    a.click();
    URL.revokeObjectURL(url);
    this._toastFn?.(`Saved as ${a.download}`);
  }

  /* ══════════════════════════════════════════════════════════
     STORAGE — autosave / load
     ══════════════════════════════════════════════════════════ */
  initDoc(docId) {
    this._docId = docId;
    this._loadAnnotations();
  }

  _scheduleAutosave() {
    clearTimeout(this._autosaveTimer);
    this._autosaveTimer = setTimeout(() => this._save(), 1500);
  }

  async _save() {
    if (!this._docId) return;
    const key = `pdfb_${this._docId}`;
    const data = {
      drawings: this.drawings.map(d => ({ ...d, _el: undefined })),
      highlights: this.highlights.map(h => ({ ...h })),
      textBoxes: this.textBoxes.map(t => ({ ...t, _el: undefined })),
    };
    try { await chrome.storage.local.set({ [key]: JSON.stringify(data) }); }
    catch { try { localStorage.setItem(key, JSON.stringify(data)); } catch {} }
  }

  async _loadAnnotations() {
    if (!this._docId) return;
    const key = `pdfb_${this._docId}`;
    let raw = null;
    try {
      const r = await chrome.storage.local.get(key);
      raw = r[key];
    } catch {
      try { raw = localStorage.getItem(key); } catch {}
    }
    if (!raw) return;
    try {
      const data = JSON.parse(raw);
      this.drawings = data.drawings || [];
      this.highlights = data.highlights || [];
      this.textBoxes = data.textBoxes || [];
      this._redrawCanvas();
      // Re-render page annotations for already-rendered pages
      for (const [num] of this.engine.pages) {
        this._rerenderPage(num);
      }
    } catch {}
  }

  forceSave() { this._save(); }

  /* ══════════════════════════════════════════════════════════
     HELPERS
     ══════════════════════════════════════════════════════════ */
  _genId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  _hex2rgb(hex) {
    hex = hex.replace('#', '');
    return [
      parseInt(hex.substring(0, 2), 16),
      parseInt(hex.substring(2, 4), 16),
      parseInt(hex.substring(4, 6), 16),
    ];
  }
}

window.AnnotationManager = AnnotationManager;
