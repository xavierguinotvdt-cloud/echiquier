// Éléments partagés entre les écrans : moteurs, navigation, messages, modales
import { Engine } from './engine.js';
import { h } from './util.js';

let _play = null, _ana = null;
export const engines = {
  get play() { return _play || (_play = new Engine('jeu')); },
  get analysis() { return _ana || (_ana = new Engine('analyse')); }
};

export const nav = { go: () => {} };

let toastTimer = null;
export function toast(msg, ms = 2600) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

export function modal(title, body, buttons = []) {
  return new Promise((res) => {
    const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey); res(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    const back = h('div', { class: 'modal-back', onclick: (e) => { if (e.target === back) close(null); } },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        h('h2', {}, title),
        body,
        h('div', { style: { display: 'flex', gap: '10px', justifyContent: 'flex-end' } },
          ...buttons.map((b) => h('button', { class: 'btn ' + (b.cls || ''), onclick: () => close(b.value) }, b.label)))));
    document.body.append(back);
    document.addEventListener('keydown', onKey);
    const first = back.querySelector('.btn.primary') || back.querySelector('button');
    if (first) first.focus();
  });
}

export function confirmBox(title, text, okLabel = 'Confirmer', danger = false) {
  return modal(title, h('div', { class: 'muted', style: { lineHeight: '1.5' } }, text), [
    { label: 'Annuler', value: false, cls: 'ghost' },
    { label: okLabel, value: true, cls: danger ? 'danger' : 'primary' }
  ]);
}

export const ICON = {
  bulb: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/></svg>'
};
