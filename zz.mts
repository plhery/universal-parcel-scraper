import { readFileSync } from 'node:fs';
import * as M from './core/catalog/statusMaps.js';
import { normalizeStatusWording, statusGapNote } from './core/status/statusMap.js';
const maps: any = (M as any).STATUS_MAPS ?? (M as any).CARRIER_STATUS_MAPS;
const rows = readFileSync(process.argv[2]!, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
let now = 0, gap = 0, none = 0, stop = 0; const left: any[] = [];
for (const r of rows) {
  const m = maps[r.c]; if (!m) { none++; continue; }
  const w = normalizeStatusWording(r.d);
  const st = m.stage(r.k ?? null, w);
  if (st) { now++; continue; }
  if (statusGapNote(m, r.k ?? null, w)) { gap++; continue; }
  const t = /(?<!\.)\.$/.test(w) ? w.slice(0, -1) : w + '.';
  const st2 = m.stage(r.k ?? null, t) ?? (statusGapNote(m, r.k ?? null, t) ? 'gap' : undefined);
  if (st2) { stop++; console.log('STOP', r.c, st2, r.s, r.d.slice(0, 120)); continue; }
  left.push(r);
}
console.log({ rows: rows.length, now, gap, none, stop, left: left.length });
left.sort((a, b) => b.p - a.p);
const mask = (s: string) => s.replace(/\b(?=[0-9A-Za-z]*\d)[0-9A-Za-z]{7,}\b/g, '<n>');
for (const r of left.slice(0, 400)) console.log([r.p, r.n, r.c, r.s, (r.src ?? 'none'), r.k ?? '-', mask(r.d).slice(0, 150)].join('|'));
