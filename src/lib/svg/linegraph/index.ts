import { ContributionDay } from "../../types";
import { ThemeConfig } from "@/lib/themes/types";
import { escapeXml } from "../../sanitize";
import { renderErrorCard } from "../svg-primitives";
import { estimateTextWidth, truncateToWidth } from "../text-metrics";

export interface LineGraphOptions {
  days: number;
  width: number;
  height: number;
  hide_border: boolean;
  border_radius: number;
  line_color?: string;
  fill_color?: string;
  metric?: "contributions" | "commits";
  hide_stats?: boolean;
  show_points?: boolean;
  custom_title?: string;
}

export interface LineGraphSummary {
  total: number;
  windowDays: number;
  months: number;
  currentStreak: number;
  bestStreak: number;
  busiestDate: string | null;
  busiestCount: number;
}

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const DAY_MS = 86400000;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Calendar month a `YYYY-MM-DD` date falls in, parsed without Date's timezone shifts. */
function monthIndex(date: string): number {
  const month = Number.parseInt(date.slice(5, 7), 10);
  return month >= 1 && month <= 12 ? month - 1 : 0;
}

/** `Sep 10` style label for the axis and the busiest-day callout. */
function monthDayLabel(date: string): string {
  const day = Number.parseInt(date.slice(8, 10), 10);
  return `${MONTH_NAMES[monthIndex(date)]} ${Number.isFinite(day) ? day : ""}`.trim();
}

/**
 * Streaks measured over the series itself: the run ending on the newest active
 * day, and the longest run inside the window. Callers that have GitHub's own
 * streaks pass them instead; the commit series has none, so it is measured here.
 */
function windowStreaks(sorted: ContributionDay[]): { current: number; best: number } {
  const dayStart = (date: string) => Date.parse(`${date}T00:00:00Z`);
  let best = 0;
  let run = 0;
  for (let i = 0; i < sorted.length; i++) {
    const active = sorted[i].contributionCount > 0;
    const adjacent = i > 0 && dayStart(sorted[i].date) - dayStart(sorted[i - 1].date) === DAY_MS;
    run = active ? (adjacent && run > 0 ? run + 1 : 1) : 0;
    best = Math.max(best, run);
  }
  let current = 0;
  for (let i = sorted.length - 1; i >= 0; i--) {
    if (sorted[i].contributionCount <= 0) break;
    if (i < sorted.length - 1 && dayStart(sorted[i + 1].date) - dayStart(sorted[i].date) !== DAY_MS) break;
    current++;
  }
  return { current, best };
}

export function summarizeDays(
  days: ContributionDay[],
  currentStreak?: number,
  bestStreak?: number,
): LineGraphSummary {
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const derived = windowStreaks(sorted);
  let total = 0;
  let busiest: ContributionDay | null = null;
  const months = new Set<string>();
  for (const day of sorted) {
    total += day.contributionCount;
    months.add(day.date.slice(0, 7));
    if (!busiest || day.contributionCount > busiest.contributionCount) busiest = day;
  }
  return {
    total,
    windowDays: sorted.length,
    months: months.size,
    currentStreak: currentStreak ?? derived.current,
    bestStreak: bestStreak ?? derived.best,
    busiestDate: busiest?.contributionCount ? busiest.date : null,
    busiestCount: busiest?.contributionCount ?? 0,
  };
}

/**
 * Catmull-Rom to cubic bezier: each segment's control points are the neighbouring
 * points scaled by 1/6. Endpoints have no neighbour on one side, so they are used
 * twice, which keeps the curve pinned to the first and last sample.
 */
function smoothPath(points: { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  const at = (i: number) => points[clamp(i, 0, points.length - 1)];
  const parts = [`M ${points[0].x} ${points[0].y}`];
  for (let i = 1; i < points.length; i++) {
    const p0 = at(i - 2);
    const p1 = at(i - 1);
    const p2 = at(i);
    const p3 = at(i + 1);
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    parts.push(
      `C ${Math.round(c1x * 10) / 10} ${Math.round(c1y * 10) / 10} ${Math.round(c2x * 10) / 10} ${Math.round(c2y * 10) / 10} ${p2.x} ${p2.y}`,
    );
  }
  return parts.join(" ");
}

export function renderLineGraph(
  days: ContributionDay[],
  summary: LineGraphSummary,
  theme: ThemeConfig,
  options: LineGraphOptions,
): string {
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const windowDays = clamp(Math.round(options.days) || 365, 30, 365);
  const recent = sorted.slice(-windowDays);
  if (recent.length === 0) {
    return renderErrorCard("No activity data available.", theme);
  }

  const WIDTH = clamp(Math.round(options.width) || 830, 360, 1000);
  const HEIGHT = clamp(Math.round(options.height) || 250, 200, 420);
  const PAD_X = 24;
  const rx = options.border_radius;
  const metricWord = options.metric === "commits" ? "commits" : "contributions";
  const months = summary.months || 1;
  const totalLabel = `${metricWord}, ${months} month${months === 1 ? "" : "s"}`;
  const stats = !options.hide_stats;

  const HEADER_H = stats ? 66 : 14;
  const AXIS_H = 20;
  const top = HEADER_H + 8;
  const baseline = HEIGHT - AXIS_H;
  const contentW = WIDTH - PAD_X * 2;
  const contentH = Math.max(24, baseline - top - 8);

  const values = recent.map((d) => d.contributionCount);
  const maxVal = Math.max(...values, 1);
  const points = values.map((v, i) => ({
    x: Math.round((recent.length === 1 ? WIDTH / 2 : PAD_X + (i / (recent.length - 1)) * contentW) * 10) / 10,
    y: Math.round((baseline - (v / maxVal) * contentH) * 10) / 10,
    value: v,
    date: recent[i].date,
  }));

  const lineColor = `#${options.line_color ?? theme.title.replace(/^#/, "")}`;
  const fillColor = `#${options.fill_color ?? theme.title.replace(/^#/, "")}`;

  const line =
    points.length <= 180
      ? smoothPath(points)
      : points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
  const firstX = points[0].x;
  const lastX = points[points.length - 1].x;
  const area = `${line} L ${lastX} ${baseline} L ${firstX} ${baseline} Z`;

  // Header: eyebrow, then a big total with its unit. The right-hand callouts are
  // laid out from the right edge inwards, and the unit text is truncated rather
  // than allowed to slide under them.
  const eyebrow = options.custom_title ?? "ACTIVITY";
  const totalText = summary.total.toLocaleString("en-US");
  const totalW = estimateTextWidth(totalText, 34) * 1.15;
  const callouts: { value: string; label: string }[] = stats
    ? [
        { value: `${summary.currentStreak} days`, label: "current streak" },
        { value: `${summary.bestStreak} days`, label: "best streak" },
        {
          value: summary.busiestDate ? monthDayLabel(summary.busiestDate) : "n/a",
          label: summary.busiestDate ? `busiest day, ${summary.busiestCount}` : "busiest day",
        },
      ]
    : [];
  const CALL_GAP = 26;
  let rightEdge = WIDTH - PAD_X;
  const placed = callouts
    .map((callout) => {
      const width = Math.max(estimateTextWidth(callout.value, 15) * 1.15, estimateTextWidth(callout.label, 10) * 1.2);
      const right = rightEdge;
      rightEdge -= width + CALL_GAP;
      return { ...callout, right, width };
    })
    .reverse();
  // Truncated rather than allowed to slide under the callouts.
  const unitSize = 13;
  const unitRoom = stats ? rightEdge - (PAD_X + totalW) - 10 : 0;
  const unitText = unitRoom < 48 ? "" : truncateToWidth(totalLabel, unitRoom, unitSize);
  const unitX = PAD_X + totalW + 8;

  // Month ticks, thinned so labels cannot collide at ~46px each.
  const monthTicks = points
    .map((p, i) => ({ point: p, prev: points[i - 1] }))
    .filter(({ point, prev }) => point.date.slice(8, 10) === "01" || !prev)
    .map(({ point }) => ({ x: point.x, label: MONTH_NAMES[monthIndex(point.date)] }));
  const tickStep = Math.max(1, Math.ceil((monthTicks.length * 46) / Math.max(contentW, 1)));
  const ticks = monthTicks.filter((_, i) => i % tickStep === 0 || i === monthTicks.length - 1);

  const showPoints = options.show_points ?? recent.length <= 120;
  const dots = showPoints
    ? points
        .map(
          (p) =>
            `<g><title>${escapeXml(`${p.date}: ${p.value}`)}</title><circle cx="${p.x}" cy="${p.y}" r="2" fill="${lineColor}" fill-opacity="0.75"/></g>`,
        )
        .join("")
    : "";

  const gridLines = [1, 0.5]
    .map((ratio) => {
      const y = Math.round((baseline - ratio * contentH) * 10) / 10;
      return `<line x1="${PAD_X}" y1="${y}" x2="${WIDTH - PAD_X}" y2="${y}" stroke="${theme.border}" stroke-width="1" stroke-dasharray="2 4" stroke-opacity="0.45"/><text x="${WIDTH - PAD_X}" y="${y - 4}" class="lg-axis" text-anchor="end">${Math.round(maxVal * ratio)}</text>`;
    })
    .join("");

  const border = options.hide_border ? "" : ` stroke="${theme.border}" stroke-width="1"`;
  const aria = `${metricWord} over the last ${recent.length} days, ${summary.total} total`;

  // Entrance: the line draws itself in from the left (the path starts at the oldest
  // day), and the area, points and axis labels fade in once it is under way. The
  // hidden start is a dash as long as the path, which `pathLength` lets one number
  // describe. Every animated element's final state is its static value and no
  // keyframe names an end state, so what the browser holds at the end is exactly the
  // frame the rasteriser -- which runs no CSS animation -- draws.

  return `<svg width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${escapeXml(aria)}">
  <title>${escapeXml(`${eyebrow}: ${totalText} ${metricWord}`)}</title>
  <style>
    .lg-eyebrow { font: 700 12px 'Segoe UI', Ubuntu, sans-serif; fill: ${theme.title}; letter-spacing: 1.6px; }
    .lg-total { font: 700 34px 'Segoe UI', Ubuntu, sans-serif; fill: ${theme.text}; }
    .lg-unit { font: 400 13px 'Segoe UI', Ubuntu, sans-serif; fill: ${theme.text}; opacity: 0.6; }
    .lg-stat { font: 700 15px 'Segoe UI', Ubuntu, sans-serif; fill: ${theme.text}; }
    .lg-stat-label { font: 400 10px 'Segoe UI', Ubuntu, sans-serif; fill: ${theme.text}; opacity: 0.55; }
    .lg-axis { font: 400 10px 'Segoe UI', Ubuntu, sans-serif; fill: ${theme.text}; opacity: 0.45; }
    .lg-fade { animation: lgFade .7s ease-out forwards; }
    .lg-draw { animation: lgDraw 1s ease-out forwards; }
    /* arrives after the sweep; fill-mode both also covers the delay, or these rest visible until it elapses */
    .lg-late { animation-delay: .35s; animation-fill-mode: both; }
    @media (prefers-reduced-motion: reduce) { .lg-fade, .lg-draw { animation: none; } }
    @keyframes lgFade { from { opacity: 0; } }
    @keyframes lgDraw { from { stroke-dashoffset: 1; } }
  </style>
  <defs>
    <linearGradient id="lgFill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${fillColor}" stop-opacity="0.38"/>
      <stop offset="100%" stop-color="${fillColor}" stop-opacity="0.02"/>
    </linearGradient>
    <pattern id="lgDots" width="26" height="26" patternUnits="userSpaceOnUse">
      <circle cx="1" cy="1" r="1" fill="${theme.border}" fill-opacity="0.55"/>
    </pattern>
    <clipPath id="lgClip"><rect x="${PAD_X}" y="${top}" width="${contentW}" height="${baseline - top}"/></clipPath>
  </defs>
  <rect x="0.5" y="0.5" rx="${rx}" ry="${rx}" width="${WIDTH - 1}" height="${HEIGHT - 1}" fill="${theme.bg}"${border}/>
  <text x="${PAD_X}" y="26" class="lg-eyebrow">${escapeXml(eyebrow)}</text>
  <text x="${PAD_X}" y="60" class="lg-total">${escapeXml(totalText)}</text>
  ${unitText ? `<text x="${Math.round(unitX)}" y="60" class="lg-unit">${escapeXml(unitText)}</text>` : ""}
  ${placed.map((c) => `<text x="${Math.round(c.right)}" y="44" class="lg-stat" text-anchor="end">${escapeXml(c.value)}</text><text x="${Math.round(c.right)}" y="60" class="lg-stat-label" text-anchor="end">${escapeXml(c.label)}</text>`).join("\n  ")}
  <g class="lg-fade" clip-path="url(#lgClip)">
    <rect x="${PAD_X}" y="${top}" width="${contentW}" height="${baseline - top}" fill="url(#lgDots)"/>
    ${gridLines}
    ${ticks.map((t) => `<line x1="${t.x}" y1="${top}" x2="${t.x}" y2="${baseline}" stroke="${theme.border}" stroke-width="1" stroke-opacity="0.3"/>`).join("")}
    <path class="lg-fade lg-late" d="${area}" fill="url(#lgFill)"/>
    <path class="lg-draw" d="${line}" pathLength="1" stroke-dasharray="1" stroke-dashoffset="0" fill="none" stroke="${lineColor}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
    ${dots ? `<g class="lg-fade lg-late">${dots}</g>` : ""}
  </g>
  <g class="lg-fade lg-late">
  ${ticks.map((t) => `<text x="${t.x}" y="${HEIGHT - 7}" class="lg-axis">${escapeXml(t.label)}</text>`).join("\n  ")}
    <circle cx="${lastX}" cy="${points[points.length - 1].y}" r="3.6" fill="${lineColor}" stroke="${theme.bg}" stroke-width="1"/>
  </g>
</svg>`;
}
