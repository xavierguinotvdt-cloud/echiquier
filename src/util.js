// Outils communs : notation française, évaluations, PGN, ouvertures
import { Chess } from 'chess.js';

const FR = { K: 'R', Q: 'D', R: 'T', B: 'F', N: 'C' };
export function sanFr(san) {
  if (!san) return '';
  return san.replace(/[KQRBN]/g, (c) => FR[c]);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
export function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// --- Évaluations ---
// score : { cp } ou { mate }, du point de vue des blancs
export function toCp(score) {
  if (!score) return 0;
  if (score.mate !== undefined && score.mate !== null) return score.mate > 0 ? 10000 - score.mate * 10 : -10000 - score.mate * 10;
  return score.cp;
}
export function winPct(cp) { // pourcentage de gain pour les blancs (formule de Lichess)
  const c = Math.max(-1000, Math.min(1000, cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1);
}
export function moveAccuracy(winBefore, winAfter) { // du point de vue du joueur qui joue
  const diff = Math.max(0, winBefore - winAfter);
  return Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * diff) - 3.1669));
}
export function classify(winBefore, winAfter) {
  const loss = winBefore - winAfter;
  if (loss >= 30) return 'gaffe';
  if (loss >= 20) return 'erreur';
  if (loss >= 10) return 'imprecision';
  return null;
}
export const SYMBOL = { gaffe: '??', erreur: '?', imprecision: '?!' };
export const LABEL = { gaffe: 'Gaffe', erreur: 'Erreur', imprecision: 'Imprécision' };

export function fmtScore(score, whitePov = true) {
  if (!score) return '…';
  if (score.mate !== undefined && score.mate !== null) {
    const m = whitePov ? score.mate : -score.mate;
    return (m > 0 ? '#' : '#-') + Math.abs(m);
  }
  const v = (whitePov ? score.cp : -score.cp) / 100;
  const s = (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1).replace('.', ',');
  return s === '−0,0' || s === '+0,0' ? '0,0' : s;
}

// Convertit une ligne principale UCI en coups français à partir d'une FEN
export function pvToFr(fen, pv, max = 8) {
  const c = new Chess(fen);
  const parts = [];
  let num = parseInt(fen.split(' ')[5] || '1', 10);
  let first = true;
  for (const uci of pv.slice(0, max)) {
    const mv = { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] };
    let m;
    try { m = c.move(mv); } catch { break; }
    if (m.color === 'w') parts.push(`${num}.${sanFr(m.san)}`);
    else { parts.push(first ? `${num}…${sanFr(m.san)}` : sanFr(m.san)); num++; }
    first = false;
  }
  return parts.join(' ');
}

export function uciToMove(uci) { return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined }; }

// --- Dates ---
export function fmtDate(ts) {
  const d = new Date(ts);
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}
export function fmtDateLong(ts) {
  return new Date(ts).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
}
export function fmtClock(ms) {
  if (ms === null || ms === undefined) return '—';
  ms = Math.max(0, ms);
  const s = Math.ceil(ms / 1000);
  if (ms < 10000) return `0:${(ms / 1000).toFixed(1).padStart(4, '0')}`.replace('.', ',');
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

// --- PGN ---
export function splitPgn(text) {
  const t = text.replace(/\r/g, '').trim();
  if (!t) return [];
  const parts = t.split(/\n\s*\n(?=\[)/);
  return parts.map((p) => p.trim()).filter(Boolean);
}
// Retire commentaires, variantes et annotations numériques pour une lecture fiable
export function cleanPgn(t) {
  const lines = t.replace(/\r/g, '').split('\n');
  const tags = lines.filter((l) => /^\s*\[/.test(l)).join('\n');
  let body = lines.filter((l) => !/^\s*\[/.test(l)).join('\n');
  body = body.replace(/\{[^}]*\}/g, ' ').replace(/;[^\n]*/g, ' ');
  let prev;
  do { prev = body; body = body.replace(/\([^()]*\)/g, ' '); } while (body !== prev);
  body = body.replace(/\$\d+/g, ' ').replace(/[!?]+/g, '').replace(/\s+/g, ' ').trim();
  return tags + '\n\n' + body;
}
export function gameToPgn(g) {
  const tags = {
    Event: g.event || 'Partie Échiquier', Site: g.site || 'Échiquier', Date: new Date(g.date).toISOString().slice(0, 10).replace(/-/g, '.'),
    Round: '-', White: g.white, Black: g.black, Result: g.result
  };
  if (g.startFen) { tags.SetUp = '1'; tags.FEN = g.startFen; }
  if (g.eco) tags.ECO = g.eco;
  if (g.opening) tags.Opening = g.opening;
  if (g.timeControl) tags.TimeControl = g.timeControl;
  let s = Object.entries(tags).map(([k, v]) => `[${k} "${String(v).replace(/"/g, "'")}"]`).join('\n') + '\n\n';
  const c = new Chess(g.startFen || undefined);
  let num = c.moveNumber(); let line = ''; let first = true;
  for (const san of g.moves) {
    const turn = c.turn();
    let m; try { m = c.move(san); } catch { break; }
    if (turn === 'w') line += `${num}. ${m.san} `;
    else { line += (first ? `${num}... ` : '') + `${m.san} `; num++; }
    first = false;
  }
  s += (line + g.result).replace(/(.{1,78})(\s|$)/g, '$1\n');
  return s.trim() + '\n';
}

// --- Ouvertures ---
let OPEN = null;
export function setOpenings(map) { OPEN = map; }
const key4 = (fen) => fen.split(' ').slice(0, 4).join(' ');
export function findOpening(startFen, sans) {
  if (!OPEN || startFen) return null;
  const c = new Chess();
  let found = null;
  for (let i = 0; i < Math.min(sans.length, 40); i++) {
    try { c.move(sans[i]); } catch { break; }
    const o = OPEN[key4(c.fen())];
    if (o) found = o;
  }
  return found;
}

export function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

// Matériel
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
export function material(fen) {
  const board = fen.split(' ')[0];
  let w = 0, b = 0;
  for (const ch of board) { const l = ch.toLowerCase(); if (VAL[l] !== undefined) { if (ch === l) b += VAL[l]; else w += VAL[l]; } }
  return { w, b };
}
