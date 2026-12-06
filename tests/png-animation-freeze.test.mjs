import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRoute } from './helpers/route-loader.mjs';

const { rasteriseSvg } = loadRoute('lib/svg-to-png.ts');

// The card hides each stat row until its `fadeIn` animation ends. A browser
// runs that animation; the rasteriser does not, so the PNG path has to be moved
// to the state the animation finishes in.
const CARD = (css) => `<svg width="120" height="40" viewBox="0 0 120 40" xmlns="http://www.w3.org/2000/svg">
  <style>
    .row { ${css} }
    .value { font: 700 14px 'Segoe UI', Ubuntu, Sans-Serif; fill: #e6edf3; }
    @keyframes fadeIn { from { opacity: 0 } to { opacity: 1 } }
  </style>
  <rect width="120" height="40" fill="#0d1117"/>
  <g class="row" style="animation-delay:150ms"><text x="8" y="25" class="value">1,247</text></g>
</svg>`;

const ANIMATED = CARD('opacity: 0; animation: fadeIn .3s ease-in-out forwards;');
const FINISHED = CARD('opacity: 1;');
// A row that never draws its glyphs. Without it the comparison above would pass
// for any card whose text fails to rasterise at all.
const NO_GLYPHS = CARD('visibility: hidden;');

const png = (svg) => Array.from(rasteriseSvg(svg, 120).asPng());

test('a card whose rows fade in rasterises with them visible', () => {
  const animated = png(ANIMATED);
  assert.deepEqual(animated, png(FINISHED), 'the raster matches the state the animation ends in');
  assert.notDeepEqual(animated, png(NO_GLYPHS), 'and the row really is drawn');
});

// A draw-on states its dash contract in pathLength units, which the rasteriser
// ignores: left in place, the still is a dotted half line instead of the curve.
const LINE = (attrs, css) => `<svg width="120" height="40" viewBox="0 0 120 40" xmlns="http://www.w3.org/2000/svg">
  <style>.lg-draw { ${css} } @keyframes lgDraw { from { stroke-dashoffset: 1; } }</style>
  <rect width="120" height="40" fill="#0d1117"/>
  <path class="lg-draw" d="M4 32 L60 12 L116 26" fill="none" stroke="#58a6ff" stroke-width="3" stroke-linecap="round" ${attrs}/>
</svg>`;
const DRAWING = LINE('pathLength="1" stroke-dasharray="1" stroke-dashoffset="0"', 'animation: lgDraw 1s ease-out forwards;');
const DRAWN = LINE('pathLength="1" stroke-dasharray="1" stroke-dashoffset="0"', '');
const BARE = LINE('', '');
const NO_CURVE = LINE('', 'visibility: hidden; animation: lgDraw 1s ease-out forwards;');

test('a line that draws itself rasterises as the whole curve', () => {
  const drawn = png(DRAWING);
  assert.deepEqual(drawn, png(BARE), 'the still carries the complete path, not a 1-unit dash pattern');
  assert.deepEqual(drawn, png(DRAWN), 'and does not depend on the animation declaration being there');
  assert.notDeepEqual(drawn, png(NO_CURVE), 'and the curve really is drawn');
});
