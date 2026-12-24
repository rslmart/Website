// @vitest-environment node
// Family layout (house views): siblings together, one place per
// person, no overlapping bodies, men left, and awkward data that must not crash.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { convertToChart, mergeMonarchies, DEFAULT_BRIDGE_OPTIONS, DEFAULT_VISIBLE_RANKS } from './RoyalTreeUtils';
import { familyLayout } from './familyLayout';
import {
  assignLayoutBands, clearLayoutCache, layoutGraph, positionsById, toLayoutElements,
  MARRIAGE_SIZE_STYLE, MONARCH_SIZE_STYLE, PERSON_SIZE_STYLE,
} from './royalTreeLayout';

vi.unmock('cytoscape');
vi.unmock('cytoscape-dagre');

const ROYALTY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/royalty');

function layoutElements(names, ranks = { visibleRanks: DEFAULT_VISIBLE_RANKS }) {
  const payloads = names.map(name => JSON.parse(gunzipSync(readFileSync(path.join(ROYALTY, `${name}.json.gz`)))));
  const merged = mergeMonarchies(payloads, names, DEFAULT_BRIDGE_OPTIONS, ranks);
  const chart = convertToChart(merged.data, merged.highlightedNodes, merged.sharedNodes, merged.nodeMonarchyIndex,
      merged.successionEdges, true, merged.memberFlag, merged.branchOf);
  const all = [
    ...chart.nodes.map(n => ({ group: 'nodes', data: { ...n } })),
    ...chart.edges.map(e => ({ group: 'edges', data: { ...e } })),
  ];
  assignLayoutBands(all);
  return toLayoutElements(all.filter(el => el.data.relation !== 'succession'));
}

// Outer body box, as the page draws it (padding 10, border included).
function box(node, p) {
  const size = node.type === 'marriage' ? MARRIAGE_SIZE_STYLE : (node.monarch ? MONARCH_SIZE_STYLE : PERSON_SIZE_STYLE);
  const pad = node.type === 'marriage' ? 0 : 10;
  const w = size.width / 2 + pad + size['border-width'] / 2;
  const h = size.height / 2 + pad + size['border-width'] / 2;
  return { x1: p.x - w, x2: p.x + w, y1: p.y - h, y2: p.y + h };
}

function overlaps(nodes, pos) {
  const boxes = nodes.map(n => box(n, pos.get(n.id))).sort((a, b) => a.x1 - b.x1);
  let count = 0;
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length && boxes[j].x1 < boxes[i].x2; j += 1) {
      if (boxes[j].y1 < boxes[i].y2 && boxes[i].y1 < boxes[j].y2) count += 1;
    }
  }
  return count;
}

function familyPositions(elements) {
  clearLayoutCache();
  const result = layoutGraph(elements, { couple: 'family' });
  const pos = positionsById(result);
  // Each component on its own: offset them so boxes from different
  // components never meet (packComponents does this on the page).
  let dx = 0;
  result.components.forEach(({ ids }) => {
    const xs = ids.map(id => pos.get(id).x);
    const shift = dx - Math.min(...xs);
    ids.forEach(id => { pos.get(id).x += shift; });
    dx += Math.max(...xs) - Math.min(...xs) + 1000;
  });
  return pos;
}

const node = (id, sex, dob, extra = {}) => ({ id, type: 'person', sex, dob, label: id, ...extra });
const mark = (a, b) => ({ id: `${a}+${b}`, type: 'marriage' });
const wed = (a, b) => [{ source: a, target: `${a}+${b}` }, { source: b, target: `${a}+${b}` }];
const child = (a, b, c) => ({ source: `${a}+${b}`, target: c });

describe('familyLayout', () => {
  it('keeps siblings together by birth year, men left of their wives', () => {
    const nodes = [
      node('Dad', 'male', '1650'), node('Mum', 'female', '1655'), mark('Dad', 'Mum'),
      node('Kid2', 'male', '1702'), node('Kid1', 'female', '1700'), node('Kid3', 'male', '1705'),
      node('Wife2', 'female', '1704'), mark('Kid2', 'Wife2'),
      node('InLawDad', 'male', '1660'), node('InLawMum', 'female', '1662'), mark('InLawDad', 'InLawMum'),
      node('Uncle', 'male', '1652'), node('Gran', 'female', '1620'),
    ];
    const edges = [
      ...wed('Dad', 'Mum'), child('Dad', 'Mum', 'Kid1'), child('Dad', 'Mum', 'Kid2'), child('Dad', 'Mum', 'Kid3'),
      ...wed('Kid2', 'Wife2'), ...wed('InLawDad', 'InLawMum'), child('InLawDad', 'InLawMum', 'Wife2'),
      { source: 'Gran', target: 'Dad' }, { source: 'Gran', target: 'Uncle' },
    ];
    const pos = familyLayout(nodes, edges);
    const kids = ['Kid1', 'Kid2', 'Kid3'];
    expect(new Set(kids.map(k => pos.get(k).y)).size).toBe(1);
    expect(kids.map(k => pos.get(k).x)).toEqual([...kids.map(k => pos.get(k).x)].sort((a, b) => a - b));
    const row = pos.get('Kid1').y;
    const lo = pos.get('Kid1').x;
    const hi = pos.get('Kid3').x;
    const between = nodes.filter(n => n.type === 'person' && !kids.includes(n.id) && n.id !== 'Wife2'
        && pos.get(n.id).y === row && pos.get(n.id).x > lo && pos.get(n.id).x < hi);
    expect(between.map(n => n.id)).toEqual([]);
    expect(pos.get('Kid2').x).toBeLessThan(pos.get('Wife2').x);
    expect(pos.get('Kid2+Wife2').x).toBeGreaterThan(pos.get('Kid2').x);
    expect(pos.get('Kid2+Wife2').x).toBeLessThan(pos.get('Wife2').x);
    expect(pos.get('Dad').y).toBe(pos.get('Uncle').y);
    expect(pos.get('InLawDad').y).toBe(pos.get('Dad').y);
    expect(overlaps(nodes, pos)).toBe(0);
  });

  it.each([
    [['House_of_Habsburg']],
    [['House_of_Wittelsbach']],
    [['House_of_Habsburg', 'House_of_Habsburg_Lorraine']],
  ])('places everyone once, without overlaps and with men on the left, on %j', (names) => {
    const elements = layoutElements(names);
    const nodes = elements.filter(el => el.group === 'nodes').map(el => el.data);
    const pos = familyPositions(elements);
    nodes.forEach(n => {
      expect(Number.isFinite(pos.get(n.id)?.x) && Number.isFinite(pos.get(n.id)?.y)).toBe(true);
    });
    expect(overlaps(nodes, pos)).toBe(0);
    const sexOf = new Map(nodes.map(n => [n.id, n.sex]));
    const spouses = new Map();
    elements.filter(el => el.group === 'edges').forEach(({ data: { source, target } }) => {
      if (nodes.find(n => n.id === target)?.type !== 'marriage') return;
      spouses.set(target, [...(spouses.get(target) || []), source]);
    });
    let couples = 0;
    spouses.forEach((pair, m) => {
      if (pair.length !== 2 || pair[0] === pair[1]) return; // a self-link has no pair
      couples += 1;
      const [a, b] = pair;
      expect(pos.get(a).y).toBe(pos.get(b).y);
      expect(pos.get(m).y).toBe(pos.get(a).y);
      const man = pair.find(id => sexOf.get(id) === 'male');
      const woman = pair.find(id => sexOf.get(id) === 'female');
      if (man && woman) expect(pos.get(man).x).toBeLessThan(pos.get(woman).x);
      const [left, right] = [pos.get(a).x, pos.get(b).x].sort((p, q) => p - q);
      expect(pos.get(m).x).toBeGreaterThan(left);
      expect(pos.get(m).x).toBeLessThan(right);
    });
    expect(couples).toBeGreaterThan(40);
  });

  it('keeps a parent above their child when a parent cycle elsewhere is cut', () => {
    // Every Carolingian and connecting relative: Robert I of France once
    // landed below his daughter Adela.
    const elements = layoutElements(['Carolingian_dynasty'], { visibleRanks: [0, 1, 2, 3, 4, 5, 6], allRelatives: true });
    const pos = familyPositions(elements);
    expect(pos.get('Q208082').y).toBeLessThan(pos.get('Q6051215').y);
  });

  it('survives remarried spouses, cousin and sibling marriages, cycles and loose parts', () => {
    const nodes = [
      node('A', 'male'), node('B', 'female'), node('C', 'female'), node('D', 'male'), node('E', 'male'),
      mark('A', 'B'), mark('A', 'C'), mark('D', 'B'), mark('E', 'C'), mark('D', 'C'),
      node('Bro', 'male', '1700'), node('Sis', 'female', '1702'), mark('Bro', 'Sis'), node('Inbred', 'male', '1730'),
      node('Lone', 'female'), node('LoneKid', 'male'),
      node('Sib1', 'male'), node('Sib2', 'female'),
      node('X', 'male'), node('Y', 'female'),
      node('Self', 'male'), mark('Self', 'Self'),
      node('Half', 'female'), mark('Half', 'Gone'),
      node('Odd', undefined), node('Island', 'female'),
    ];
    const edges = [
      ...wed('A', 'B'), ...wed('A', 'C'), ...wed('D', 'B'), ...wed('E', 'C'), ...wed('D', 'C'),
      child('A', 'B', 'Bro'), child('A', 'B', 'Sis'), ...wed('Bro', 'Sis'), child('Bro', 'Sis', 'Inbred'),
      { source: 'Lone', target: 'LoneKid' },
      { source: 'Sib1', target: 'Sib2', relation: 'sibling' },
      { source: 'X', target: 'Y' }, { source: 'Y', target: 'X' },
      { source: 'Self', target: 'Self+Self' },
      { source: 'Half', target: 'Half+Gone' },
      { source: 'Odd', target: 'Island', relation: 'sibling' },
      { source: 'Missing', target: 'A' },
    ];
    const pos = familyLayout(nodes, edges);
    nodes.forEach(n => expect(Number.isFinite(pos.get(n.id)?.x)).toBe(true));
    expect(pos.get('Sib1').y).toBe(pos.get('Sib2').y);
    expect(pos.get('Inbred').y).toBeGreaterThan(pos.get('Bro').y);
    expect(pos.get('LoneKid').y).toBeGreaterThan(pos.get('Lone').y);
    ['A', 'B', 'C', 'D', 'E'].forEach(id => expect(pos.get(id).y).toBe(pos.get('A').y));
    const placed = nodes.map(n => pos.get(n.id)).map(p => `${p.x},${p.y}`);
    expect(new Set(placed).size).toBe(placed.length);
  });
});
