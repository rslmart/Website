// Timeline y-assignment for the RoyalTree. dagre (and the couple row) keep
// each node's x. This module only chooses y.
//
// S is 8px per year: the same scale packComponents uses to shift a component
// by its median year (200px of rank spacing over a 25-year generation).
// A row band is 25 years, so 200px. A collision may move a node down by at
// most one nudge step, which is the person height plus dagre's rank spacing.

import { decadeMiddle, formatDate } from './formatDate';
import { extractYear } from './RoyalTreeUtils';
import {
  DAGRE_OPTIONS,
  MARRIAGE_SIZE_STYLE,
  MONARCH_SIZE_STYLE,
  PERSON_SIZE_STYLE,
} from './royalTreeLayout';

export const TIMELINE_PX_PER_YEAR = 8;
export const TIMELINE_GENERATION_YEARS = 25;
export const TIMELINE_NUDGE = PERSON_SIZE_STYLE.height + DAGRE_OPTIONS.rankSep;
export const TIMELINE_BAND_PX = TIMELINE_GENERATION_YEARS * TIMELINE_PX_PER_YEAR;
export const LAYOUT_MODE_KEY = 'royaltreeLayoutMode';

const DRIFT_YEARS = TIMELINE_GENERATION_YEARS;
const DRIFT_STEPS = 4;

export function yearBand(year) {
  return Math.floor(year / TIMELINE_GENERATION_YEARS);
}

export function readLayoutMode(storage) {
  try {
    const store = storage ?? globalThis.localStorage;
    if (!store) return 'generations';
    return store.getItem(LAYOUT_MODE_KEY) === 'timeline' ? 'timeline' : 'generations';
  } catch (e) {
    return 'generations';
  }
}

export function writeLayoutMode(mode, storage) {
  try {
    const store = storage ?? globalThis.localStorage;
    if (!store) return;
    store.setItem(LAYOUT_MODE_KEY, mode === 'timeline' ? 'timeline' : 'generations');
  } catch (e) {
    // Private mode and blocked storage leave the in-memory choice in place.
  }
}

// Astronomical year 0 is 1 BCE, and −43 is 44 BCE, matching formatDate.
export function formatAxisYear(astro) {
  const year = Number(astro);
  if (!Number.isFinite(year)) return '';
  if (year > 0) return String(year);
  return `${1 - year} BCE`;
}

export function formatImputedYear(astro) {
  const text = formatAxisYear(Math.round(Number(astro)));
  return text ? `~${text}` : '~';
}

export function labelWithImputedBirth(label, deathValue, astroYear) {
  const name = String(label ?? '').split('\n')[0];
  return `${name}\n${formatImputedYear(astroYear)}-${formatDate(deathValue)}`;
}

function addTo(map, key, value) {
  if (key == null || value == null || key === value) return;
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(value);
}

function halfBox(node) {
  if (node.type === 'marriage') {
    return { hw: MARRIAGE_SIZE_STYLE.width / 2, hh: MARRIAGE_SIZE_STYLE.height / 2 };
  }
  if (node.monarch) {
    return { hw: MONARCH_SIZE_STYLE.width / 2, hh: MONARCH_SIZE_STYLE.height / 2 };
  }
  return { hw: PERSON_SIZE_STYLE.width / 2, hh: PERSON_SIZE_STYLE.height / 2 };
}

// Parent and child links between people. A marriage node is the join, not a
// person: spouses point at it, and it points at the children.
function peopleLinks(nodes, edges) {
  const type = new Map(nodes.map((node) => [node.id, node.type]));
  const spouses = new Map();
  const kids = new Map();
  const parents = new Map();
  const children = new Map();

  edges.forEach((edge) => {
    if (edge.relation === 'succession' || edge.relation === 'sibling') return;
    const sourceType = type.get(edge.source);
    const targetType = type.get(edge.target);
    if (targetType === 'marriage' && sourceType !== 'marriage') {
      addTo(spouses, edge.target, edge.source);
    } else if (sourceType === 'marriage' && targetType !== 'marriage') {
      addTo(kids, edge.source, edge.target);
    } else if (sourceType !== 'marriage' && targetType !== 'marriage') {
      addTo(parents, edge.target, edge.source);
      addTo(children, edge.source, edge.target);
    }
  });

  kids.forEach((childIds, marriageId) => {
    const spouseIds = spouses.get(marriageId);
    if (!spouseIds) return;
    childIds.forEach((childId) => {
      spouseIds.forEach((spouseId) => {
        addTo(parents, childId, spouseId);
        addTo(children, spouseId, childId);
      });
    });
  });

  return { parents, children, spouses, kids };
}

function knownYear(node) {
  if (node.type === 'marriage') return null;
  const year = extractYear(node['date of birth']);
  return Number.isFinite(year) ? year : null;
}

function assignFromParents(people, years, imputed, parents) {
  let changed = true;
  while (changed) {
    changed = false;
    people.forEach((node) => {
      if (years.has(node.id)) return;
      const known = [];
      (parents.get(node.id) || []).forEach((parentId) => {
        const year = years.get(parentId);
        if (year != null) known.push(year);
      });
      if (!known.length) return;
      years.set(node.id, Math.max(...known) + TIMELINE_GENERATION_YEARS);
      imputed.set(node.id, 'parent');
      changed = true;
    });
  }
}

function assignFromChildren(people, years, imputed, children) {
  let changed = true;
  while (changed) {
    changed = false;
    people.forEach((node) => {
      if (years.has(node.id)) return;
      const known = [];
      (children.get(node.id) || []).forEach((childId) => {
        const year = years.get(childId);
        if (year != null) known.push(year);
      });
      if (!known.length) return;
      years.set(node.id, Math.min(...known) - TIMELINE_GENERATION_YEARS);
      imputed.set(node.id, 'child');
      changed = true;
    });
  }
}

function medianYear(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

// Disagreement with a known birth year a few generations away. The path used
// to impute is exact (±25 per step). Drift is another dated relative who does
// not agree, or a person with no dated relative within that window.
function driftFor(id, years, imputed, parents, children, labelOf) {
  const q = [[id, 0, 0]];
  const seen = new Set([id]);
  let worst = null;
  let found = false;
  while (q.length) {
    const [cur, steps, gen] = q.shift();
    if (steps > DRIFT_STEPS) continue;
    if (cur !== id && years.has(cur) && !imputed.has(cur)) {
      found = true;
      const expected = years.get(cur) - gen * TIMELINE_GENERATION_YEARS;
      const delta = years.get(id) - expected;
      if (!worst || Math.abs(delta) > Math.abs(worst.delta)) {
        worst = {
          anchor: cur,
          anchorYear: years.get(cur),
          steps,
          delta,
        };
      }
      continue;
    }
    if (steps >= DRIFT_STEPS) continue;
    (parents.get(cur) || []).forEach((parentId) => {
      if (seen.has(parentId)) return;
      seen.add(parentId);
      q.push([parentId, steps + 1, gen - 1]);
    });
    (children.get(cur) || []).forEach((childId) => {
      if (seen.has(childId)) return;
      seen.add(childId);
      q.push([childId, steps + 1, gen + 1]);
    });
  }
  if (!found) {
    return {
      id,
      label: labelOf(id),
      year: years.get(id),
      source: imputed.get(id),
      kind: 'no-anchor',
      delta: null,
      steps: null,
    };
  }
  if (Math.abs(worst.delta) <= DRIFT_YEARS) return null;
  return {
    id,
    label: labelOf(id),
    year: years.get(id),
    source: imputed.get(id),
    kind: 'anchor',
    ...worst,
  };
}

function nudgeDown(items) {
  const cell = 200;
  const maxSweeps = 8;
  for (let sweep = 0; sweep < maxSweeps; sweep += 1) {
    let moved = false;
    const bins = new Map();
    items.forEach((item) => {
      const key = Math.floor(item.x / cell);
      const list = bins.get(key);
      if (list) list.push(item);
      else bins.set(key, [item]);
    });
    bins.forEach((list, key) => {
      const neighbor = bins.get(key + 1);
      const group = neighbor ? list.concat(neighbor) : list;
      group.sort((a, b) => a.y - b.y || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      for (let i = 0; i < group.length; i += 1) {
        const above = group[i];
        for (let j = i + 1; j < group.length; j += 1) {
          const below = group[j];
          if (below.y - above.y >= above.hh + below.hh - 0.5) break;
          if (Math.abs(above.x - below.x) >= above.hw + below.hw - 0.5) continue;
          const overlap = above.hh + below.hh - (below.y - above.y);
          const next = Math.min(below.ideal + TIMELINE_NUDGE, below.y + overlap);
          if (next > below.y + 0.01) {
            below.y = next;
            moved = true;
          }
        }
      }
    });
    if (!moved) break;
  }
}

/**
 * @param {Array<{id: string, x: number, type?: string, monarch?: boolean, label?: string}>} nodes
 * @param {Array<{source: string, target: string, relation?: string}>} edges
 */
export function assignTimelineY(nodes, edges) {
  const links = peopleLinks(nodes, edges);
  const people = nodes.filter((node) => node.type !== 'marriage');
  const years = new Map();
  const imputed = new Map();

  people.forEach((node) => {
    const year = knownYear(node);
    if (year != null) years.set(node.id, year);
  });

  // Parent + 25 wins over child − 25. A later parent pass picks up people
  // whose only dated relative was reached through a child.
  assignFromParents(people, years, imputed, links.parents);
  assignFromChildren(people, years, imputed, links.children);
  assignFromParents(people, years, imputed, links.parents);

  const anchored = [];
  years.forEach((year, id) => {
    if (!imputed.has(id)) anchored.push(year);
  });
  const fallback = medianYear(anchored);
  people.forEach((node) => {
    if (years.has(node.id)) return;
    years.set(node.id, fallback);
    imputed.set(node.id, 'fallback');
  });

  nodes.forEach((node) => {
    if (node.type !== 'marriage') return;
    const spouseYears = [];
    (links.spouses.get(node.id) || []).forEach((spouseId) => {
      const year = years.get(spouseId);
      if (year != null) spouseYears.push(year);
    });
    if (spouseYears.length) {
      const sum = spouseYears.reduce((total, year) => total + year, 0);
      years.set(node.id, sum / spouseYears.length);
      imputed.set(node.id, 'spouses');
      return;
    }
    const childYears = [];
    (links.kids.get(node.id) || []).forEach((childId) => {
      const year = years.get(childId);
      if (year != null) childYears.push(year);
    });
    if (childYears.length) {
      years.set(node.id, Math.min(...childYears) - TIMELINE_GENERATION_YEARS);
      imputed.set(node.id, 'child');
      return;
    }
    years.set(node.id, fallback);
    imputed.set(node.id, 'fallback');
  });

  const labelOf = (id) => {
    const node = nodes.find((item) => item.id === id);
    return String(node?.label || id).split('\n')[0];
  };
  const drift = [];
  people.forEach((node) => {
    if (!imputed.has(node.id)) return;
    const row = driftFor(node.id, years, imputed, links.parents, links.children, labelOf);
    if (row) drift.push(row);
  });

  const items = nodes.map((node) => {
    const year = years.get(node.id);
    const safeYear = Number.isFinite(year) ? year : 0;
    const ideal = safeYear * TIMELINE_PX_PER_YEAR;
    const box = halfBox(node);
    return {
      id: node.id,
      x: Number.isFinite(node.x) ? node.x : 0,
      y: Number.isFinite(ideal) ? ideal : 0,
      ideal: Number.isFinite(ideal) ? ideal : 0,
      year: safeYear,
      imputed: imputed.has(node.id),
      source: imputed.get(node.id) || null,
      hw: box.hw,
      hh: box.hh,
    };
  });
  nudgeDown(items);

  const positions = new Map();
  let maxNudge = 0;
  const bySource = { parent: 0, child: 0, fallback: 0 };
  const typeOf = new Map(nodes.map((node) => [node.id, node.type]));
  items.forEach((item) => {
    const shift = Math.abs(item.y - item.ideal);
    if (shift > maxNudge) maxNudge = shift;
    if (!Number.isFinite(item.y)) item.y = 0;
    positions.set(item.id, {
      y: item.y,
      year: item.year,
      imputed: item.imputed,
      source: item.source,
    });
    if (typeOf.get(item.id) !== 'marriage' && item.source && bySource[item.source] != null) {
      bySource[item.source] += 1;
    }
  });

  let imputedPeople = 0;
  let imputedMarriages = 0;
  nodes.forEach((node) => {
    if (!imputed.has(node.id)) return;
    if (node.type === 'marriage') imputedMarriages += 1;
    else imputedPeople += 1;
  });

  return {
    s: TIMELINE_PX_PER_YEAR,
    nudge: TIMELINE_NUDGE,
    bandYears: TIMELINE_GENERATION_YEARS,
    bandPx: TIMELINE_BAND_PX,
    positions,
    imputedPeople,
    imputedMarriages,
    bySource,
    drift,
    maxNudge,
  };
}

// Lifespan bars, drawn beside each portrait in Timeline. A bar runs from the
// birth year to the death year on the same scale as the ruler, so it starts at
// the true year even when the portrait was nudged down.
const LIFESPAN_GAP = 9;
const LIFESPAN_LANE = 11;
const LIFESPAN_LANES = 4;
const MAX_AGE = 110;

// The year of death, or the middle of the decade when only that is known.
function deathYear(value) {
  const year = extractYear(value);
  if (year != null) return { year, approximate: false };
  if (value?.precision === 8) {
    const stored = extractYear(value.time);
    if (stored != null) return { year: decadeMiddle(stored), approximate: true };
  }
  return null;
}

/**
 * @param {Array<{id, x, birth: number, imputed: boolean, death, halfWidth: number}>} people
 *   birth is the year the person is placed at; death is the raw record value.
 * @param {number} thisYear the end of the bar for someone still living.
 * @returns {Array<{id, x, y1, y2, dashed: boolean}>} x is relative to the person, so the bar
 *   follows a dragged portrait. No bar when the end is unknown
 *   or the life would be impossibly long.
 */
export function lifespanBars(people, thisYear = new Date().getFullYear()) {
  const placed = [];
  const columns = new Map();
  [...people].sort((a, b) => a.birth - b.birth).forEach((person) => {
    let end = person.death ? deathYear(person.death) : null;
    if (!person.death && !person.imputed && thisYear - person.birth <= MAX_AGE) {
      end = { year: thisYear, approximate: false };
    }
    // A longer life than that means one of the two years is wrong.
    if (!end || end.year <= person.birth || end.year - person.birth > MAX_AGE) return;
    const y1 = person.birth * TIMELINE_PX_PER_YEAR;
    const y2 = end.year * TIMELINE_PX_PER_YEAR;
    // Step outwards past the bars of others in the same column, such as a father
    // whose life overlaps his son's.
    const free = (x) => [-1, 0, 1].every((step) => (columns.get(Math.floor(x / LIFESPAN_LANE) + step) || [])
      .every((bar) => Math.abs(bar.x - x) >= LIFESPAN_LANE - 1 || bar.y2 < y1 || bar.y1 > y2));
    let x = person.x - person.halfWidth - LIFESPAN_GAP;
    for (let lane = 1; lane < LIFESPAN_LANES && !free(x); lane += 1) x -= LIFESPAN_LANE;
    const key = Math.floor(x / LIFESPAN_LANE);
    if (columns.has(key)) columns.get(key).push({ x, y1, y2 });
    else columns.set(key, [{ x, y1, y2 }]);
    placed.push({ id: person.id, x: x - person.x, y1, y2, dashed: person.imputed || end.approximate });
  });
  return placed;
}
