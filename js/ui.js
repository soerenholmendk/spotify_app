// UI helpers. All Spotify text is inserted with textContent (never innerHTML).

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** el('div', {class:'x', onclick: fn}, child1, 'text', ...) */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (typeof value === 'boolean' || typeof value === 'number') {
      if (key in node) node[key] = value;
      else node.setAttribute(key, String(value));
    } else node.setAttribute(key, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function fmtMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function fmtLong(ms) {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

export function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString();
}

/** Picks the smallest image that is at least minSize px wide (images come largest-first). */
export function pickImage(images, minSize = 64) {
  if (!images?.length) return null;
  const sorted = [...images].sort((a, b) => (a.width || 0) - (b.width || 0));
  return (sorted.find((i) => (i.width || 0) >= minSize) || sorted[sorted.length - 1]).url;
}

export function errorMessage(e) {
  if (!e) return 'Unknown error';
  return e.message || String(e);
}

// ---------------------------------------------------------------- toasts

let lastToast = { text: '', at: 0 };

export function toast(text, type = 'info', ms = 6000) {
  // Suppress identical messages repeated within a few seconds (e.g. from polling).
  if (text === lastToast.text && Date.now() - lastToast.at < 8000) return;
  lastToast = { text, at: Date.now() };
  const node = el('div', { class: `toast toast-${type}`, role: type === 'error' ? 'alert' : 'status' }, text);
  const close = el('button', { class: 'toast-close', 'aria-label': 'Close', onclick: () => node.remove() }, '×');
  node.append(close);
  $('#toasts').append(node);
  setTimeout(() => node.remove(), ms);
}

// ---------------------------------------------------------------- dialogs

/**
 * Generic modal. fields: [{name, label, type:'text'|'checkbox'|'select'|'textarea', value, options:[{value,label}]}]
 * Resolves with an object of field values, or null when cancelled.
 */
export function dialog({ title, message, fields = [], okLabel = 'OK', danger = false }) {
  return new Promise((resolve) => {
    const inputs = {};
    const body = el('div', { class: 'dialog-body' });
    if (message) {
      for (const para of [].concat(message)) body.append(el('p', {}, para));
    }
    for (const f of fields) {
      const id = `dlg-${f.name}`;
      let input;
      if (f.type === 'checkbox') {
        input = el('input', { type: 'checkbox', id, checked: !!f.value });
        body.append(el('label', { class: 'check', for: id }, input, ' ', f.label));
      } else {
        if (f.type === 'select') {
          input = el('select', { id }, (f.options || []).map((o) => el('option', { value: o.value }, o.label)));
          if (f.value !== undefined) input.value = f.value;
        } else if (f.type === 'textarea') {
          input = el('textarea', { id, rows: 2 });
          input.value = f.value || '';
        } else {
          input = el('input', { type: 'text', id, autocomplete: 'off' });
          input.value = f.value || '';
        }
        body.append(el('label', { class: 'field', for: id }, f.label), input);
        if (f.onchange) input.addEventListener('change', () => f.onchange(input.value, inputs));
      }
      inputs[f.name] = input;
    }

    const dlg = el('dialog', { class: 'dialog' });
    const finish = (ok) => {
      if (ok) {
        const values = {};
        for (const f of fields) {
          const input = inputs[f.name];
          values[f.name] = f.type === 'checkbox' ? input.checked : input.value.trim();
          if (f.required && !values[f.name]) {
            input.focus();
            input.classList.add('invalid');
            return;
          }
        }
        resolve(values);
      } else {
        resolve(null);
      }
      dlg.close();
      dlg.remove();
    };
    const okBtn = el('button', { class: danger ? 'btn btn-danger' : 'btn btn-primary', onclick: () => finish(true) }, okLabel);
    dlg.append(
      el('h3', {}, title),
      body,
      el('div', { class: 'dialog-actions' },
        el('button', { class: 'btn', onclick: () => finish(false) }, 'Cancel'),
        okBtn),
    );
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); });
    dlg.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); finish(true); }
    });
    document.body.append(dlg);
    dlg.showModal();
    const first = Object.values(inputs).find((i) => i.type !== 'checkbox');
    (first || okBtn).focus();
  });
}

export async function confirmDialog(title, message, okLabel = 'OK', danger = false) {
  return (await dialog({ title, message, okLabel, danger })) !== null;
}

// ---------------------------------------------------------------- busy overlay

/**
 * Runs a long operation with a progress overlay and a Cancel button.
 * task(update, signal) – call update(text, done, total) to report progress.
 */
export async function withBusy(title, task) {
  const controller = new AbortController();
  const text = el('div', { class: 'busy-text' }, 'Working…');
  const bar = el('progress', { max: 1, value: 0 });
  const cancel = el('button', { class: 'btn', onclick: () => { controller.abort(); cancel.disabled = true; cancel.textContent = 'Stopping…'; } }, 'Cancel');
  const overlay = el('div', { class: 'busy' }, el('div', { class: 'busy-box' }, el('h3', {}, title), text, bar, cancel));
  document.body.append(overlay);
  const update = (msg, done, total) => {
    text.textContent = msg;
    if (total) { bar.max = total; bar.value = done; } else bar.removeAttribute('value');
  };
  try {
    return await task(update, controller.signal);
  } finally {
    overlay.remove();
  }
}

export function chunk(array, size) {
  const out = [];
  for (let i = 0; i < array.length; i += size) out.push(array.slice(i, i + size));
  return out;
}
