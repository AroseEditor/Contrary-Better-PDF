'use strict';

/* ═══════════════════════════════════════════════════════════════
   Viewer — main orchestrator
   Initializes modules, keyboard shortcuts, PDF loading.
   ═══════════════════════════════════════════════════════════════ */

(function () {

  if (typeof pdfjsLib !== 'undefined') {
    pdfjsLib.GlobalWorkerOptions.workerSrc = '../lib/pdf.worker.min.js';
  }

  const viewerEl = document.getElementById('viewer');
  const wrapEl = document.getElementById('viewer-wrap');

  const engine = new PdfEngine(viewerEl, wrapEl);
  const annotations = new AnnotationManager(engine);
  const ui = new UI(engine, annotations);
  ui.init();

  /* ── Load PDF from URL parameter ─────────────────────────── */
  async function loadFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const fileUrl = params.get('file');

    if (!fileUrl) {
      ui.showEmptyState();
      ui.showLoading(false);
      return;
    }

    ui.showLoading(true);

    try {
      const filename = decodeURIComponent(fileUrl).split('/').pop().split('?')[0] || 'document.pdf';
      document.title = 'Contrary PDF — ' + filename;
      ui._filename = filename;

      // Fetch raw bytes for pdf-lib save later
      const response = await fetch(fileUrl);
      const arrayBuf = await response.arrayBuffer();
      const pdfBytes = new Uint8Array(arrayBuf);

      await engine.loadDocument(pdfBytes);
      annotations.setPdfBytes(pdfBytes);

      const docId = await hashString(fileUrl);
      annotations.initDoc(docId);

      ui.showLoading(false);
    } catch (err) {
      console.error('[Viewer] Failed to load PDF:', err);
      ui.showLoading(false);
      ui.toast('Failed to load PDF. ' + (err.message || ''), 5000);
      ui.showEmptyState();
    }
  }

  loadFromUrl();

  /* ── Keyboard Shortcuts ──────────────────────────────────── */
  document.addEventListener('keydown', (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const tag = document.activeElement?.tagName;
    const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable;

    // Global shortcuts
    if (ctrl && key === 'f') { e.preventDefault(); ui.toggleSearch(); return; }
    if (e.key === 'Escape') { ui.closeSearch(); return; }

    if (isInput) return;

    if (ctrl) {
      switch (key) {
        case 'o': e.preventDefault(); document.getElementById('file-picker').click(); break;
        case 'b': e.preventDefault(); ui.toggleLeftSidebar(); break;
        case 'g': e.preventDefault(); document.getElementById('page-input').focus(); break;
        case 'p': e.preventDefault(); window.print(); break;
        case 's': e.preventDefault(); annotations.savePdf(ui._filename); break;
        case 'z': e.preventDefault(); e.shiftKey ? annotations.redo() : annotations.undo(); break;
        case 'y': e.preventDefault(); annotations.redo(); break;
        case '=': case '+': e.preventDefault(); engine.zoomIn(); break;
        case '-': e.preventDefault(); engine.zoomOut(); break;
        case '0': e.preventDefault(); engine.resetZoom(); break;
      }
      return;
    }

    // Tool shortcuts (only when not in input)
    switch (key) {
      case 'v': ui.selectMode('select'); break;
      case 'h': ui.selectMode('highlight'); break;
      case 'd': ui.selectMode('draw'); break;
      case 't': ui.selectMode('textbox'); break;
      case 'e': ui.selectMode('eraser'); break;
      case 'pageup': e.preventDefault(); engine.prevPage(); break;
      case 'pagedown': e.preventDefault(); engine.nextPage(); break;
      case 'home': e.preventDefault(); engine.goToPage(1); break;
      case 'end': e.preventDefault(); engine.goToPage(engine.totalPages); break;
    }
  });

  // Ctrl+scroll zoom
  wrapEl.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      e.deltaY < 0 ? engine.zoomIn() : engine.zoomOut();
    }
  }, { passive: false });

  async function hashString(str) {
    const data = new TextEncoder().encode(str);
    const buf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  }

  // Save annotations on page close
  window.addEventListener('beforeunload', () => annotations.forceSave());

})();
