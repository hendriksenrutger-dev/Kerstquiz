// Vluchtkaart bij het antwoord (Beheer → Bij het antwoord → "Vlucht over de kaart"):
// de antwoorden zijn plaatsen; een vliegtuigje vliegt vanaf Den Haag met een stippellijn langs alle plaatsen,
// van dichtbij naar ver weg, en bij elke plaats verschijnt de afstand tot Den Haag. De verste plaats licht op.
import { MAP, LAND, COAST } from './kaart.js?v=140';

const SVG = 'http://www.w3.org/2000/svg';
const HOME = { name: 'Den Haag', lat: 52.08, lon: 4.30 };

/** Bekende plaatsen (breedte, lengte). Sleutels zonder accenten, in kleine letters. */
const PLACES = {
  'den haag': [52.08, 4.30], "'s-gravenhage": [52.08, 4.30], 'the hague': [52.08, 4.30],
  amsterdam: [52.37, 4.90], rotterdam: [51.92, 4.48], leiden: [52.16, 4.49], delft: [52.01, 4.36],
  curacao: [12.17, -68.98], willemstad: [12.11, -68.93], aruba: [12.52, -69.97], bonaire: [12.15, -68.27],
  suriname: [5.85, -55.20], paramaribo: [5.85, -55.20],
  shiraz: [29.59, 52.58], teheran: [35.69, 51.39], tehran: [35.69, 51.39], iran: [29.59, 52.58],
  seria: [4.61, 114.33], brunei: [4.61, 114.33], 'bandar seri begawan': [4.89, 114.94],
  damaskus: [33.51, 36.29], damascus: [33.51, 36.29],
  greenwich: [51.48, 0.0], londen: [51.51, -0.13], london: [51.51, -0.13],
  jakarta: [-6.21, 106.85], bali: [-8.65, 115.22], istanbul: [41.01, 28.98], marrakech: [31.63, -7.99],
  'new york': [40.71, -74.01], parijs: [48.86, 2.35], berlijn: [52.52, 13.40],
};

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/\(.*?\)/g, ' ').replace(/[^a-z' -]/g, ' ').replace(/\s+/g, ' ').trim();

function lookup(name) {
  const n = norm(name);
  if (PLACES[n]) return PLACES[n];
  // ook "Seria (Brunei)", "Shiraz, Iran": eerste bekende naam in de tekst
  const raw = String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  for (const key of Object.keys(PLACES).sort((a, b) => b.length - a.length)) if (raw.includes(key)) return PLACES[key];
  return null;
}

/** Afstand over de aarde in km. */
function km(a, b) {
  const r = Math.PI / 180;
  const s = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lon - a.lon) * r / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(s));
}
const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const xy = (p) => [(p.lon - MAP.lon0) * Math.PI / 180 * MAP.k, (merc(MAP.lat1) - merc(p.lat)) * MAP.k];
const fmtKm = (n) => `${Math.round(n / 100) * 100 < 1000 ? Math.round(n) : (Math.round(n / 100) * 100).toLocaleString('nl-NL')} km`;

/** De route: Den Haag en daarna de antwoorden die een bekende plaats zijn, van dichtbij naar ver. Null als er te weinig zijn. */
export function flightRoute(options) {
  const stops = [];
  for (const [idx, text] of (options || []).entries()) {
    const ll = lookup(text);
    // Eén onbekende plaats: geen kaart, dan toont de tv gewoon de antwoorden (anders kan het goede antwoord ontbreken)
    if (!ll) return null;
    const p = { idx, name: String(text).replace(/\s*\(.*?\)\s*/g, ' ').trim(), full: String(text).trim(), lat: ll[0], lon: ll[1] };
    p.km = km(HOME, p);
    stops.push(p);
  }
  if (stops.length < 2 && !(stops.length === 1 && stops[0].km > 50)) return null;
  stops.sort((a, b) => a.km - b.km);
  if (!stops.length || stops[0].km > 50) stops.unshift({ ...HOME, full: HOME.name, km: 0 });
  stops[0].km = 0;
  return stops;
}

const el = (tag, attrs = {}) => { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };

/**
 * Kaart met de vlucht; begint te vliegen zodra hij in beeld komt. Geeft een element terug (of null).
 * places: de plaatsen (in de volgorde van de antwoorden). who: optioneel { name, idx }: bij aankomst
 * op plaats nummer idx komt die naam groot in beeld (de antwoorden zijn dan namen, de plaatsen staan bij het antwoord).
 */
export function flightMap(places, who = null) {
  const route = flightRoute(places);
  if (!route) return null;
  const svg = el('svg', { viewBox: `0 0 ${MAP.w} ${MAP.h}`, class: 'flight-svg', 'aria-hidden': 'true' });
  svg.append(el('rect', { x: -20, y: -20, width: MAP.w + 40, height: MAP.h + 40, class: 'fl-sea' }));
  svg.append(el('path', { d: LAND, class: 'fl-land' }), el('path', { d: COAST, class: 'fl-coast' }));
  const pts = route.map(xy);
  const legs = [];
  const legLayer = el('g'); const pinLayer = el('g'); const labelLayer = el('g');
  svg.append(legLayer, pinLayer, labelLayer);
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i - 1]; const [x2, y2] = pts[i];
    const len = Math.hypot(x2 - x1, y2 - y1);
    // boog naar boven: controlepunt loodrecht op het midden, aan de bovenkant
    let nx = -(y2 - y1) / len, ny = (x2 - x1) / len;
    if (ny > 0) { nx = -nx; ny = -ny; }
    const lift = Math.min(len * 0.28, 150);
    const c = [(x1 + x2) / 2 + nx * lift, (y1 + y2) / 2 + ny * lift];
    const path = el('path', { class: 'fl-leg', d: '' });
    legLayer.append(path);
    legs.push({ p0: [x1, y1], c, p1: [x2, y2], len, path, dur: Math.min(3.2, 1.3 + len / 420) });
  }
  // speldjes en labels (verschijnen bij aankomst)
  const pins = pts.map(([x, y], i) => {
    const last = i === pts.length - 1;
    const g = el('g', { class: `fl-pin${i === 0 ? ' is-home' : ''}${last ? ' is-far' : ''}`, transform: `translate(${x} ${y})` });
    g.append(el('circle', { r: last ? 9 : 7, class: 'fl-dot' }));
    if (last) g.append(el('circle', { r: 9, class: 'fl-pulse' }));
    pinLayer.append(g);
    const right = x < MAP.w * 0.72;
    const lab = el('g', { class: `fl-label${last ? ' is-far' : ''}`, transform: `translate(${x + (right ? 14 : -14)} ${y - 10})` });
    const t1 = el('text', { 'text-anchor': right ? 'start' : 'end', class: 'fl-name' }); t1.textContent = route[i].name;
    const t2 = el('text', { 'text-anchor': right ? 'start' : 'end', y: last ? 28 : 24, class: 'fl-km' }); t2.textContent = fmtKm(route[i].km);
    lab.append(t1, t2);
    labelLayer.append(lab);
    return { g, lab };
  });
  // vliegtuigje (wijst naar rechts)
  const plane = el('g', { class: 'fl-plane' });
  plane.append(el('path', { d: 'M13 0 L5 -2 L-1 -11 L-4 -11 L0 -2 L-8 -2 L-11 -6 L-13 -6 L-11 0 L-13 6 L-11 6 L-8 2 L0 2 L-4 11 L-1 11 L5 2 Z' }));
  svg.append(plane);
  const box = document.createElement('div');
  box.className = 'photo flight-box';
  box.append(svg);
  // naam van de goede persoon: groot in beeld bij aankomst op zijn of haar plaats
  const whoStop = who?.name ? route.findIndex((r) => r.idx === who.idx) : -1;
  let whoEl = null;
  if (whoStop > 0) {
    whoEl = document.createElement('div');
    whoEl.className = 'fl-who';
    const n = document.createElement('span'); n.className = 'fl-who-name'; n.textContent = who.name;
    const w = document.createElement('span'); w.className = 'fl-who-where'; w.textContent = `${route[whoStop].name} · ${fmtKm(route[whoStop].km)}`;
    whoEl.append(n, w);
    box.append(whoEl);
  }

  const at = (L, t) => {
    const u = 1 - t;
    return [u * u * L.p0[0] + 2 * u * t * L.c[0] + t * t * L.p1[0], u * u * L.p0[1] + 2 * u * t * L.c[1] + t * t * L.p1[1]];
  };
  // deel van de boog van 0 tot t (de Casteljau): zo blijft de stippellijn mooi en groeit hij mee
  const partial = (L, t) => {
    const q = [L.p0[0] + (L.c[0] - L.p0[0]) * t, L.p0[1] + (L.c[1] - L.p0[1]) * t];
    const e = at(L, t);
    return `M${L.p0[0].toFixed(1)} ${L.p0[1].toFixed(1)}Q${q[0].toFixed(1)} ${q[1].toFixed(1)} ${e[0].toFixed(1)} ${e[1].toFixed(1)}`;
  };
  const show = (i) => { pins[i].g.classList.add('on'); pins[i].lab.classList.add('on'); if (i === whoStop) whoEl?.classList.add('on'); };
  const START = 0.9, PAUSE = 0.8;
  const timeline = []; let t = START;
  for (const L of legs) { timeline.push({ L, from: t, to: t + L.dur }); t += L.dur + PAUSE; }
  const ease = (x) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);
  let t0 = 0; let shown = -1;
  const frame = (now) => {
    if (!box.isConnected) { if (t0) return; requestAnimationFrame(frame); return; }
    if (!t0) { t0 = now; show(0); shown = 0; }
    const s = (now - t0) / 1000;
    let active = null;
    timeline.forEach((seg, i) => {
      if (s >= seg.to) { seg.L.path.setAttribute('d', partial(seg.L, 1)); if (shown < i + 1) { show(i + 1); shown = i + 1; } }
      else if (s >= seg.from) { const u = ease((s - seg.from) / (seg.to - seg.from)); seg.L.path.setAttribute('d', partial(seg.L, u)); active = { L: seg.L, u }; }
    });
    if (active) {
      const [x, y] = at(active.L, active.u);
      const [x2, y2] = at(active.L, Math.min(1, active.u + 0.01));
      const ang = Math.atan2(y2 - y, x2 - x) * 180 / Math.PI;
      plane.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${ang.toFixed(1)})`);
      plane.classList.add('on');
    } else plane.classList.remove('on');  // geland: vliegtuigje weg, zodat het de naam niet bedekt
    if (s < t + 0.2) requestAnimationFrame(frame);
    else svg.classList.add('fl-done');
  };
  requestAnimationFrame(frame);
  return box;
}
