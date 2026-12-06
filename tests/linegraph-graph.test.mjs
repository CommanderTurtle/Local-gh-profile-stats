import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRoute } from './helpers/route-loader.mjs';

const { renderLineGraph, summarizeDays } = loadRoute('lib/svg/linegraph/index.ts');
const theme = { bg: '#0d1117', border: '#30363d', text: '#c9d1d9', title: '#3fb950' };
const base = { width: 830, height: 250, hide_border: false, border_radius: 12 };

// 2026-01-01 onward, one entry per day, so month boundaries land where expected.
function series(counts) {
  const start = Date.UTC(2026, 0, 1);
  return counts.map((contributionCount, i) => ({
    date: new Date(start + i * 86400000).toISOString().slice(0, 10),
    contributionCount,
  }));
}

test('summarizeDays totals the window and finds the busiest day', () => {
  const summary = summarizeDays(series([3, 0, 9, 4]), 2, 7);
  assert.equal(summary.total, 16);
  assert.equal(summary.months, 1);
  assert.equal(summary.busiestDate, '2026-01-03');
  assert.equal(summary.busiestCount, 9);
});

test('summarizeDays on an empty window has no busiest day', () => {
  const summary = summarizeDays([], 0, 0);
  assert.equal(summary.total, 0);
  assert.equal(summary.months, 0);
  assert.equal(summary.busiestDate, null);
});

test('streaks are quoted when supplied and measured when they are not', () => {
  const days = series([1, 0, 3, 4, 5]);
  const measured = summarizeDays(days);
  assert.equal(measured.bestStreak, 3);
  assert.equal(measured.currentStreak, 3);
  const quoted = summarizeDays(days, 18, 70);
  assert.equal(quoted.currentStreak, 18);
  assert.equal(quoted.bestStreak, 70);
});

test('the graph only draws the requested trailing window', () => {
  const days = series(Array.from({ length: 370 }, (_, i) => (i % 11) * 3 + (i % 7)));
  const svg = renderLineGraph(days, summarizeDays(days, 18, 70), theme, { ...base, days: 365 });
  assert.match(svg, /aria-label="contributions over the last 365 days/);
  // Callouts come from the summary, not a hard-coded demo figure.
  assert.match(svg, /18 days/);
  assert.match(svg, /70 days/);
  assert.match(svg, /best streak/);
});

test('every drawn coordinate stays inside the card', () => {
  const days = series(Array.from({ length: 400 }, (_, i) => (i % 13) * 5 + (i % 4)));
  const svg = renderLineGraph(days, summarizeDays(days, 18, 70), theme, { ...base, days: 365 });
  const xs = [...svg.matchAll(/\b(?:x|x1|x2|cx)="(-?[\d.]+)"/g)].map((m) => Number(m[1]));
  const ys = [...svg.matchAll(/\b(?:y|y1|y2|cy)="(-?[\d.]+)"/g)].map((m) => Number(m[1]));
  assert.ok(Math.min(...xs) >= 0 && Math.max(...xs) <= 830, `x out of range: ${Math.min(...xs)}..${Math.max(...xs)}`);
  assert.ok(Math.min(...ys) >= 0 && Math.max(...ys) <= 250, `y out of range: ${Math.min(...ys)}..${Math.max(...ys)}`);
  assert.ok(xs.length > 20 && ys.length > 20, 'expected drawn coordinates');
});

test('short windows get hover-readable points, empty data gets the error card', () => {
  const days = series([5, 12, 0, 7, 21]);
  const svg = renderLineGraph(days, summarizeDays(days, 2, 3), theme, { ...base, days: 30 });
  assert.match(svg, /<title>2026-01-05: 21<\/title>/);
  const empty = renderLineGraph([], summarizeDays([], 0, 0), theme, { ...base, days: 365 });
  assert.match(empty, /No activity data available/);
});

// The entrance animation has to end on the picture the renderer draws: the line
// carries the end of its own sweep as attributes, and the stylesheet only ever
// describes where an element starts hidden.
test('the line draws itself in from the left and holds its final path', () => {
  const days = series(Array.from({ length: 200 }, (_, i) => (i % 9) * 4 + (i % 5)));
  const svg = renderLineGraph(days, summarizeDays(days, 18, 70), theme, { ...base, days: 200 });
  const line = svg.match(/<path[^>]*fill="none"[^>]*>/)[0];
  assert.match(line, /pathLength="1"/);
  assert.match(line, /stroke-dasharray="1"/);
  assert.match(line, /stroke-dashoffset="0"/);
  const sheet = svg.match(/<style>([\s\S]*?)<\/style>/)[1];
  // Both keyframes stop at the hidden start: the line rests at dashoffset 0 and the
  // fades rest at full opacity, so naming an end state here would only ever be
  // missed by the rasteriser.
  assert.match(sheet, /@keyframes lgDraw \{ from \{ stroke-dashoffset: 1; \} \}/);
  assert.match(sheet, /@keyframes lgFade \{ from \{ opacity: 0; \} \}/);
});
