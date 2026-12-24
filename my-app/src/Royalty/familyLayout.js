// Family layout for one RoyalTree component: positions only, no dagre. Used
// when only houses are shown; a monarchy is many families joined by marriage,
// which dagre draws with fewer crossings.
//
// 1. Blocks. Everyone joined by marriages forms one block on one row: the
//    person with most marriages is the hub, their spouses go outwards on one
//    side (coupleOffsets: men left, women right), and spouses of spouses go to
//    the left end if they are men and the right end otherwise. Each marriage
//    mark sits between its spouse and the next person toward their partner.
// 2. Rows. One row per generation: a block sits one row below its lowest
//    parent block (all parent links count).
// 3. Parents. A block hangs under the parents on that lowest row; if both
//    spouses' parents are there, the followed line (a monarch on it, else a
//    house member), then the parents with more descendants, then the
//    husband's. Its other parent link stretches. A block with no parents but
//    a shown sibling hangs under the sibling's parents. Parent cycles are cut.
//    Subtrees then sink while more of their links lead down out of them than
//    come in, so a married-in spouse's parents end up one row above.
// 4. Guests. A parentless tree that supplies a spouse's parents (or a
//    parentless sibling) stands beside the host-tree family on its row,
//    instead of at the far edge of the component.
// 5. Placement. Tidy tree on per-row contours: siblings left to right by
//    parent marriage then birth year, each whole subtree packed against the
//    ones before it, parents centred over the middles of their children.
// 6. A few barycentre passes reorder whole subtrees (and the roots) toward
//    the far ends of their stretched links, kept only if total stretch drops.
//
// Couple helpers and sizes come from royalTreeLayout. That module imports this
// one, so nothing here reads them at module load.
import {
  COUPLE_PITCH, MARRIAGE_SIZE_STYLE, MONARCH_SIZE_STYLE, PERSON_SIZE_STYLE,
  compareSpouses, coupleOffsets, parseYear, spousesGoLeft,
} from './royalTreeLayout';

// dagre's generation pitch: a 125px outer body plus its 100px rank gap.
export const FAMILY_ROW_PITCH = 225;
// Space between the label boxes of neighbouring blocks.
export const FAMILY_GAP = 30;
const LABEL_WIDTH = 120;
const MONARCH_LABEL_WIDTH = 150;

function push(map, key, value) {
  const list = map.get(key);
  if (list) {
    if (!list.includes(value)) list.push(value);
  } else {
    map.set(key, [value]);
  }
}

// Half the horizontal room a node needs: its label box, or the mark's body.
function halfExtent(node) {
  if (node.type === 'marriage') return MARRIAGE_SIZE_STYLE.width / 2 + MARRIAGE_SIZE_STYLE['border-width'];
  const size = node.monarch ? MONARCH_SIZE_STYLE : PERSON_SIZE_STYLE;
  const body = size.width / 2 + 10 + size['border-width'];
  return Math.max(body, (node.monarch ? MONARCH_LABEL_WIDTH : LABEL_WIDTH) / 2);
}

/**
 * @param {Array<{id, type, dob, sex, monarch, bridge, label}>} nodes one component
 * @param {Array<{source, target, relation}>} edges spouse->mark, mark->child,
 *   parent->child, and relation 'sibling' links
 * @returns {Map<string, {x: number, y: number}>}
 */
export function familyLayout(nodes, edges) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const isMark = id => byId.get(id).type === 'marriage';
  const spousesOf = new Map(); // mark -> people
  const marriagesOf = new Map(); // person -> marks
  const unitOf = new Map(); // child -> mark or lone parent
  const childrenOf = new Map(); // mark or lone parent -> children
  const siblingsOf = new Map();
  edges.forEach(({ source, target, relation }) => {
    if (!byId.has(source) || !byId.has(target) || source === target) return;
    if (relation === 'sibling') {
      push(siblingsOf, source, target);
      push(siblingsOf, target, source);
    } else if (isMark(target)) {
      if (isMark(source)) return;
      push(spousesOf, target, source);
      push(marriagesOf, source, target);
    } else if (!unitOf.has(target)) {
      unitOf.set(target, source);
      push(childrenOf, source, target);
    }
  });
  const marks = id => marriagesOf.get(id) || [];
  const record = id => ({ id, label: byId.get(id).label, dob: byId.get(id).dob });

  // 1. Blocks.
  const blocks = [];
  const blockOf = new Map();
  const people = nodes.filter(n => n.type !== 'marriage');
  const hubs = [...people].sort((a, b) => marks(b.id).length - marks(a.id).length
      || Number(Boolean(b.monarch)) - Number(Boolean(a.monarch)) || (a.id < b.id ? -1 : 1));
  const addBlock = (x) => {
    const block = { index: blocks.length, x, persons: [...x.keys()].filter(id => !isMark(id)), kids: [] };
    let L = Infinity;
    let R = -Infinity;
    x.forEach((dx, id) => {
      blockOf.set(id, block);
      L = Math.min(L, dx - halfExtent(byId.get(id)));
      R = Math.max(R, dx + halfExtent(byId.get(id)));
    });
    Object.assign(block, { L, R });
    blocks.push(block);
  };
  const taken = new Set();
  hubs.forEach(hub => {
    if (taken.has(hub.id)) return;
    const markOf = new Map();
    marks(hub.id).forEach(m => (spousesOf.get(m) || []).forEach(s => {
      if (s !== hub.id && !markOf.has(s)) markOf.set(s, m);
    }));
    const ordered = [...markOf.keys()].map(record).sort(compareSpouses).map(s => s.id);
    const left = spousesGoLeft(hub.sex, ordered.map(id => byId.get(id).sex));
    const x = new Map(coupleOffsets(hub.id, ordered, markOf, left).offsets);
    const queue = [hub.id, ...ordered];
    queue.forEach(id => taken.add(id));
    let lo = Math.min(...queue.map(id => x.get(id)));
    let hi = Math.max(...queue.map(id => x.get(id)));
    for (let i = 0; i < queue.length; i += 1) {
      const p = queue[i];
      marks(p).forEach(m => {
        if (x.has(m)) return;
        const q = (spousesOf.get(m) || []).find(s => s !== p);
        if (q != null && x.has(q)) {
          // Spouses already in the row (a marriage cycle): the free spot
          // nearest the middle of the pair, clear of every body in the row.
          const mid = (x.get(p) + x.get(q)) / 2;
          const clear = c => [...x].every(([id, v]) => Math.abs(v - c) >= (isMark(id) ? 30 : 70));
          let d = 0;
          while (!clear(mid + d) && !clear(mid - d)) d += 5;
          x.set(m, clear(mid + d) ? mid + d : mid - d);
          return;
        }
        if (q == null) {
          // The other spouse is not in this component: the mark alone, outside.
          if (byId.get(p).sex === 'female') x.set(m, lo -= COUPLE_PITCH / 2);
          else x.set(m, hi += COUPLE_PITCH / 2);
          return;
        }
        const goLeft = byId.get(q).sex === 'male';
        if (goLeft) lo -= COUPLE_PITCH;
        else hi += COUPLE_PITCH;
        x.set(m, goLeft ? lo + COUPLE_PITCH / 2 : hi - COUPLE_PITCH / 2);
        x.set(q, goLeft ? lo : hi);
        taken.add(q);
        queue.push(q);
      });
    }
    addBlock(x);
  });
  nodes.forEach(n => { if (!blockOf.has(n.id)) addBlock(new Map([[n.id, 0]])); });

  // Parent links (2-3).
  const descMemo = new Map();
  const descendants = (id) => {
    if (descMemo.has(id)) return descMemo.get(id);
    descMemo.set(id, 0); // cycle guard
    let count = 0;
    [id, ...marks(id)].forEach(u => (childrenOf.get(u) || []).forEach(c => { count += 1 + descendants(c); }));
    descMemo.set(id, count);
    return count;
  };
  const parentsOf = u => (isMark(u) ? spousesOf.get(u) || [] : [u]);
  const score = ({ unit, child }) => {
    const parents = parentsOf(unit).map(id => byId.get(id));
    const followed = (byId.get(child).monarch || parents.some(p => p.monarch) ? 2 : 0)
        + (byId.get(child).bridge ? 0 : 1);
    return [followed, Math.max(0, ...parents.map(p => descendants(p.id))),
      byId.get(child).sex === 'male' ? 1 : 0];
  };
  const better = (a, b) => {
    const sa = score(a);
    const sb = score(b);
    for (let i = 0; i < sa.length; i += 1) if (sa[i] !== sb[i]) return sa[i] > sb[i];
    return false;
  };
  blocks.forEach(block => {
    block.links = block.persons
        .filter(id => unitOf.has(id) && blockOf.get(unitOf.get(id)) !== block)
        .map(id => ({ unit: unitOf.get(id), child: id }));
    if (block.links.length) return;
    block.persons.some(id => (siblingsOf.get(id) || []).some(s => {
      const unit = unitOf.get(s);
      if (unit == null || blockOf.get(unit) === block) return false;
      block.up = { unit, child: id, sibling: true };
      return true;
    }));
  });
  // 2. Rows, from all parent links.
  const rowMemo = new Map();
  const rowOf = (block) => {
    if (rowMemo.has(block)) return rowMemo.get(block) ?? 0;
    rowMemo.set(block, null); // on the stack: a link back up is ignored
    const ups = [...block.links, ...(block.up?.sibling ? [block.up] : [])];
    const row = Math.max(-1, ...ups.map(l => blockOf.get(l.unit))
        .filter(p => rowMemo.get(p) !== null).map(rowOf)) + 1;
    rowMemo.set(block, row);
    return row;
  };
  blocks.forEach(b => { b.row = rowOf(b); });
  // The block hangs under its lowest parents, so its line is one row long;
  // the followed line and the other keys decide between parents on that row.
  blocks.forEach(block => {
    const near = Math.max(-1, ...block.links.map(l => blockOf.get(l.unit).row));
    block.links.filter(l => blockOf.get(l.unit).row === near)
        .forEach(l => { if (!block.up || better(l, block.up)) block.up = l; });
  });
  const parentBlock = block => (block.up ? blockOf.get(block.up.unit) : null);
  const state = new Map();
  blocks.forEach(start => {
    const path = [];
    let b = start;
    while (b && !state.has(b)) {
      state.set(b, 'open');
      path.push(b);
      const p = parentBlock(b);
      if (p && state.get(p) === 'open') b.up = null; // cut the cycle here
      b = b.up ? p : null;
    }
    path.forEach(x => state.set(x, 'done'));
  });

  // 4. Trees and guests.
  const birth = b => parseYear(byId.get(b.up ? b.up.child : b.persons[0] || b.x.keys().next().value).dob);
  blocks.forEach(b => { if (b.up) parentBlock(b).kids.push(b); });
  blocks.forEach(b => b.kids.sort((p, q) => b.x.get(p.up.unit) - b.x.get(q.up.unit)
      || (birth(p) ?? Infinity) - (birth(q) ?? Infinity) || p.index - q.index));
  const rootOf = (b) => { while (b.up) b = parentBlock(b); return b; };
  const roots = blocks.filter(b => !b.up);
  const size = new Map(roots.map(r => [r, 0]));
  blocks.forEach(b => size.set(rootOf(b), size.get(rootOf(b)) + 1));
  // Rows came from the top. A subtree sinks while more of its links lead down
  // out of it than come in, until its nearest outside child is one row below:
  // a spouse's parents then sit just above the couple.
  const order = [];
  const end = new Map();
  const visit = (b) => { b.pre = order.length; order.push(b); b.kids.forEach(visit); end.set(b, order.length); };
  roots.forEach(visit);
  const downs = new Map(blocks.map(b => [b, []]));
  blocks.forEach(c => [...c.links, ...(c.up?.sibling ? [c.up] : [])].forEach(l => downs.get(blockOf.get(l.unit)).push(c)));
  const outlook = (b) => {
    const inside = x => x.pre >= b.pre && x.pre < end.get(b);
    let balance = 0;
    let slack = Infinity;
    for (let i = b.pre; i < end.get(b); i += 1) {
      const x = order[i];
      [...x.links, ...(x.up?.sibling ? [x.up] : [])].forEach(l => { if (!inside(blockOf.get(l.unit))) balance -= 1; });
      downs.get(x).forEach(c => {
        if (inside(c)) return;
        balance += 1;
        slack = Math.min(slack, c.row - 1 - x.row);
      });
    }
    return { balance, slack };
  };
  const sink = (b, by) => { for (let i = b.pre; i < end.get(b); i += 1) order[i].row += by; };
  for (let pass = 0; pass < 2; pass += 1) {
    order.forEach(b => {
      const { balance, slack } = outlook(b);
      if (balance >= 0 && slack > 0 && slack < Infinity) sink(b, slack);
    });
  }
  // Parentless siblings share a row where their links allow, and stand together.
  const group = new Map(roots.map(r => [r, r]));
  const find = r => (group.get(r) === r ? r : find(group.get(r)));
  roots.forEach(r => r.persons.forEach(id => (siblingsOf.get(id) || []).forEach(s => {
    const o = blockOf.get(s);
    if (o !== r && !o.up) group.set(find(o), find(r));
  })));
  const groups = new Map();
  roots.forEach(r => push(groups, find(r), r));
  groups.forEach(list => {
    if (list.length < 2) return;
    const row = Math.max(...list.map(r => r.row));
    list.forEach(r => { if (r.row < row && outlook(r).slack >= row - r.row) sink(r, row - r.row); });
    const leader = list.reduce((a, b) => (size.get(b) > size.get(a) ? b : a));
    let prev = leader;
    list.forEach(r => { if (r !== leader) { r.guest = { host: prev, side: 1 }; prev = r; } });
  });
  // A cut parent cycle can leave a kid level with its parent; push it below.
  order.forEach(b => b.kids.forEach(k => { k.row = Math.max(k.row, b.row + 1); }));
  const bigger = (a, b) => size.get(a) > size.get(b) || (size.get(a) === size.get(b) && a.index < b.index);
  const placedRoots = [];
  roots.forEach(root => {
    if (root.guest) return;
    // The married-in child this tree supplies parents for, in a larger tree.
    let target = null;
    blocks.forEach(b => b.links.forEach(l => {
      if (target || l === b.up || rootOf(blockOf.get(l.unit)) !== root) return;
      if (bigger(rootOf(b), root)) target = { block: b, child: l.child };
    }));
    if (!target) {
      placedRoots.push(root);
      return;
    }
    const side = target.block.x.get(target.child) >= target.block.x.get(target.block.up?.child ?? target.child) ? 1 : 0;
    root.guest = { host: target.block, side };
  });
  // Guests join the kid list next to their host (roots that host guests stay roots).
  const guests = roots.filter(r => r.guest);
  // A guest stands beside the host's ancestor whose own parent row is above
  // the guest's root row, so the guest never sits above the block it hangs from.
  const owner = h => (h.up ? parentBlock(h) : h.owner);
  const settle = (r) => {
    let host = r.guest.host;
    while (owner(host) && owner(host).row >= r.row) host = owner(host);
    if (!host.up && host.guest && host.owner === undefined) return false; // host not placed yet
    const list = owner(host) ? owner(host).kids : placedRoots;
    const at = list.indexOf(host);
    if (at < 0) return false;
    // Among siblings, at the end of the family on the host's side.
    list.splice(owner(host) ? (r.guest.side ? list.length : 0) : at + r.guest.side, 0, r);
    r.owner = owner(host) || null;
    return true;
  };
  for (let pass = 0; pass < 3 && guests.length; pass += 1) {
    for (let i = guests.length - 1; i >= 0; i -= 1) if (settle(guests[i])) guests.splice(i, 1);
  }
  guests.forEach(r => { r.owner = null; placedRoots.push(r); });

  // 5. Placement on per-row contours.
  const kidX = new Map();
  // A child block hangs by the middle of its people, so a line of sons with
  // their wives on the right does not drift a half pitch every generation.
  const middle = (k) => { const xs = k.persons.map(id => k.x.get(id)); return xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0; };
  const anchor = (k) => (k.guest || !k.up ? 0 : middle(k));
  // Siblings keep their order even where their rows don't meet; trees that
  // only stand side by side (roots, guests) may tuck under one another.
  const pack = (list, contourOf) => {
    const acc = new Map();
    const pos = [];
    list.forEach((k, i) => {
      const c = contourOf(k);
      const prev = list[i - 1];
      let shift = -Infinity;
      if (prev && k.up && prev.up && !k.guest && !prev.guest) shift = pos[i - 1] + anchor(prev) - anchor(k) + COUPLE_PITCH / 2;
      c.forEach(([lo], row) => { const a = acc.get(row); if (a) shift = Math.max(shift, a[1] - lo + FAMILY_GAP); });
      if (shift === -Infinity) shift = i ? pos[i - 1] : 0;
      pos.push(shift);
      c.forEach(([lo, hi], row) => {
        const a = acc.get(row);
        acc.set(row, a ? [Math.min(a[0], lo + shift), Math.max(a[1], hi + shift)] : [lo + shift, hi + shift]);
      });
    });
    return { acc, pos };
  };
  const place = (block) => {
    const own = [block.L, block.R];
    if (!block.kids.length) return new Map([[block.row, own]]);
    const { acc, pos } = pack(block.kids, place);
    const real = block.kids.map((k, i) => (k.guest ? null : i)).filter(i => i != null);
    let origin = 0;
    if (real.length) {
      const anchors = real.map(i => pos[i] + anchor(block.kids[i]));
      const units = real.map(i => block.x.get(block.kids[i].up.unit));
      origin = (Math.min(...anchors) + Math.max(...anchors)) / 2 - (Math.min(...units) + Math.max(...units)) / 2;
    }
    block.kids.forEach((k, i) => kidX.set(k, pos[i] - origin));
    const out = new Map();
    acc.forEach(([lo, hi], row) => out.set(row, [lo - origin, hi - origin]));
    const mine = out.get(block.row);
    out.set(block.row, mine ? [Math.min(mine[0], own[0]), Math.max(mine[1], own[1])] : own);
    return out;
  };
  const run = () => {
    const { pos } = pack(placedRoots, place);
    const put = (block, origin) => {
      block.ox = origin;
      block.kids.forEach(k => put(k, origin + kidX.get(k)));
    };
    placedRoots.forEach((r, i) => put(r, pos[i]));
  };
  const at = (block, id) => block.ox + block.x.get(id);

  // 6. Reorder whole subtrees, a few barycentre passes: each sibling list (and
  // the roots) is sorted by where its subtrees' stretched links lead. A pass
  // is kept only if the total stretch shrinks.
  const lists = [placedRoots, ...blocks.filter(b => b.kids.length > 1).map(b => b.kids)];
  const layoutParent = new Map();
  const link = (b, p) => { layoutParent.set(b, p); b.kids.forEach(k => link(k, b)); };
  placedRoots.forEach(r => link(r, null));
  const ancestors = (b) => { const set = new Set(); for (; b; b = layoutParent.get(b)) set.add(b); return set; };
  const stretched = blocks.flatMap(b => b.links.filter(l => l !== b.up)
      .map(l => ({ b, child: l.child, u: blockOf.get(l.unit), unit: l.unit, up: [...ancestors(b)], uup: ancestors(blockOf.get(l.unit)) })));
  stretched.forEach(s => { s.down = s.up.filter(a => !s.uup.has(a)); s.uup = [...s.uup].filter(a => !s.up.includes(a)); });
  const cost = () => stretched.reduce((sum, s) => sum + Math.abs(at(s.b, s.child) - at(s.u, s.unit)), 0);
  run();
  let best = cost();
  for (let pass = 0; pass < 4 && best > 0; pass += 1) {
    const saved = lists.map(list => [...list]);
    const pull = new Map();
    const add = (a, x) => { const p = pull.get(a) || [0, 0]; pull.set(a, [p[0] + x, p[1] + 1]); };
    stretched.forEach(s => {
      s.down.forEach(a => add(a, at(s.u, s.unit)));
      s.uup.forEach(a => add(a, at(s.b, s.child)));
    });
    const key = (k) => {
      const [sum, n] = pull.get(k) || [0, 0];
      const own = k.ox + (k.L + k.R) / 2;
      return (own + sum) / (1 + n);
    };
    lists.forEach(list => {
      const keys = new Map(list.map(k => [k, key(k)]));
      list.sort((a, b) => keys.get(a) - keys.get(b));
      if (list === placedRoots) return;
      // Guests stay outside the family: before it or after it.
      const family = list.filter(k => !k.guest);
      const first = family.length ? keys.get(family[0]) : 0;
      const guestsHere = list.filter(k => k.guest);
      list.splice(0, list.length, ...guestsHere.filter(g => keys.get(g) < first), ...family,
        ...guestsHere.filter(g => keys.get(g) >= first));
    });
    run();
    const next = cost();
    if (next < best) {
      best = next;
    } else {
      lists.forEach((list, i) => list.splice(0, list.length, ...saved[i]));
      run();
      break;
    }
  }
  const out = new Map();
  blocks.forEach(b => b.x.forEach((dx, id) => out.set(id, { x: b.ox + dx, y: b.row * FAMILY_ROW_PITCH })));
  return out;
}
