'use strict';

/* ═══════════════════════════════════════════════════════════════
   UI — toolbar, sidebars, search, theme, AI panel management
   Rewritten for new tool system (Select/Highlight/Draw/TextBox/Eraser)
   ═══════════════════════════════════════════════════════════════ */

class UI {
  constructor(engine, annotations) {
    this.engine = engine;
    this.annotations = annotations;
    this._searchMatches = [];
    this._searchIndex = -1;
    this._theme = 'dark';
    this._toastTimeout = null;
    this._filename = 'document';

    // DOM refs
    this.$ = {
      toolbar: document.getElementById('toolbar'),
      main: document.getElementById('main'),
      sidebarLeft: document.getElementById('sidebar-left'),
      sidebarRight: document.getElementById('sidebar-right'),
      thumbList: document.getElementById('thumb-list'),
      outlineTree: document.getElementById('outline-tree'),
      viewer: document.getElementById('viewer'),
      viewerWrap: document.getElementById('viewer-wrap'),
      pageInput: document.getElementById('page-input'),
      pageTotal: document.getElementById('page-total'),
      zoomDisplay: document.getElementById('zoom-display'),
      searchBar: document.getElementById('search-bar'),
      searchInput: document.getElementById('search-input'),
      searchCount: document.getElementById('search-count'),
      filePicker: document.getElementById('file-picker'),
      loading: document.getElementById('loading'),
      toast: document.getElementById('toast'),
      aiBody: document.getElementById('ai-body'),
      aiActions: document.getElementById('ai-actions'),
      aiChat: document.getElementById('ai-chat'),
      aiMessages: document.getElementById('ai-messages'),
      aiInput: document.getElementById('ai-input'),
    };
  }

  /* ── Initialize all UI bindings ─────────────────────────── */
  init() {
    this._bindToolbar();
    this._bindTools();
    this._bindSidebar();
    this._bindSearch();
    this._bindAIPanel();
    this._bindDragDrop();
    this._loadTheme();

    // Pass toast function to annotations
    this.annotations.setToast((msg) => this.toast(msg));

    // Engine events
    this.engine.on('loaded', () => this._onDocLoaded());
    this.engine.on('pagechange', (e) => this._onPageChange(e));
    this.engine.on('zoomchange', (e) => this._onZoomChange(e));
    this.engine.on('viewmodechange', (e) => this._onViewModeChange(e));
  }

  /* ═══════════════════ TOOLBAR ═══════════════════ */
  _bindToolbar() {
    const btn = (id) => document.getElementById(id);

    btn('btn-sidebar').addEventListener('click', () => this.toggleLeftSidebar());
    btn('btn-open').addEventListener('click', () => this.$.filePicker.click());
    btn('btn-zoom-out').addEventListener('click', () => this.engine.zoomOut());
    btn('btn-zoom-in').addEventListener('click', () => this.engine.zoomIn());
    btn('zoom-display').addEventListener('click', () => this.engine.resetZoom());
    btn('btn-prev-page').addEventListener('click', () => this.engine.prevPage());
    btn('btn-next-page').addEventListener('click', () => this.engine.nextPage());
    btn('btn-search').addEventListener('click', () => this.toggleSearch());
    btn('btn-undo').addEventListener('click', () => this.annotations.undo());
    btn('btn-redo').addEventListener('click', () => this.annotations.redo());
    btn('btn-theme').addEventListener('click', () => this.toggleTheme());
    btn('btn-ai').addEventListener('click', () => this.toggleRightSidebar());
    btn('btn-save-pdf').addEventListener('click', () => this.annotations.savePdf(this._filename));
    btn('btn-print').addEventListener('click', () => window.print());

    // Page input
    this.$.pageInput.addEventListener('change', () => {
      const num = parseInt(this.$.pageInput.value, 10);
      if (num >= 1 && num <= this.engine.totalPages) {
        this.engine.goToPage(num);
      }
    });
    this.$.pageInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') e.target.blur();
    });

    // File picker
    this.$.filePicker.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) this._onFileSelected(file);
    });
  }

  /* ═══════════════════ TOOL BUTTONS ═══════════════════ */
  _bindTools() {
    // Tool mode buttons
    document.querySelectorAll('.tool-btn[data-mode]').forEach(btn => {
      btn.addEventListener('click', () => this.selectMode(btn.dataset.mode));
    });

    // Color presets
    document.querySelectorAll('.color-dot').forEach(dot => {
      dot.addEventListener('click', () => {
        document.querySelectorAll('.color-dot').forEach(d => d.classList.remove('active'));
        dot.classList.add('active');
        const color = dot.dataset.color;
        this.annotations.drawColor = color;
        this.annotations.highlightColor = color;
      });
    });

    // Stroke width
    document.getElementById('tool-stroke').addEventListener('change', (e) => {
      this.annotations.strokeWidth = parseInt(e.target.value, 10) || 3;
    });
  }

  selectMode(mode) {
    document.querySelectorAll('.tool-btn[data-mode]').forEach(b => {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    this.annotations.setMode(mode);

    // Show hint
    const hints = {
      select: 'Select mode — click and drag to select text',
      highlight: 'Highlight mode — select text to highlight it',
      draw: 'Draw mode — freehand draw with your cursor',
      textbox: 'Text Box mode — drag to create a text box',
      eraser: 'Eraser mode — click on annotations to remove them',
    };
    this.toast(hints[mode] || '');
  }

  /* ═══════════════════ SIDEBAR ═══════════════════ */
  _bindSidebar() {
    document.querySelectorAll('.stab').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.stab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.sidebar-panel').forEach(p => p.classList.remove('active'));
        tab.classList.add('active');
        document.getElementById('panel-' + tab.dataset.panel).classList.add('active');
      });
    });

    document.getElementById('btn-close-ai')?.addEventListener('click', () => {
      this.$.sidebarRight.classList.add('hidden');
      document.getElementById('btn-ai').classList.remove('active');
    });
  }

  toggleLeftSidebar() {
    this.$.sidebarLeft.classList.toggle('collapsed');
    document.getElementById('btn-sidebar').classList.toggle('active');
  }

  toggleRightSidebar() {
    this.$.sidebarRight.classList.toggle('hidden');
    document.getElementById('btn-ai').classList.toggle('active');
  }

  /* ═══════════════════ SEARCH ═══════════════════ */
  _bindSearch() {
    document.getElementById('btn-search-close').addEventListener('click', () => this.closeSearch());
    document.getElementById('btn-search-prev').addEventListener('click', () => this._searchNav(-1));
    document.getElementById('btn-search-next').addEventListener('click', () => this._searchNav(1));

    this.$.searchInput.addEventListener('input', () => {
      clearTimeout(this._searchDebounce);
      this._searchDebounce = setTimeout(() => this._performSearch(), 300);
    });
    this.$.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.shiftKey ? this._searchNav(-1) : this._searchNav(1);
      }
      if (e.key === 'Escape') this.closeSearch();
    });
  }

  toggleSearch() {
    const hidden = this.$.searchBar.classList.toggle('hidden');
    if (!hidden) {
      this.$.searchInput.focus();
      this.$.searchInput.select();
    } else {
      this._clearSearchHighlights();
    }
  }

  closeSearch() {
    this.$.searchBar.classList.add('hidden');
    this._clearSearchHighlights();
    this.$.searchInput.value = '';
    this.$.searchCount.textContent = '';
  }

  async _performSearch() {
    const query = this.$.searchInput.value.trim().toLowerCase();
    this._clearSearchHighlights();
    this._searchMatches = [];
    this._searchIndex = -1;

    if (!query || !this.engine.pdfDoc) {
      this.$.searchCount.textContent = '';
      return;
    }

    for (let i = 1; i <= this.engine.totalPages; i++) {
      const text = await this.engine.getPageText(i);
      const lower = text.toLowerCase();
      let idx = 0;
      while ((idx = lower.indexOf(query, idx)) !== -1) {
        this._searchMatches.push({ page: i, index: idx, length: query.length });
        idx += query.length;
      }
    }

    if (this._searchMatches.length > 0) {
      this.$.searchCount.textContent = `${this._searchMatches.length} found`;
      this._searchIndex = 0;
      this._highlightCurrentMatch();
    } else {
      this.$.searchCount.textContent = 'No results';
    }
  }

  _searchNav(dir) {
    if (this._searchMatches.length === 0) return;
    this._searchIndex = (this._searchIndex + dir + this._searchMatches.length) % this._searchMatches.length;
    this._highlightCurrentMatch();
  }

  _highlightCurrentMatch() {
    const match = this._searchMatches[this._searchIndex];
    if (!match) return;
    this.$.searchCount.textContent = `${this._searchIndex + 1} / ${this._searchMatches.length}`;
    this.engine.goToPage(match.page);

    const info = this.engine.getPageInfo(match.page);
    if (info?.textDiv) {
      this._clearSearchHighlights();
      const query = this.$.searchInput.value.trim().toLowerCase();
      info.textDiv.querySelectorAll('span').forEach(span => {
        if (span.textContent.toLowerCase().includes(query)) {
          span.classList.add('search-highlight');
        }
      });
    }
  }

  _clearSearchHighlights() {
    document.querySelectorAll('.search-highlight').forEach(el => el.classList.remove('search-highlight'));
  }

  /* ═══════════════════ THUMBNAILS ═══════════════════ */
  async buildThumbnails() {
    this.$.thumbList.innerHTML = '';
    const batch = 5;
    for (let b = 0; b < this.engine.totalPages; b += batch) {
      const promises = [];
      for (let i = b; i < Math.min(b + batch, this.engine.totalPages); i++) {
        const num = i + 1;
        const item = document.createElement('div');
        item.className = 'thumb-item' + (num === 1 ? ' active' : '');
        item.dataset.page = num;

        const canvas = document.createElement('canvas');
        const label = document.createElement('span');
        label.className = 'thumb-label';
        label.textContent = num;

        item.appendChild(canvas);
        item.appendChild(label);
        this.$.thumbList.appendChild(item);

        item.addEventListener('click', () => {
          this.engine.goToPage(num);
          this._setActiveThumbnail(num);
        });

        promises.push(this.engine.renderThumbnail(num, canvas));
      }
      await Promise.all(promises);
    }
  }

  _setActiveThumbnail(num) {
    this.$.thumbList.querySelectorAll('.thumb-item').forEach(el => {
      el.classList.toggle('active', +el.dataset.page === num);
    });
  }

  /* ═══════════════════ OUTLINE ═══════════════════ */
  async buildOutline() {
    const outline = await this.engine.getOutline();
    this.$.outlineTree.innerHTML = '';

    if (!outline || outline.length === 0) {
      this.$.outlineTree.innerHTML = '<p style="padding:12px;color:var(--text-3);font-size:13px;">No bookmarks in this document.</p>';
      return;
    }

    const buildItems = (items, container, depth = 0) => {
      for (const item of items) {
        const btn = document.createElement('button');
        btn.className = 'outline-item';
        btn.style.paddingLeft = (8 + depth * 16) + 'px';
        btn.textContent = item.title;
        btn.addEventListener('click', async () => {
          const page = await this.engine.getDestinationPage(item.dest);
          this.engine.goToPage(page);
        });
        container.appendChild(btn);

        if (item.items && item.items.length > 0) {
          buildItems(item.items, container, depth + 1);
        }
      }
    };

    buildItems(outline, this.$.outlineTree);
  }

  /* ═══════════════════ AI PANEL ═══════════════════ */
  _bindAIPanel() {
    this.$.aiActions.querySelectorAll('.ai-action-btn').forEach(btn => {
      btn.addEventListener('click', () => this._handleAIAction(btn.dataset.action));
    });

    document.getElementById('btn-ai-send')?.addEventListener('click', () => this._sendAIQuestion());
    this.$.aiInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this._sendAIQuestion();
      }
    });
  }

  async _handleAIAction(action) {
    this.$.aiActions.classList.add('hidden');
    this.$.aiChat.classList.remove('hidden');

    if (action === 'summarize') {
      this._addAIMessage('user', 'Summarize this document');
      this._addAIMessage('assistant', '⏳ Analyzing…');
      const text = await this.engine.getAllText();
      this._replaceLastAI(this._mockSummary(text));
    } else if (action === 'explain') {
      const sel = window.getSelection()?.toString() || '';
      if (sel) {
        this._addAIMessage('user', `Explain: "${sel.slice(0, 200)}"`);
        this._addAIMessage('assistant', '⏳ Thinking…');
        this._replaceLastAI(this._mockExplain(sel));
      } else {
        this._addAIMessage('assistant', 'Select text first, then click "Explain Selection".');
      }
    } else if (action === 'ask') {
      this._addAIMessage('assistant', 'Ask me anything about this document!');
    }
  }

  _sendAIQuestion() {
    const q = this.$.aiInput.value.trim();
    if (!q) return;
    this.$.aiActions.classList.add('hidden');
    this.$.aiChat.classList.remove('hidden');
    this._addAIMessage('user', q);
    this.$.aiInput.value = '';
    this._addAIMessage('assistant', '⏳ Thinking…');
    setTimeout(async () => {
      const text = await this.engine.getAllText();
      this._replaceLastAI(this._mockAnswer(q, text));
    }, 600);
  }

  _addAIMessage(role, text) {
    const div = document.createElement('div');
    div.className = `ai-msg ${role}`;
    div.textContent = text;
    this.$.aiMessages.appendChild(div);
    this.$.aiMessages.scrollTop = this.$.aiMessages.scrollHeight;
  }

  _replaceLastAI(text) {
    const msgs = this.$.aiMessages.querySelectorAll('.ai-msg.assistant');
    if (msgs.length) msgs[msgs.length - 1].textContent = text;
  }

  _mockSummary(text) {
    const words = text.split(/\s+/).length;
    const sentences = text.split(/[.!?]+/).filter(s => s.trim()).slice(0, 5);
    return `📄 Summary\n\n${this.engine.totalPages} pages, ~${words} words.\n\nKey points:\n` +
      sentences.map((s, i) => `${i + 1}. ${s.trim().slice(0, 120)}`).join('\n') +
      '\n\n💡 Connect an AI API for deeper analysis.';
  }

  _mockExplain(sel) {
    return `💡 The selected text (${sel.split(/\s+/).length} words): "${sel.slice(0, 150)}"\n\nConnect an AI service for detailed explanation.`;
  }

  _mockAnswer(q, text) {
    const kw = q.toLowerCase().split(/\s+/).filter(w => w.length > 3);
    const relevant = text.split(/[.!?]+/).filter(s => kw.some(k => s.toLowerCase().includes(k))).slice(0, 3);
    if (relevant.length) {
      return `Based on the document:\n\n` + relevant.map(s => `• ${s.trim().slice(0, 150)}`).join('\n') + '\n\n💡 Basic text search. Connect AI for deeper analysis.';
    }
    return `Couldn't find info about "${q}". Try different keywords.`;
  }

  /* ═══════════════════ DRAG & DROP ═══════════════════ */
  _bindDragDrop() {
    const wrap = this.$.viewerWrap;
    let dragCount = 0;
    wrap.addEventListener('dragenter', (e) => { e.preventDefault(); dragCount++; wrap.classList.add('drag-over'); });
    wrap.addEventListener('dragleave', () => { dragCount--; if (dragCount <= 0) { wrap.classList.remove('drag-over'); dragCount = 0; } });
    wrap.addEventListener('dragover', (e) => e.preventDefault());
    wrap.addEventListener('drop', (e) => {
      e.preventDefault(); wrap.classList.remove('drag-over'); dragCount = 0;
      const file = e.dataTransfer?.files?.[0];
      if (file && file.type === 'application/pdf') this._onFileSelected(file);
    });
  }

  /* ═══════════════════ FILE HANDLING ═══════════════════ */
  _onFileSelected(file) {
    this._filename = file.name;
    const reader = new FileReader();
    reader.onload = async (e) => {
      const data = new Uint8Array(e.target.result);
      document.title = 'Contrary PDF — ' + file.name;
      this.showLoading(true);
      try {
        await this.engine.loadDocument(data);
        this.annotations.setPdfBytes(data);
        const docId = await this._hash(file.name + file.size);
        this.annotations.initDoc(docId);
      } catch (err) {
        this.toast('Failed to load PDF: ' + err.message);
        console.error(err);
      }
      this.showLoading(false);
    };
    reader.readAsArrayBuffer(file);
  }

  /* ═══════════════════ THEME ═══════════════════ */
  toggleTheme() {
    this._theme = this._theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = this._theme;
    this._saveTheme();

    const svg = document.getElementById('btn-theme').querySelector('svg');
    if (this._theme === 'light') {
      svg.innerHTML = '<circle cx="12" cy="12" r="5" stroke="currentColor" stroke-width="2" fill="none"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>';
    } else {
      svg.innerHTML = '<path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>';
    }
  }

  _loadTheme() {
    try {
      chrome.storage.local.get('pdfbetter_theme', (r) => {
        if (r.pdfbetter_theme) { this._theme = r.pdfbetter_theme; document.documentElement.dataset.theme = this._theme; }
      });
    } catch {
      const s = localStorage.getItem('pdfbetter_theme');
      if (s) { this._theme = s; document.documentElement.dataset.theme = this._theme; }
    }
  }

  _saveTheme() {
    try { chrome.storage.local.set({ 'pdfbetter_theme': this._theme }); }
    catch { localStorage.setItem('pdfbetter_theme', this._theme); }
  }

  /* ═══════════════════ ENGINE EVENTS ═══════════════════ */
  _onDocLoaded() {
    this.$.pageTotal.textContent = `/ ${this.engine.totalPages}`;
    this.$.pageInput.max = this.engine.totalPages;
    this.$.pageInput.value = 1;
    this._onZoomChange({ zoom: this.engine.zoom });
    this.buildThumbnails();
    this.buildOutline();
    this.$.viewer.querySelectorAll('.empty-state').forEach(el => el.remove());
  }

  _onPageChange({ page }) {
    this.$.pageInput.value = page;
    this._setActiveThumbnail(page);
  }

  _onZoomChange({ zoom }) {
    this.$.zoomDisplay.textContent = Math.round(zoom * 100) + '%';
  }

  _onViewModeChange({ mode }) {
    //
  }

  /* ═══════════════════ UTILITY ═══════════════════ */
  showLoading(on) { this.$.loading.classList.toggle('hidden', !on); }

  toast(msg, duration = 2500) {
    clearTimeout(this._toastTimeout);
    this.$.toast.textContent = msg;
    this.$.toast.classList.remove('hidden');
    requestAnimationFrame(() => this.$.toast.classList.add('show'));
    this._toastTimeout = setTimeout(() => {
      this.$.toast.classList.remove('show');
      setTimeout(() => this.$.toast.classList.add('hidden'), 300);
    }, duration);
  }

  showEmptyState() {
    this.$.viewer.innerHTML = `
      <div class="empty-state">
        <svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" stroke="currentColor" stroke-width="1.5" fill="none"/><path d="M14 2v6h6" stroke="currentColor" stroke-width="1.5" fill="none"/></svg>
        <p>Open a PDF to get started</p>
        <span class="hint">Drag & drop, press Ctrl+O, or click the folder icon</span>
      </div>
    `;
  }

  async _hash(str) {
    const data = new TextEncoder().encode(str);
    const hash = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  }
}

window.UI = UI;
