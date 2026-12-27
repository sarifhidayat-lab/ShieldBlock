(() => {
  if (window.__SB_PICKER_ACTIVE__) return;
  window.__SB_PICKER_ACTIVE__ = true;

  const HOSTNAME = location.hostname.toLowerCase().replace(/^www\./, '');
  const HOST_ID = 'sb-picker-host';

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      .highlight {
        position: fixed;
        pointer-events: none;
        background: rgba(239, 68, 68, 0.22);
        border: 2px solid #ef4444;
        border-radius: 3px;
        box-sizing: border-box;
        transition: all 40ms ease;
        display: none;
      }
      .bar {
        position: fixed;
        bottom: 18px;
        left: 50%;
        transform: translateX(-50%);
        pointer-events: auto;
        background: #111827;
        color: #f9fafb;
        border: 1px solid #374151;
        border-radius: 10px;
        padding: 10px 14px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
        font: 12px/1.4 system-ui, -apple-system, sans-serif;
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 340px;
        max-width: 520px;
      }
      .row { display: flex; align-items: center; gap: 8px; }
      .title { font-weight: 600; color: #93c5fd; flex: 1; }
      .meta { color: #9ca3af; font-size: 11px; }
      input {
        flex: 1;
        background: #1f2937;
        color: #f9fafb;
        border: 1px solid #4b5563;
        border-radius: 6px;
        padding: 6px 8px;
        font-family: ui-monospace, SFMono-Regular, monospace;
        font-size: 12px;
      }
      button {
        border: none;
        border-radius: 6px;
        padding: 6px 10px;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
      }
      .btn-primary { background: #ef4444; color: #fff; }
      .btn-primary:hover { background: #dc2626; }
      .btn-secondary { background: #374151; color: #f3f4f6; }
      .btn-secondary:hover { background: #4b5563; }
    </style>
    <div class="highlight" id="hl"></div>
    <div class="bar" id="bar">
      <div class="row">
        <span class="title">ShieldBlock Element Picker</span>
        <span class="meta" id="match-info">Click an ad element (↑/↓ adjust, Esc cancel)</span>
      </div>
      <div class="row">
        <input id="sel-input" type="text" placeholder="Hover & click an element..." />
      </div>
      <div class="row">
        <button id="preview-btn" class="btn-secondary" type="button">Preview Hide</button>
        <button id="save-btn" class="btn-primary" type="button">Block & Save (uBO)</button>
        <button id="cancel-btn" class="btn-secondary" type="button">Cancel</button>
      </div>
    </div>
  `;

  const hl = shadow.getElementById('hl');
  const bar = shadow.getElementById('bar');
  const selInput = shadow.getElementById('sel-input');
  const matchInfo = shadow.getElementById('match-info');
  const previewBtn = shadow.getElementById('preview-btn');
  const saveBtn = shadow.getElementById('save-btn');
  const cancelBtn = shadow.getElementById('cancel-btn');

  let hoveredEl = null;
  let lockedEl = null;
  let previewStyle = null;

  function cssEscape(str) {
    return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(str) : str.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  }

  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id && /^[a-zA-Z_-][\w-]*$/.test(el.id)) {
      return `#${cssEscape(el.id)}`;
    }
    const tag = el.tagName.toLowerCase();
    const classes = [...el.classList]
      .filter((c) => c && c.length <= 40 && !/^\d/.test(c))
      .slice(0, 2);
    if (classes.length) {
      const sel = `${tag}.${classes.map(cssEscape).join('.')}`;
      if (document.querySelectorAll(sel).length <= 15) return sel;
    }
    const parent = el.parentElement;
    if (parent && parent !== document.body && parent !== document.documentElement) {
      const pSel = parent.id ? `#${cssEscape(parent.id)}` : parent.tagName.toLowerCase();
      const idx = [...parent.children].indexOf(el) + 1;
      return `${pSel} > ${tag}:nth-child(${idx})`;
    }
    return tag;
  }

  function highlightElement(el) {
    if (!el || el.nodeType !== 1) {
      hl.style.display = 'none';
      return;
    }
    const r = el.getBoundingClientRect();
    hl.style.display = 'block';
    hl.style.left = `${r.left}px`;
    hl.style.top = `${r.top}px`;
    hl.style.width = `${r.width}px`;
    hl.style.height = `${r.height}px`;
  }

  function updateMatchInfo(selector) {
    if (!selector) {
      matchInfo.textContent = 'Enter or pick a CSS selector';
      return;
    }
    try {
      const count = document.querySelectorAll(selector).length;
      matchInfo.textContent = `Matches ${count} element${count === 1 ? '' : 's'} on ${HOSTNAME}`;
    } catch {
      matchInfo.textContent = 'Invalid CSS selector';
    }
  }

  function clearPreview() {
    if (previewStyle) {
      previewStyle.remove();
      previewStyle = null;
    }
    previewBtn.textContent = 'Preview Hide';
  }

  function cleanup() {
    clearPreview();
    document.removeEventListener('mousemove', onMouseMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    host.remove();
    window.__SB_PICKER_ACTIVE__ = false;
  }

  function onMouseMove(e) {
    if (lockedEl) return;
    if (e.target === host || host.contains(e.target)) return;
    hoveredEl = e.target;
    highlightElement(hoveredEl);
    const sel = buildSelector(hoveredEl);
    selInput.value = sel;
    updateMatchInfo(sel);
  }

  function onClick(e) {
    if (e.target === host || host.contains(e.target) || e.composedPath().includes(bar)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    lockedEl = e.target;
    highlightElement(lockedEl);
    const sel = buildSelector(lockedEl);
    selInput.value = sel;
    updateMatchInfo(sel);
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      cleanup();
      return;
    }
    const base = lockedEl || hoveredEl;
    if (!base) return;
    if (e.key === 'ArrowUp' && base.parentElement && base.parentElement !== document.documentElement) {
      e.preventDefault();
      lockedEl = base.parentElement;
      highlightElement(lockedEl);
      const sel = buildSelector(lockedEl);
      selInput.value = sel;
      updateMatchInfo(sel);
    } else if (e.key === 'ArrowDown' && base.firstElementChild) {
      e.preventDefault();
      lockedEl = base.firstElementChild;
      highlightElement(lockedEl);
      const sel = buildSelector(lockedEl);
      selInput.value = sel;
      updateMatchInfo(sel);
    }
  }

  selInput.addEventListener('input', () => {
    clearPreview();
    updateMatchInfo(selInput.value.trim());
  });

  previewBtn.addEventListener('click', () => {
    const sel = selInput.value.trim();
    if (previewStyle) {
      clearPreview();
      return;
    }
    if (!sel) return;
    try {
      document.querySelectorAll(sel);
      previewStyle = document.createElement('style');
      previewStyle.textContent = `${sel} { display: none !important; }`;
      (document.head || document.documentElement).appendChild(previewStyle);
      previewBtn.textContent = 'Stop Preview';
    } catch {
      matchInfo.textContent = 'Invalid CSS selector';
    }
  });

  saveBtn.addEventListener('click', async () => {
    const sel = selInput.value.trim();
    if (!sel) return;
    try {
      document.querySelectorAll(sel);
    } catch {
      matchInfo.textContent = 'Invalid CSS selector';
      return;
    }

    const uboRule = HOSTNAME ? `${HOSTNAME}##${sel}` : `##${sel}`;
    const stored = await chrome.storage.local.get({
      customFiltersText: '',
      compiledCustomCosmetic: { generic: [], genericRemove: [], specific: {}, specificRemove: {}, exceptions: {} }
    });

    const lines = (stored.customFiltersText || '').split(/\r?\n/);
    if (!lines.includes(uboRule)) {
      lines.push(uboRule);
    }

    const cosmetic = stored.compiledCustomCosmetic || {
      generic: [], genericRemove: [], specific: {}, specificRemove: {}, exceptions: {}
    };
    if (HOSTNAME) {
      if (!cosmetic.specific[HOSTNAME]) cosmetic.specific[HOSTNAME] = [];
      if (!cosmetic.specific[HOSTNAME].includes(sel)) cosmetic.specific[HOSTNAME].push(sel);
    } else {
      if (!cosmetic.generic.includes(sel)) cosmetic.generic.push(sel);
    }

    await chrome.storage.local.set({
      customFiltersText: lines.join('\n'),
      compiledCustomCosmetic: cosmetic
    });

    cleanup();
  });

  cancelBtn.addEventListener('click', cleanup);

  document.addEventListener('mousemove', onMouseMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);
})();
