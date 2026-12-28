// Small UI helpers: element builder, toasts, dialogs.
export function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'text') e.textContent = v;
    else if (k === 'html') e.innerHTML = v;
    else if (v === true) e.setAttribute(k, '');
    else e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
}
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export function clearToasts() { const box = $('#toasts'); box.replaceChildren(); $('#status')?.classList.remove('toasting'); }
// One message at a time, shown in the status bar (never over the keys, pads or grid).
export function toast(msg, opts = {}) {
  const box = $('#toasts'), status = $('#status');
  box.replaceChildren();
  const t = el('div', { class: 'toast' + (opts.bad ? ' bad' : ''), title: msg }, el('span', { text: msg }));
  if (opts.action) t.append(el('button', { text: opts.action.label, onclick: () => { opts.action.run(); t.remove(); status.classList.remove('toasting'); } }));
  box.append(t); status.classList.add('toasting');
  setTimeout(() => { if (t.isConnected) { t.remove(); if (!box.children.length) status.classList.remove('toasting'); } }, opts.ms || (opts.bad ? 8000 : opts.action ? 7000 : 4000));
  return t;
}

let openCount = 0;
export const modalOpen = () => openCount > 0;
// dialog({title, body, buttons:[{label, primary, run}], wide}) -> {close, el, body}
export function dialog({ title, body, buttons = [], wide = false, onclose }) {
  const root = $('#modal-root'); clearToasts();
  const scrim = el('div', { class: 'scrim' });
  const dlg = el('div', { class: 'dlg' + (wide ? ' wide' : ''), role: 'dialog', 'aria-label': title, 'aria-modal': 'true' });
  const bodyEl = el('div', { class: 'body' }, body);
  const close = () => { scrim.remove(); openCount--; document.removeEventListener('keydown', onkey, true); onclose?.(); };
  const onkey = e => {
    if (!scrim.isConnected) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  };
  document.addEventListener('keydown', onkey, true);
  dlg.append(el('header', {}, el('h2', { text: title }), el('button', { class: 'x', 'aria-label': 'Close', title: 'Close (Esc)', onclick: close, text: '\u00d7' })), bodyEl);
  const foot = el('footer');
  for (const b of buttons) {
    const btn = el('button', { class: 'btn' + (b.primary ? ' primary' : ''), text: b.label, title: b.title || '', onclick: async () => {
      const r = await b.run?.(api); if (r !== false) close();
    } });
    if (b.id) btn.id = b.id;
    foot.append(btn);
  }
  if (buttons.length) dlg.append(foot);
  scrim.append(dlg); root.append(scrim); openCount++;
  scrim.addEventListener('mousedown', e => { if (e.target === scrim) close(); });
  const api = { close, el: dlg, body: bodyEl, foot };
  setTimeout(() => (dlg.querySelector('[autofocus]') || dlg.querySelector('input,select') || dlg.querySelector('footer .primary'))?.focus(), 30);
  return api;
}
export function confirmBox(title, message, yes = 'OK', no = 'Cancel', danger = false) {
  return new Promise(res => {
    let done = false;
    dialog({ title, body: el('p', { text: message }), onclose: () => { if (!done) res(false); },
      buttons: [{ label: no, run: () => { done = true; res(false); } }, { label: yes, primary: true, run: () => { done = true; res(true); } }] });
  });
}
export function promptBox(title, label, value, ok = 'OK', note) {
  return new Promise(res => {
    let done = false;
    const inp = el('input', { type: 'text', value, autofocus: true, spellcheck: 'false', style: 'flex:1' });
    const d = dialog({ title, body: [el('div', { class: 'field' }, el('label', { text: label }), inp), note ? el('p', { class: 'dim', text: note }) : null],
      onclose: () => { if (!done) res(null); },
      buttons: [{ label: 'Cancel', run: () => { done = true; res(null); } }, { label: ok, primary: true, run: () => { done = true; res(inp.value.trim()); } }] });
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { done = true; res(inp.value.trim()); d.close(); } });
    inp.select();
  });
}
// simple markdown for the help sheet: headings, bullets, tables, bold, code
export function md(text) {
  const out = el('div', { class: 'help' });
  const inline = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  let list = null, table = null;
  for (const line of text.split('\n')) {
    if (/^\|/.test(line)) {
      if (/^\|[-\s|]+\|?$/.test(line)) continue;
      if (!table) { table = el('table', { class: 'keys' }); out.append(table); }
      const cells = line.replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      table.append(el('tr', {}, cells.map(c => el('td', { html: inline(c) }))));
      continue;
    } else table = null;
    const li = /^[-*] (.*)/.exec(line);
    if (li) { if (!list) { list = el('ul'); out.append(list); } list.append(el('li', { html: inline(li[1]) })); continue; } else list = null;
    const h = /^(#{1,3}) (.*)/.exec(line);
    if (h) out.append(el('h' + h[1].length, { html: inline(h[2]) }));
    else if (line.trim()) out.append(el('p', { html: inline(line) }));
  }
  return out;
}
