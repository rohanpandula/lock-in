export function vector(tag, attrs, children = []) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k,v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}
const glyphs = {
  today: 'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2Z M7 3v4m10-4v4M3 10h18M9 15l2 2 4-4',
  history: 'M3 5v5h5M3 10a9 9 0 1 1 1 7M12 7v5l3 2',
  body: 'M14 4a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM3 8l9 1 9-1M12 9v5m-4 8 4-8 4 8',
  setup: 'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11M8 4v4h4V4ZM14 10v4h4v-4ZM6 16v4h4v-4Z',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  back: 'M20 12H4m7-7-7 7 7 7',
  edit: 'M15 6l3 3M4 20l4-1L20 7a2.12 2.12 0 0 0-3-3L5 16Z',
  down: 'M6 9l6 6 6-6',
  close: 'M6 6l12 12M6 18 18 6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  training: 'M2 12h2m4 0h8m4 0h2M4 6h4v12H4zM16 6h4v12h-4z',
  bench: 'M2 6l9 9h10M6 19l4-5M18 15v4M1 9l7 7',
  check: 'M5 12l5 5L19 7',
  list: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1',
};
export function icon(key) {
  return vector('svg', { viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true },
    [vector('path', { d: glyphs[key] })]);
}

export function brand() {
  const logo = vector('svg', { viewBox: '0 0 36 28', width: 36, height: 28, fill: 'none', 'aria-hidden': true },
    [vector('rect', { x:2, y:2, width:7, height:24, rx:2, stroke:'currentColor', 'stroke-width':3 }),
      vector('path', { d:'M14 6h5v16h-5zM19 13h9v2h-9z', fill:'currentColor' }),
      vector('rect', { x:27, y:9, width:6, height:10, rx:1, stroke:'currentColor', 'stroke-width':2.5 })]);
  return h('div', { class:'brand' }, logo, 'Lock In');
}

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}

export function seg(options, current, onPick) {
  return h('div', { class: 'seg', role: 'group' }, options.map(([value, label]) =>
    h('button', { type: 'button', 'aria-pressed': String(value === current), onclick: () => onPick(value) }, label)));
}
