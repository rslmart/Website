import { formatDate } from './formatDate';
import { parseYear } from './royalTreeLayout';

// Signed astronomical year for reign bars. The timeline layout reuses this
// helper. A "+YYYY-..." or "-YYYY-..." timestamp uses the same rule as
// parseYear in royalTreeLayout.js. An object that carries precision uses
// parseYear, so a millennium, century or decade stays null while a year or a
// finer date, including a BCE year, stays that year. An object with a time
// and no precision still uses that time. A missing value, a blank string, or
// a tie with no single time is null.
export function extractYear(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'object') {
    if (value.precision != null) return parseYear(value);
    if (typeof value.time === 'string') return extractYear(value.time);
    return null;
  }
  const text = String(value).trim();
  if (!text) return null;
  const body = text.replace(/^[+-]/, '').split('-')[0];
  const year = parseInt(body, 10);
  if (Number.isNaN(year)) return null;
  return text.startsWith('-') ? -year : year;
}

function getMarriageName(father, mother) {
  return [father, mother].sort().join('');
}

function isSpouse(person, id) {
  return Array.isArray(person.spouse) && person.spouse.includes(id);
}

function getMarriageLabel(father, mother) {
  return [father, mother].sort().join(' + ');
}

export function createLabel(person) {
  const birth = formatDate(person['date of birth']);
  const death = formatDate(person['date of death']);
  return `${person.label}\n${birth}-${death}`;
}

// Birth–death text for a search result. Both sides unknown is blank, so the
// list does not fill up with "?–?" rows.
export function searchDates(person) {
  const birth = formatDate(person?.['date of birth']);
  const death = formatDate(person?.['date of death']);
  if (birth === '?' && death === '?') return '';
  return `${birth}–${death}`;
}

// Search zoom uses this. prefers-reduced-motion jumps to the person instead
// of running the Cytoscape animation.
export function prefersReducedMotion() {
  return typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function zoomAnimationMs(ms = 500) {
  return prefersReducedMotion() ? 0 : ms;
}

// Border color used to flag people who appear in more than one of the selected
// monarchies (i.e. the points where two dynasties connect).
const SHARED_NODE_COLOR = '#ff8c00';

// One {male, female} pair per selected monarchy so several kingdoms can be told
// apart at a glance: males stay in the blue family, females in the red family,
// and each monarchy gets a distinct shade. Indexed by selection order; wraps if
// more monarchies are selected than there are entries.
export const MONARCHY_COLORS = [
  { male: '#2563eb', female: '#dc2626' }, // blue / red
  { male: '#93c5fd', female: '#fca5a5' }, // light blue / light red
  { male: '#1e3a8a', female: '#7f1d1d' }, // navy / maroon
  { male: '#38bdf8', female: '#f472b6' }, // sky / pink
  { male: '#818cf8', female: '#fb7185' }, // indigo / rose
  { male: '#0e7490', female: '#be123c' }, // teal / crimson
];

// Fallback used for marriage-edge strokes (not tied to a specific monarchy).
const SEX_COLORS = { male: 'blue', female: 'red' };

export function monarchyColors(index) {
  return MONARCHY_COLORS[((index % MONARCHY_COLORS.length) + MONARCHY_COLORS.length) % MONARCHY_COLORS.length];
}

// Portraits are small WebP copies of Wikimedia Commons images, self-hosted in
// the project's S3 bucket (served via CloudFront at makoa.link) under
// monarchy-small/<Qid>.webp. Data/buildMonarchImages.py makes them and writes
// public/royalty/portraits.gz, the Q-IDs that have one. The page loads
// that list with setPortraitIds before the first chart, and only listed people
// get a portrait; everyone else keeps their solid fill colour.
const MONARCH_IMAGE_BASE = 'https://makoa.link/monarchy-small';
let portraitIds = new Set();

export function setPortraitIds(ids) {
  portraitIds = new Set(Array.isArray(ids) ? ids : []);
}

export function monarchImageUrl(id) {
  return `${MONARCH_IMAGE_BASE}/${id}.webp`;
}

// Stroke for succession ("crown passed") edges - a regal gold, distinct from
// the blue/red bloodline palette.
export const SUCCESSION_EDGE_COLOR = '#d4af37';

// Line colours, one per house in order of appearance. Each keeps at least 3:1
// contrast with the light canvas, and none is close to the succession gold.
export const HOUSE_LINE_COLORS = [
  '#e6194B', '#15803d', '#4363d8', '#c2410c', '#0284c7', '#c026d3', '#8c2f5b', '#0f766e',
  '#7c3aed', '#9A6324', '#6b7f00', '#800000', '#3f6212', '#000075', '#475569', '#000000',
];

// Lines in a single house outside every branch.
const TRUNK_LINE_COLOR = '#475569';

export function convertToChart(
    data,
    highlightedNodes,
    sharedNodes = new Set(),
    nodeMonarchyIndex = {},
    successionEdges = [],
    showSuccession = false,
    memberFlag = null,
    branchOf = null,
) {
  const highlightedNodeSet = new Set(highlightedNodes);
  const nodeSet = new Set();
  const edges = [];
  const nodes = [];

  Object.values(data).forEach(person => {
    // Shared nodes (in 2+ selected monarchies) take precedence so the
    // connection points stand out; then succession members, then everyone else.
    const isShared = sharedNodes.has(person.id);
    const isHighlighted = highlightedNodeSet.has(person.id);
    // A bridge/connector node exists only to link members; de-emphasize it so
    // the actual members read as the subject. (memberFlag null => treat all as
    // members, e.g. the single-monarchy view.)
    const isBridge = memberFlag ? !memberFlag.has(person.id) : false;
    const sex = person["sex or gender"];
    const palette = monarchyColors(nodeMonarchyIndex[person.id] || 0);
    // Create person node. `band` is the layout column: the first selected
    // monarchy that contains this person. Shared people keep that one band.
    const node = {
      ...person,
      band: nodeMonarchyIndex[person.id] ?? 0,
      type: 'circle',
      size: 80,
      isBridge,
      label: createLabel(person),
      ...(isHighlighted ? { monarch: true } : {}),
      labelCfg: { position: "bottom" },
      style: {
        fill: sex ? palette[sex] : undefined,
        stroke: isShared ? SHARED_NODE_COLOR
            : (isHighlighted ? '#e7e312' : (isBridge ? '#999' : 'black')),
        opacity: (isShared || isHighlighted) ? 1 : (isBridge ? 0.55 : 0.9),
        lineWidth: 5
      }
    };

    if (portraitIds.has(person.id)) {
      node.icon = {
        img: monarchImageUrl(person.id),
        width: 45,
        height: 70,
        show: true
      };
    }

    nodes.push(node);
    nodeSet.add(node.id); // Track all nodes immediately

    // Process spouses
    if (Array.isArray(person.spouse)) {
      person.spouse.forEach(spouseId => {
        if (!data[spouseId]) return;

        const marriageName = getMarriageName(person.id, spouseId);
        if (!nodeSet.has(marriageName)) {
          const spouse = data[spouseId];
          nodes.push({
            id: marriageName,
            label: getMarriageLabel(person.label, spouse.label),
            type: 'marriage',
            married: true,
          });
          nodeSet.add(marriageName);

          // Add edges once when creating marriage node
          edges.push({
            source: person.id,
            target: marriageName,
            couple: true,
            style: { stroke: SEX_COLORS[person["sex or gender"]] }
          });
          edges.push({
            source: spouseId,
            target: marriageName,
            couple: true,
            style: { stroke: SEX_COLORS[spouse["sex or gender"]] }
          });
        }
      });
    }

    // Process parents
    const motherId = person.mother;
    const fatherId = person.father;
    const hasMother = motherId && data[motherId];
    const hasFather = fatherId && data[fatherId];

    if (hasMother && hasFather) {
      const marriageName = getMarriageName(motherId, fatherId);
      if (!nodeSet.has(marriageName)) {
        nodes.push({
          id: marriageName,
          label: getMarriageLabel(data[motherId].label, data[fatherId].label),
          type: 'marriage',
          // Parents with no recorded marriage get a plain dot, not the rings.
          married: isSpouse(data[motherId], fatherId) || isSpouse(data[fatherId], motherId),
        });
        nodeSet.add(marriageName);

        // Add parent edges only once
        edges.push({
          source: motherId,
          target: marriageName,
          couple: true,
          style: { stroke: SEX_COLORS.female }
        });
        edges.push({
          source: fatherId,
          target: marriageName,
          couple: true,
          style: { stroke: SEX_COLORS.male }
        });
      }
      // Add child edge always
      edges.push({
        source: marriageName,
        target: person.id,
        style: { stroke: 'black' }
      });
    } else if (hasMother) {
      edges.push({
        source: motherId,
        target: person.id,
        style: { stroke: SEX_COLORS.female }
      });
    } else if (hasFather) {
      edges.push({
        source: fatherId,
        target: person.id,
        style: { stroke: SEX_COLORS.male }
      });
    }
  });

  // Sibling links. Only drawn when the pair doesn't already share a displayed
  // parent (otherwise the parent-child edges already connect them); this is what
  // makes sibling-mediated bridges visible when the common parent is missing.
  const siblingSeen = new Set();
  Object.values(data).forEach(person => {
    if (!Array.isArray(person.sibling)) return;
    person.sibling.forEach(sibId => {
      const sib = data[sibId];
      if (!sib) return;
      const key = [person.id, sibId].sort().join('|');
      if (siblingSeen.has(key)) return;
      siblingSeen.add(key);
      const sharesShownParent =
          (person.father && person.father === sib.father && data[person.father]) ||
          (person.mother && person.mother === sib.mother && data[person.mother]);
      if (sharesShownParent) return;
      edges.push({ source: person.id, target: sibId, relation: 'sibling', color: '#aaa' });
    });
  });

  // Final edge validation
  const validEdges = edges.filter(edge =>
      nodeSet.has(edge.source) && nodeSet.has(edge.target)
  );

  let familyColors = {}
  edges.forEach(edge => {
    var family = ""
    if (edge.source in data && 'family' in data[edge.source]) {
      family = data[edge.source]['family']
    }
    else if (edge.target in data && 'family' in data[edge.target]) {
      family = data[edge.target]['family']
    }
    if (family) {
      edge['family'] = family
      if (family in familyColors){
        edge['color'] = familyColors[family]
      }
      else {
        let color = HOUSE_LINE_COLORS[Object.keys(familyColors).length % HOUSE_LINE_COLORS.length];
        familyColors[family] = color
        edge['color'] = color
      }
    }
  })

  // A single house: lines take their branch's colour instead of the house's
  // one colour. A marriage takes the branch of either partner; a descent line
  // takes the child's branch, else the parents' marriage's. Lines outside
  // every branch (the trunk and small side lines) share a neutral slate.
  if (branchOf && Object.keys(branchOf).length) {
    const marriageBranch = {};
    validEdges.forEach(edge => {
      if (edge.couple && branchOf[edge.source] != null) marriageBranch[edge.target] = branchOf[edge.source];
    });
    const branchColors = HOUSE_LINE_COLORS.filter(color => color !== TRUNK_LINE_COLOR);
    validEdges.forEach(edge => {
      if (edge.relation) return;
      const branch = edge.couple
          ? marriageBranch[edge.target]
          : (branchOf[edge.target] ?? marriageBranch[edge.source] ?? branchOf[edge.source]);
      edge.color = branch == null ? TRUNK_LINE_COLOR : branchColors[branch % branchColors.length];
    });
  }

  // Succession overlay: the crown passing from each monarch to the next. Added
  // after the family-color pass so they keep their gold stroke, and tagged so
  // the layout can ignore them (they connect monarchs across bloodlines and
  // would otherwise distort the genealogical ranking).
  if (showSuccession) {
    successionEdges.forEach(edge => {
      if (!nodeSet.has(edge.source) || !nodeSet.has(edge.target)) return;
      validEdges.push({
        source: edge.source,
        target: edge.target,
        relation: 'succession',
        monarchyIndex: edge.monarchyIndex,
        color: SUCCESSION_EDGE_COLOR,
      });
    });
  }

  return { nodes, edges: validEdges };
}

// ---------------------------------------------------------------------------
// Multi-monarchy merge with common-ancestor bridging.
//
// Each monarchy payload carries a compact `nodes` set (succession members +
// their parents) for the single-monarchy view, and optionally a richer
// `extendedNodes` set (the ancestors of its monarchs plus those ancestors'
// siblings, European monarchies only) used purely to reveal where dynasties
// connect when several are viewed together.
//
// When several monarchies are shown together we keep every monarchy's compact
// tree, then splice in ONLY the father/mother/sibling chains that connect those
// trees up to their shared relatives — not the whole neighborhoods — so the
// picture stays compact while the shared ancestry becomes visible.
// ---------------------------------------------------------------------------

// Default bridging knobs. European dynasties share a vast common pedigree, so
// pulling in every shared ancestor floods the view; instead we look only a few
// generations up (maxDepth) and, by default, along blood lines only. The user
// can widen both via the Connections controls.
export const DEFAULT_BRIDGE_OPTIONS = { includeSiblings: false, maxDepth: 2 };

// The relatives of a person we follow when bridging: parents always, and
// siblings only when asked (siblings add lateral links but explode the shared
// set, so they're opt-in).
function relativesOf(person, includeSiblings) {
  const out = [];
  if (person.father) out.push(person.father);
  if (person.mother) out.push(person.mother);
  if (includeSiblings && Array.isArray(person.sibling)) out.push(...person.sibling);
  return out;
}

// Upward closure from the start nodes, capped at maxDepth generations.
function relativeClosure(startIds, pool, includeSiblings, maxDepth) {
  const seen = new Set();
  let frontier = [];
  startIds.forEach(id => {
    if (pool[id] && !seen.has(id)) {
      seen.add(id);
      frontier.push(id);
    }
  });
  for (let depth = 0; depth < maxDepth && frontier.length; depth++) {
    const next = [];
    frontier.forEach(id => {
      const person = pool[id];
      if (!person) return;
      relativesOf(person, includeSiblings).forEach(rid => {
        if (rid && pool[rid] && !seen.has(rid)) {
          seen.add(rid);
          next.push(rid);
        }
      });
    });
    frontier = next;
  }
  return seen;
}

// Most-recent common ancestors: the first common node met walking up from the
// start nodes (we stop rather than climb the whole shared pedigree above it).
function frontierCommon(startIds, pool, includeSiblings, maxDepth, common) {
  const frontier = new Set();
  const seen = new Set();
  let level = [];
  startIds.forEach(id => {
    if (pool[id] && !seen.has(id)) {
      seen.add(id);
      level.push(id);
    }
  });
  for (let depth = 0; depth < maxDepth && level.length; depth++) {
    const next = [];
    level.forEach(id => {
      const person = pool[id];
      if (!person) return;
      relativesOf(person, includeSiblings).forEach(rid => {
        if (!rid || !pool[rid]) return;
        if (common.has(rid)) {
          frontier.add(rid); // stop: don't climb past a common ancestor
        } else if (!seen.has(rid)) {
          seen.add(rid);
          next.push(rid);
        }
      });
    });
    level = next;
  }
  return frontier;
}

// The chain nodes connecting a monarchy's members up to a frontier ancestor:
// start from the frontier and propagate down through the closure, keeping only
// nodes that actually lie on a member->frontier path (dead-end twigs dropped).
function usefulChainNodes(closure, pool, frontier, includeSiblings) {
  const useful = new Set();
  closure.forEach(id => {
    if (frontier.has(id)) useful.add(id);
  });
  let changed = true;
  while (changed) {
    changed = false;
    closure.forEach(id => {
      if (useful.has(id)) return;
      const person = pool[id];
      if (!person) return;
      if (relativesOf(person, includeSiblings).some(rid => useful.has(rid))) {
        useful.add(id);
        changed = true;
      }
    });
  }
  return useful;
}

function personListFrom(entries, monarchIds) {
  const monarchs = monarchIds || new Set();
  return entries
      .filter(([, person]) => person && person.label)
      .map(([qid, person]) => {
        const id = person.id || qid;
        return {
          id,
          label: person.label,
          dates: searchDates(person),
          monarch: monarchs.has(id) || monarchs.has(qid),
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
}

// Rank tiers, mirroring Ranks.py. Used by the house view to prune members to the
// important ones. Higher tier = higher rank.
export const RANK_TIERS = [
  { tier: 6, name: 'Emperor' },
  { tier: 5, name: 'King / Monarch' },
  { tier: 4, name: 'Grand Duke / Archduke / Khan' },
  { tier: 3, name: 'Duke' },
  { tier: 2, name: 'Prince / Margrave' },
  { tier: 1, name: 'Count / Baron' },
  { tier: 0, name: 'Other' },
];

// Default house rank filter: Duke and above (plus monarchs, always shown).
export const DEFAULT_VISIBLE_RANKS = [6, 5, 4, 3];

// Depth used to connect a house's shown members through their common ancestors.
// Generous because it's bounded by the (already depth-capped) house node pool.
const HOUSE_CONNECT_DEPTH = 8;

// Given a house's shown members and its node pool, return the members plus the
// ancestor nodes that connect them (most-recent common ancestors and the chains
// up to them). Treats each member as its own group and reuses the same
// closure/frontier/useful-chain machinery as the multi-monarchy bridge, so only
// genuinely connective ancestors are kept and unrelated twigs are dropped.
function intraConnect(startIds, pool) {
  const result = new Set(startIds);
  if (startIds.length < 2) return result;

  const closures = startIds.map(id => relativeClosure([id], pool, false, HOUSE_CONNECT_DEPTH));
  const count = {};
  closures.forEach(set => set.forEach(qid => { count[qid] = (count[qid] || 0) + 1; }));
  const common = new Set(Object.keys(count).filter(qid => count[qid] >= 2));
  if (!common.size) return result;

  const frontier = new Set();
  startIds.forEach(id =>
      frontierCommon([id], pool, false, HOUSE_CONNECT_DEPTH, common).forEach(qid => frontier.add(qid)));

  closures.forEach(closure =>
      usefulChainNodes(closure, pool, frontier, false).forEach(qid => result.add(qid)));
  return result;
}

// Parent, spouse and sibling links among `ids`, the ones the chart draws.
function familyLinks(ids, pool) {
  const inSet = new Set(ids);
  const links = {};
  const link = (a, b) => {
    if (!inSet.has(a) || !inSet.has(b) || a === b) return;
    (links[a] = links[a] || []).push(b);
    (links[b] = links[b] || []).push(a);
  };
  ids.forEach(id => {
    const person = pool[id];
    if (!person) return;
    link(id, person.father);
    link(id, person.mother);
    (person.spouse || []).forEach(other => link(id, other));
    (person.sibling || []).forEach(other => link(id, other));
  });
  return links;
}

// The people in `ids` split into the groups the chart draws as joined.
export function connectedGroups(ids, pool) {
  const links = familyLinks(ids, pool);
  const seen = new Set();
  const groups = [];
  ids.forEach(id => {
    if (seen.has(id)) return;
    seen.add(id);
    const group = [id];
    for (let i = 0; i < group.length; i++) {
      (links[group[i]] || []).forEach(next => {
        if (!seen.has(next)) {
          seen.add(next);
          group.push(next);
        }
      });
    }
    groups.push(group);
  });
  return groups;
}

// The people of a house view: the shown members and their spouses, whichever of
// the two records the marriage. With allRelatives, every connecting ancestor is
// added too (intraConnect). Otherwise only the relatives that join groups which
// would stand apart: working out from each group, largest first, each step adds
// the shortest chain through those same ancestors to the nearest group not yet
// joined, so everyone connected in the full view stays connected.
function houseViewPeople(startIds, pool, allRelatives) {
  const members = new Set(startIds);
  const people = new Set(startIds);
  Object.keys(pool).forEach(id => (pool[id].spouse || []).forEach(spouse => {
    if (members.has(id) && pool[spouse]) people.add(spouse);
    if (members.has(spouse)) people.add(id);
  }));
  const full = new Set([...people, ...intraConnect(startIds, pool)]);
  if (allRelatives) return full;

  const groups = connectedGroups([...people], pool).sort((x, y) => y.length - x.length);
  const links = familyLinks([...full], pool);
  const groupOf = {};
  groups.forEach((group, index) => group.forEach(id => { groupOf[id] = index; }));
  const apart = new Set(groups.keys());
  groups.forEach((group, start) => {
    if (!apart.delete(start)) return;
    const reached = new Set(group);
    for (;;) {
      const from = {};
      const queue = [...reached];
      const seen = new Set(queue);
      let hit = null;
      for (let i = 0; i < queue.length && !hit; i++) {
        for (const next of links[queue[i]] || []) {
          if (seen.has(next)) continue;
          seen.add(next);
          from[next] = queue[i];
          if (apart.has(groupOf[next])) { hit = next; break; }
          queue.push(next);
        }
      }
      if (!hit) return;
      for (let id = from[hit]; !reached.has(id); id = from[id]) {
        people.add(id);
        reached.add(id);
      }
      apart.delete(groupOf[hit]);
      groups[groupOf[hit]].forEach(id => reached.add(id));
    }
  });
  return people;
}

// A payload's start members and its lookup pool. Monarchies contribute their
// baked compact node set; houses contribute the rank-filtered members (monarchs
// always included) drawn from their member+ancestor pool. A house with nobody at
// the chosen ranks shows its highest rank, so it never opens blank.
function payloadStart(payload, visibleRanks) {
  const pool = { ...(payload.nodes || {}), ...(payload.extendedNodes || {}) };
  if (payload.type === 'house') {
    const members = payload.members || {};
    const monarchSet = new Set(payload.monarchList || []);
    const inPool = Object.keys(members).filter(qid => qid in pool);
    const startIds = inPool.filter(qid => monarchSet.has(qid) || visibleRanks.has(members[qid]));
    if (startIds.length) return { isHouse: true, pool, startIds };
    const highest = Math.max(...inPool.map(qid => members[qid]));
    return { isHouse: true, pool, startIds: inPool.filter(qid => members[qid] === highest) };
  }
  return { isHouse: false, pool, startIds: Object.keys(payload.nodes || {}) };
}

// Merge several monarchy payloads into a single displayable graph. Returns the
// display `data`, highlight/shared sets, per-node monarchy index (for shading),
// counts, and search lists. Single-monarchy input reduces to the original
// compact behavior.
export function mergeMonarchies(
    payloads, selected, bridgeOptions = DEFAULT_BRIDGE_OPTIONS, rankOptions = {}) {
  const includeSiblings = bridgeOptions.includeSiblings ?? DEFAULT_BRIDGE_OPTIONS.includeSiblings;
  const maxDepth = bridgeOptions.maxDepth ?? DEFAULT_BRIDGE_OPTIONS.maxDepth;
  const visibleRanks = new Set(rankOptions.visibleRanks ?? DEFAULT_VISIBLE_RANKS);
  // Houses alone show members and spouses unless every connecting relative is
  // asked for. A view with a monarchy keeps the full connecting ancestry.
  const housesOnly = payloads.length > 0 && payloads.every(p => p.type === 'house');
  const data = {};
  const membership = {};
  const nodeMonarchyIndex = {};
  const highlightedNodes = [];
  const highlightSet = new Set();
  // People who are actual members (monarchy base nodes / house shown members)
  // vs. ancestors pulled in only to connect them (bridge/connector nodes).
  const memberFlag = new Set();

  const starts = payloads.map(p => payloadStart(p, visibleRanks));

  // 1) Base: each entity's members. Houses also get their internal connecting
  // ancestors spliced in so the pruned member set forms one tree.
  payloads.forEach((payload, idx) => {
    const monarchy = selected[idx];
    const { isHouse, pool, startIds } = starts[idx];

    startIds.forEach(qid => {
      const person = pool[qid];
      if (!person) return;
      data[qid] = person;
      (membership[qid] = membership[qid] || new Set()).add(monarchy);
      if (!(qid in nodeMonarchyIndex)) nodeMonarchyIndex[qid] = idx;
      memberFlag.add(qid);
    });

    (payload.monarchList || []).forEach(qid => {
      if (!highlightSet.has(qid)) {
        highlightSet.add(qid);
        highlightedNodes.push(qid);
      }
    });

    if (isHouse) {
      const people = housesOnly
          ? houseViewPeople(startIds, pool, rankOptions.allRelatives)
          : intraConnect(startIds, pool);
      people.forEach(qid => {
        if (qid in data) return;
        const person = pool[qid];
        if (!person) return;
        data[qid] = person;
        if (!(qid in nodeMonarchyIndex)) nodeMonarchyIndex[qid] = idx;
      });
    }
  });

  // Member counts: houses report their shown-member count (varies with the rank
  // filter); monarchies report their compact node set as before.
  const memberCounts = starts.map((s, idx) =>
      s.isHouse ? s.startIds.length : Object.keys(payloads[idx].nodes || {}).length);
  const sharedNodes = new Set(
      Object.keys(membership).filter(qid => membership[qid].size > 1)
  );

  // 2) Multiple entities: bridge them through their most-recent common ancestors.
  // We look up to `maxDepth` generations (optionally along siblings), find the
  // shared ancestors, then keep just the chains connecting each entity's members
  // up to the *first* shared ancestor reached - not the entire shared pedigree
  // above it, which would swamp the view.
  if (selected.length > 1) {
    const pools = starts.map(s => s.pool);
    const allPool = {};
    pools.forEach(pool => Object.assign(allPool, pool));

    const closures = starts.map(s =>
        relativeClosure(s.startIds, s.pool, includeSiblings, maxDepth));

    const closureCount = {};
    closures.forEach(set => set.forEach(qid => {
      closureCount[qid] = (closureCount[qid] || 0) + 1;
    }));
    const commonNodes = new Set(
        Object.keys(closureCount).filter(qid => closureCount[qid] >= 2)
    );

    if (commonNodes.size > 0) {
      const frontier = new Set();
      starts.forEach(s => {
        frontierCommon(s.startIds, s.pool, includeSiblings, maxDepth, commonNodes)
            .forEach(qid => frontier.add(qid));
      });

      closures.forEach((closure, idx) => {
        usefulChainNodes(closure, allPool, frontier, includeSiblings).forEach(qid => {
          const person = allPool[qid];
          if (!person) return;
          if (!(qid in data)) data[qid] = person;
          if (!(qid in nodeMonarchyIndex)) nodeMonarchyIndex[qid] = idx;
        });
      });
      frontier.forEach(qid => {
        if (qid in data) sharedNodes.add(qid);
      });
    }
  }

  // Succession: monarchList is in succession order for real monarchies (built by
  // walking Wikidata predecessor/successor chains). For each we keep the monarchs
  // present in the display and emit an edge between each consecutive pair - the
  // "crown passed from X to Y" transfer. Houses have no single succession, so
  // they are skipped.
  const monarchOrder = [];
  const successionEdges = [];
  payloads.forEach((payload, idx) => {
    if (starts[idx].isHouse) return;
    const ordered = (payload.monarchList || [])
        .filter(qid => qid in data)
        .map(qid => ({ id: qid, label: data[qid].label }));
    monarchOrder.push({ monarchy: selected[idx], index: idx, monarchs: ordered });
    for (let i = 0; i + 1 < ordered.length; i++) {
      successionEdges.push({
        source: ordered[i].id,
        target: ordered[i + 1].id,
        monarchyIndex: idx,
        monarchy: selected[idx],
      });
    }
  });

  // Which monarchies each displayed person belongs to. Used to explain a shared
  // node (member of several) when it's clicked.
  const membershipOut = {};
  Object.keys(membership).forEach(qid => {
    membershipOut[qid] = Array.from(membership[qid]);
  });

  // One house alone: colour its lines by branch (see houseBranches).
  const branchOf = selected.length === 1 && starts[0].isHouse
      ? houseBranches(starts[0].pool, memberFlag).branchOf
      : null;

  return {
    data,
    housesOnly,
    branchOf,
    highlightedNodes,
    sharedNodes,
    nodeMonarchyIndex,
    memberCounts,
    sharedCount: sharedNodes.size,
    monarchOrder,
    successionEdges,
    membership: membershipOut,
    memberFlag,
    peopleList: personListFrom(Object.entries(data), new Set(highlightedNodes)),
    sharedList: personListFrom(Array.from(sharedNodes).map(qid => [qid, data[qid]]), new Set(highlightedNodes)),
  };
}

// Branches of a single house. Each person descends from their father in the
// view, or their mother when the father is not shown. Walking down from the
// person with the most member descendants, the first one with two or more
// children who each lead at least a tenth of the members (and at least 3)
// splits the house: each such child starts a branch, and everyone descended
// from them takes its number. Returns { branchOf: {qid: index}, heads: [qid] },
// empty when the house never splits.
export function houseBranches(data, members) {
  const parentOf = {};
  const children = {};
  Object.keys(data).forEach(id => {
    const person = data[id];
    const parent = [person.father, person.mother].find(p => p && data[p]);
    if (!parent) return;
    parentOf[id] = parent;
    (children[parent] = children[parent] || []).push(id);
  });
  const size = {};
  const count = id => {
    if (size[id] == null) {
      size[id] = (members.has(id) ? 1 : 0)
          + (children[id] || []).reduce((sum, kid) => sum + count(kid), 0);
    }
    return size[id];
  };
  const roots = Object.keys(data).filter(id => !parentOf[id]);
  if (!roots.length) return { branchOf: {}, heads: [] };
  const threshold = Math.max(3, Math.ceil(members.size / 10));
  let at = roots.reduce((best, id) => (count(id) > count(best) ? id : best));
  for (;;) {
    const big = (children[at] || []).filter(kid => count(kid) >= threshold);
    if (big.length === 1) {
      at = big[0];
      continue;
    }
    if (!big.length) return { branchOf: {}, heads: [] };
    const born = id => extractYear(data[id]['date of birth']) ?? Infinity;
    big.sort((x, y) => born(x) - born(y));
    const branchOf = {};
    big.forEach((head, index) => {
      const stack = [head];
      while (stack.length) {
        const id = stack.pop();
        branchOf[id] = index;
        stack.push(...(children[id] || []));
      }
    });
    return { branchOf, heads: big };
  }
}

// index.json is either a list of monarchy names or {generatedAt, sourceWindow, monarchies}.
export function readRoyaltyIndex(payload) {
  if (Array.isArray(payload)) {
    return {
      monarchies: payload.filter((name) => typeof name === 'string'),
      generatedAt: null,
      sourceWindow: null,
    };
  }
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.monarchies)) {
    return { monarchies: [], generatedAt: null, sourceWindow: null };
  }
  const window = payload.sourceWindow;
  const sourceWindow = window && typeof window.from === 'string' && typeof window.to === 'string'
    ? { from: window.from, to: window.to }
    : null;
  return {
    monarchies: payload.monarchies.filter((name) => typeof name === 'string'),
    generatedAt: typeof payload.generatedAt === 'string' ? payload.generatedAt : null,
    sourceWindow,
  };
}

// Footer text. A one-day window is just the date; a range names both ends.
export function dataAsOfText(index) {
  if (!index || typeof index.generatedAt !== 'string' || !index.generatedAt) return '';
  const day = index.generatedAt.slice(0, 10);
  const source = index.sourceWindow;
  if (source && source.from.slice(0, 10) !== source.to.slice(0, 10)) {
    return `Data as of ${day} (Wikidata ${source.from.slice(0, 10)} – ${source.to.slice(0, 10)})`;
  }
  return `Data as of ${day}`;
}

// A person with their parents, spouses and children, and the lines and
// marriage marks between them. Siblings and the succession overlay are left
// out. Couple edges run person → marriage, and descent edges marriage (or a
// lone parent) → child.
export function kinOf(node) {
  const family = node.connectedEdges().filter(edge => !edge.data('relation'));
  let kin = node.union(family).union(family.connectedNodes());
  family.connectedNodes('[type = "marriage"]').forEach(marriage => {
    const parents = marriage.edgesTo(node).nonempty();
    const links = marriage.connectedEdges().filter(edge => !edge.data('relation')
        && (!parents || edge.data('couple')));
    kin = kin.union(links).union(links.connectedNodes());
  });
  return kin;
}

// The person born last, or the first one listed when no birth year is known.
export function latestBorn(people) {
  let best = null;
  let bestYear = -Infinity;
  people.forEach(person => {
    const year = extractYear(person['date of birth']);
    if (!best || (year != null && year > bestYear)) {
      best = person;
      if (year != null) bestYear = year;
    }
  });
  return best ? best.id : null;
}
