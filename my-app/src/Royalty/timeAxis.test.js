// @vitest-environment node
// Criteria 1, 3 and 6 for the timeline layout, on the committed royalty payloads.
// England and England+France use the page's default look-back (2). The band
// check is England+France at look-back 3. Egypt's Old Kingdom is the BCE tree.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import cytoscape from 'cytoscape';
import { convertToChart, mergeMonarchies, DEFAULT_BRIDGE_OPTIONS } from './RoyalTreeUtils';
import { tooltipRows } from './NodeToolTip';
import {
  assignLayoutBands,
  clearLayoutCache,
  layoutGraph,
  MARRIAGE_SIZE_STYLE,
  MONARCH_SIZE_STYLE,
  packComponents,
  PERSON_SIZE_STYLE,
  positionsById,
  toLayoutElements,
} from './royalTreeLayout';
import {
  TIMELINE_BAND_PX,
  TIMELINE_NUDGE,
  TIMELINE_PX_PER_YEAR,
  assignTimelineY,
  formatImputedYear,
  lifespanBars,
  labelWithImputedBirth,
  readLayoutMode,
  writeLayoutMode,
  yearBand,
} from './timelineLayout';

vi.unmock('cytoscape');
vi.unmock('cytoscape-dagre');

const ROYALTY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/royalty');
const PAGE_STYLE = [
  { selector: 'node', style: { ...PERSON_SIZE_STYLE, label: 'data(label)', 'text-valign': 'bottom', 'text-wrap': 'wrap', 'text-max-width': 120 } },
  { selector: 'node[?monarch]', style: { ...MONARCH_SIZE_STYLE } },
  { selector: 'node[type = "marriage"]', style: { ...MARRIAGE_SIZE_STYLE, label: '' } },
];

function loadMonarchy(name) {
  return JSON.parse(gunzipSync(readFileSync(path.join(ROYALTY, `${name}.json.gz`))));
}

function place(names, bridge = DEFAULT_BRIDGE_OPTIONS) {
  const payloads = names.map(loadMonarchy);
  const merged = mergeMonarchies(payloads, names, bridge, {});
  const chart = convertToChart(
    merged.data,
    merged.highlightedNodes,
    merged.sharedNodes,
    merged.nodeMonarchyIndex,
    merged.successionEdges,
    true,
    merged.memberFlag,
  );
  const all = [
    ...chart.nodes.map((node) => ({ group: 'nodes', data: { ...node } })),
    ...chart.edges.map((edge) => ({ group: 'edges', data: { ...edge } })),
  ];
  assignLayoutBands(all);
  const elements = all.filter((el) => el.data.relation !== 'succession');
  const layout = layoutGraph(toLayoutElements(elements));
  const pos = positionsById(layout);
  const placed = elements.map((el) => (
    el.group === 'nodes' ? { ...el, position: pos.get(el.data.id) } : el
  ));
  const cy = cytoscape({
    headless: true,
    styleEnabled: true,
    style: PAGE_STYLE,
    elements: placed,
    layout: { name: 'preset' },
  });
  packComponents(cy, layout);
  const nodes = [];
  const edges = [];
  cy.nodes().forEach((node) => {
    nodes.push({
      id: node.id(),
      x: node.position('x'),
      type: node.data('type'),
      monarch: !!node.data('monarch'),
      label: node.data('label'),
      'date of birth': node.data('date of birth'),
      'date of death': node.data('date of death'),
    });
  });
  cy.edges().forEach((edge) => {
    edges.push({
      source: edge.data('source'),
      target: edge.data('target'),
      relation: edge.data('relation'),
    });
  });
  cy.destroy();
  return { nodes, edges };
}

function expectOnScale(assigned) {
  expect(assigned.positions.size).toBeGreaterThan(0);
  assigned.positions.forEach((placed) => {
    expect(Number.isFinite(placed.y)).toBe(true);
    expect(Number.isNaN(placed.y)).toBe(false);
    expect(Number.isFinite(placed.year)).toBe(true);
    const shift = Math.abs(placed.y - placed.year * TIMELINE_PX_PER_YEAR);
    expect(shift).toBeLessThanOrEqual(TIMELINE_NUDGE + 1e-6);
  });
}

function expectSameBand(nodes, assigned) {
  const monarchs = nodes.filter((node) => node.monarch).map((node) => ({
    id: node.id,
    ...assigned.positions.get(node.id),
  }));
  expect(monarchs.length).toBeGreaterThan(1);
  for (let i = 0; i < monarchs.length; i += 1) {
    for (let j = i + 1; j < monarchs.length; j += 1) {
      if (yearBand(monarchs[i].year) !== yearBand(monarchs[j].year)) continue;
      const gap = Math.abs(monarchs[i].y - monarchs[j].y);
      expect(gap).toBeLessThanOrEqual(TIMELINE_BAND_PX + TIMELINE_NUDGE + 1e-6);
    }
  }
}

function summarize(tree, assigned, ms) {
  const summary = {
    tree,
    S: assigned.s,
    nudge: assigned.nudge,
    bandPx: assigned.bandPx,
    nodes: assigned.positions.size,
    imputedPeople: assigned.imputedPeople,
    imputedMarriages: assigned.imputedMarriages,
    bySource: assigned.bySource,
    drift: assigned.drift.length,
    maxNudge: Math.round(assigned.maxNudge * 100) / 100,
    ms: Math.round(ms * 10) / 10,
    driftSample: assigned.drift.slice(0, 8).map((row) => ({
      label: row.label,
      year: row.year,
      kind: row.kind,
      delta: row.delta,
      steps: row.steps,
      source: row.source,
    })),
  };
  console.log(`TIME_AXIS ${JSON.stringify(summary)}`);
  return summary;
}

describe('timeline year assignment', () => {
  it('uses a parent plus 25 before a child minus 25, and marks the label', () => {
    const nodes = [
      { id: 'p', type: 'circle', x: 0, label: 'Parent', 'date of birth': '+1000-01-01T00:00:00Z' },
      { id: 'm', type: 'circle', x: 0, label: 'Middle\n?-?', 'date of death': '+1080-01-01T00:00:00Z' },
      { id: 'c', type: 'circle', x: 400, label: 'Child', 'date of birth': '+1100-01-01T00:00:00Z' },
    ];
    const edges = [
      { source: 'p', target: 'm' },
      { source: 'm', target: 'c' },
    ];
    const assigned = assignTimelineY(nodes, edges);
    expect(assigned.s).toBe(8);
    expect(assigned.positions.get('m').year).toBe(1025);
    expect(assigned.positions.get('m').imputed).toBe(true);
    expect(assigned.positions.get('m').source).toBe('parent');
    expect(formatImputedYear(1025)).toBe('~1025');
    expect(labelWithImputedBirth(nodes[1].label, nodes[1]['date of death'], 1025)).toBe('Middle\n~1025-1080');
    expect(tooltipRows({
      label: 'Middle\n~1025-1080',
      birthImputed: '~1025',
      'date of birth': null,
    })).toEqual([{ key: 'date of birth', label: 'Date of birth', value: '~1025' }]);
    expect(tooltipRows({
      label: 'Ealdgyth',
      birthImputed: '~1025',
      'date of birth': { time: '1100-01-01T00:00:00Z', precision: 7 },
    })[0].value).toBe('~1025 (c. 12th century)');
    expectOnScale(assigned);
  });

  it('imputes a missing parent from the child minus 25', () => {
    const assigned = assignTimelineY(
      [
        { id: 'p', type: 'circle', x: 0, label: 'Parent' },
        { id: 'c', type: 'circle', x: 0, label: 'Child', 'date of birth': '+1100-01-01T00:00:00Z' },
      ],
      [{ source: 'p', target: 'c' }],
    );
    expect(assigned.positions.get('p').year).toBe(1075);
    expect(assigned.positions.get('p').source).toBe('child');
    expect(assigned.imputedPeople).toBe(1);
  });

  it('keeps a BCE year finite and imputes the next generation', () => {
    const assigned = assignTimelineY(
      [
        { id: 'a', type: 'circle', x: 0, label: 'Ancient', 'date of birth': '-0100-01-01T00:00:00Z' },
        { id: 'b', type: 'circle', x: 0, label: 'Child' },
      ],
      [{ source: 'a', target: 'b' }],
    );
    expect(assigned.positions.get('a').year).toBe(-100);
    expect(assigned.positions.get('a').y).toBe(-800);
    expect(assigned.positions.get('b').year).toBe(-75);
    expect(Number.isNaN(assigned.positions.get('b').y)).toBe(false);
    expect(formatImputedYear(-75)).toBe('~76 BCE');
    expectOnScale(assigned);
  });

  it('nudges an overlap by at most one step', () => {
    const assigned = assignTimelineY(
      [
        { id: 'a', type: 'circle', x: 0, label: 'A', 'date of birth': '+1500-01-01T00:00:00Z' },
        { id: 'b', type: 'circle', x: 0, label: 'B', 'date of birth': '+1501-01-01T00:00:00Z' },
      ],
      [],
    );
    const a = assigned.positions.get('a');
    const b = assigned.positions.get('b');
    expect(Math.abs(b.y - a.y)).toBeGreaterThanOrEqual(PERSON_SIZE_STYLE.height - 0.5);
    expect(assigned.maxNudge).toBeLessThanOrEqual(TIMELINE_NUDGE + 1e-6);
    expect(yearBand(a.year)).toBe(yearBand(b.year));
    expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(TIMELINE_BAND_PX + TIMELINE_NUDGE + 1e-6);
  });

  it('draws a bar from birth to death, side by side for overlapping lives', () => {
    const at = (id, birth, death, extra = {}) => ({
      id, x: 0, birth, imputed: false, death, halfWidth: 60, ...extra,
    });
    const year = (time, precision = 9) => ({ time: `${time}-01-01T00:00:00Z`, precision });
    const bars = Object.fromEntries(lifespanBars([
      at('father', 1500, year('1560')),
      at('son', 1530, year('1590')),
      at('decade', 969, year('1014', 8), { imputed: true }),
      at('bce', -1420, year('-1370', 8)),
      at('unknown', 1700, undefined),
      at('century', 1700, year('1701', 7)),
      at('impossible', 1143, year('1569'), { imputed: true }),
      at('living', 1980, undefined),
    ], 2026).map((bar) => [bar.id, bar]));
    expect(Object.keys(bars).sort()).toEqual(['bce', 'decade', 'father', 'living', 'son']);
    expect([bars.father.y1, bars.father.y2]).toEqual([1500, 1560].map((y) => y * TIMELINE_PX_PER_YEAR));
    expect(bars.father.dashed).toBe(false);
    expect(bars.father.x).toBeLessThan(-60);
    expect(bars.son.x).toBeLessThan(bars.father.x - 5);
    expect(bars.decade).toMatchObject({ y2: 1015 * TIMELINE_PX_PER_YEAR, dashed: true });
    // Stored as 1371 BCE, labelled 1370s BCE, so the middle is 1375 BCE.
    expect(bars.bce.y2).toBe(-1374 * TIMELINE_PX_PER_YEAR);
    expect(bars.living.y2).toBe(2026 * TIMELINE_PX_PER_YEAR);
  });

  it('reads and writes the layout choice inside try/catch', () => {
    const store = new Map();
    const storage = {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, value),
    };
    expect(readLayoutMode(storage)).toBe('generations');
    writeLayoutMode('timeline', storage);
    expect(readLayoutMode(storage)).toBe('timeline');
    writeLayoutMode('generations', storage);
    expect(readLayoutMode(storage)).toBe('generations');
    const blocked = {
      getItem() { throw new Error('blocked'); },
      setItem() { throw new Error('blocked'); },
    };
    expect(readLayoutMode(blocked)).toBe('generations');
    expect(() => writeLayoutMode('timeline', blocked)).not.toThrow();
  });
});

describe('timeline criteria on royalty payloads', () => {
  beforeEach(() => {
    clearLayoutCache();
  });

  it('checks England and England plus France, including the toggle budget', () => {
    const england = place(['England']);
    let started = performance.now();
    const englandAssigned = assignTimelineY(england.nodes, england.edges);
    const englandMs = performance.now() - started;
    expectOnScale(englandAssigned);
    expect(englandMs).toBeLessThan(500);
    summarize('England', englandAssigned, englandMs);

    const both = place(['England', 'France']);
    started = performance.now();
    const bothAssigned = assignTimelineY(both.nodes, both.edges);
    const bothMs = performance.now() - started;
    expectOnScale(bothAssigned);
    expect(bothMs).toBeLessThan(500);
    summarize('England+France', bothAssigned, bothMs);
  }, 180000);

  it('keeps same-band monarchs together for England plus France at look-back 3', () => {
    const placed = place(['England', 'France'], { includeSiblings: false, maxDepth: 3 });
    const started = performance.now();
    const assigned = assignTimelineY(placed.nodes, placed.edges);
    expectOnScale(assigned);
    expectSameBand(placed.nodes, assigned);
    summarize('England+France look-back 3', assigned, performance.now() - started);
  }, 180000);

  it('gives the Old Kingdom no NaN positions and lists imputation drift', () => {
    const placed = place(['Egypt_Old_Kingdom']);
    const started = performance.now();
    const assigned = assignTimelineY(placed.nodes, placed.edges);
    expectOnScale(assigned);
    const years = [...assigned.positions.values()].map((placedNode) => placedNode.year);
    expect(years.some((year) => year < 0)).toBe(true);
    summarize('Egypt_Old_Kingdom', assigned, performance.now() - started);
  }, 180000);
});
