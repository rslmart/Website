// Reign bars for the strip above the tree.
//
// Each monarch's bar uses the lane's own crown titles: first the kept titles,
// then the fallback titles in order, skipping an office that overlaps one
// already kept (James's Scottish reign on the England lane). Payloads carry no
// predecessor/successor links, so nothing is scored on them. Touching spans
// merge. An office with a start and no end stays open. When no bar was kept,
// and the person has no death date, the open crown with the latest start is
// kept. A closed office, or an open office that is not a crown, stays dropped.
// A dead person's missing end is not an open reign: a kept title ends at the
// death year, a fallback title is dropped. Nothing here edits the payload.

import { extractYear, monarchyColors } from './RoyalTreeUtils';

export const RAIL_EXPANDED_MIN_WIDTH = 768;
const CROWN_OFFICE = /monarch|king|queen|emperor|empress|kaiser|tsar|sultan|shah|pharaoh/i;

export function railCollapsedForWidth(width, manualCollapsed) {
  if (manualCollapsed != null) return manualCollapsed;
  return width < RAIL_EXPANDED_MIN_WIDTH;
}

function overlaps(a, b) {
  const aEnd = a.end == null ? Infinity : a.end;
  const bEnd = b.end == null ? Infinity : b.end;
  return a.start < bEnd && b.start < aEnd;
}

function mergeTouching(parts) {
  const closed = parts
    .filter((part) => part.end != null)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  closed.forEach((part) => {
    const last = merged[merged.length - 1];
    if (last && part.start <= last.end) last.end = Math.max(last.end, part.end);
    else merged.push({ start: part.start, end: part.end, openEnded: false });
  });
  parts.filter((part) => part.end == null).forEach((part) => {
    merged.push({ start: part.start, end: null, openEnded: true });
  });
  return merged;
}

// Titles kept on that monarchy before the fallback titles are tried.
// Matching is the trimmed label, case-insensitive, and only on that monarchy.
const KEPT_TITLES = {
  bavaria: ['duke of bavaria'],
  austria: ['king of bohemia', 'king of the romans'],
  poland: ['king of poland'],
  germany: ['holy roman emperor', 'king of the romans'],
  'holy roman empire': ['holy roman emperor', 'king of the romans'],
};

// When no kept title matched, use the lane's crown titles in this order.
const FALLBACK_TITLES = {
  england: [
    'monarch of england',
    'monarch of the united kingdom',
    'monarch of the united kingdom of great britain and ireland',
    'monarch of great britain',
    'king of england (jure uxoris)',
    'monarch',
  ],
  scotland: [
    'monarch of scotland', 'king of scotland (jure uxoris)', 'monarch', 'queen regnant',
    'list of kings of the picts', 'list of kings of dál riata', 'list of kings of strathclyde',
  ],
  france: [
    'king of franks', 'king of west francia', 'king of france',
    'king of france and navarre', 'king of the french', 'emperor of the french', 'king of orléans',
  ],
  austria: ['emperor of austria', 'duke', 'margrave'],
  bavaria: ['king of bavaria'],
  bohemia: ['king of bohemia', 'duke of bohemia'],
  byzantine: ['byzantine emperor', 'emperor of nicaea', 'roman emperor'],
  'chagatai khanate': ['khan'],
  chinggisids: [
    'khagan of the mongol empire', 'khagan', 'emperor of china', 'mughal emperor', 'ilkhan', 'khan',
  ],
  denmark: ['monarch of denmark'],
  'egypt middle kingdom': ['pharaoh'],
  'egypt new kingdom': ['pharaoh'],
  'egypt old kingdom': ['pharaoh'],
  germany: ['king of east francia', 'german emperor'],
  'golden horde': ['khan'],
  greece: ['king of the hellenes'],
  han: ['emperor of china', 'chinese sovereign'],
  'holy roman empire': ['carolingian roman emperor'],
  hungary: ['apostolic king of hungary', 'grand prince of the hungarians'],
  iceland: ['monarch of iceland'],
  ilkhanate: ['ilkhan', 'khan'],
  'kievan rus': ['grand prince of kiev'],
  japan: ['emperor of japan', 'empress regnant of japan'],
  goryeo: ['monarch', 'wang'],
  joseon: ['king of joseon dynasty', 'emperor of korea'],
  ming: ['emperor of china'],
  'mongol empire': ['khagan of the mongol empire', 'khagan'],
  mughal: ['mughal emperor'],
  naples: ['king of naples'],
  netherlands: ['king of the netherlands', 'monarch'],
  norway: ['monarch of norway', 'king of norway'],
  ottoman: ['sultan of the ottoman empire'],
  poland: ['duke of poland'],
  portugal: ['monarch of portugal'],
  ptolemaic: ['pharaoh', 'queen regnant', 'queen regent', 'monarch'],
  qing: ['emperor of china', 'emperor', 'khan'],
  russia: [
    'emperor of all the russias', 'tsar of all russia', 'sovereign of all russia',
    'grand duke of vladimir', 'prince of moscow', 'grand prince',
  ],
  savoy: ['duke of savoy', 'king of sardinia and duke of savoy', 'monarch of italy', 'count of savoy'],
  shang: ['chinese king'],
  sicily: ['king of sicily', 'monarch of the kingdom of the two sicilies', 'queen regnant'],
  spain: [
    'monarch of spain', 'monarch of castile and leon', 'monarch of the kingdom of león',
    'monarch of the kingdom of asturias',
  ],
  sweden: ['monarch of sweden', 'regent of sweden'],
  tang: ['emperor of china'],
  thailand: ['king of thailand', 'king'],
  yuan: ['emperor of china', 'khagan of the mongol empire', 'khagan', 'khan'],
  zhou: ['chinese king', 'king'],
};

function monarchyKey(name) {
  return String(name || '').replace(/_/g, ' ').trim().toLowerCase();
}

function keptTitle(monarchy, label) {
  const titles = KEPT_TITLES[monarchyKey(monarchy)];
  if (!titles) return false;
  return titles.includes(String(label || '').trim().toLowerCase());
}

function fallbackTitleRank(monarchy, label) {
  const titles = FALLBACK_TITLES[monarchyKey(monarchy)];
  if (!titles) return -1;
  return titles.indexOf(String(label || '').trim().toLowerCase());
}

function hasDeathDate(person) {
  const death = person?.['date of death'];
  if (death == null || death === '') return false;
  if (typeof death === 'object') return Boolean(death.time || death.tie);
  return String(death).trim() !== '';
}

// Wikidata keeps some reigns only as a noble title (France's early kings, the
// counts of Savoy), so that list is read when no office gives a reign.
export function reignSegments(person, monarchy) {
  const segments = segmentsFrom(person?.['position held'], person, monarchy);
  return segments.length ? segments : segmentsFrom(person?.['noble title'], person, monarchy);
}

function segmentsFrom(titles, person, monarchy) {
  const positions = Array.isArray(titles) ? titles : [];
  const candidates = [];
  positions.forEach((position) => {
    const start = extractYear(position?.['start time']);
    if (start == null) return;
    const label = position?.label || '';
    const end = extractYear(position?.['end time']);
    candidates.push({
      start,
      end,
      label,
      openEnded: end == null,
      crown: CROWN_OFFICE.test(String(label)),
    });
  });
  const deceased = hasDeathDate(person);
  const kept = [];
  candidates.forEach((part) => {
    if (!keptTitle(monarchy, part.label)) return;
    if (part.openEnded && deceased) part.end = extractYear(person['date of death']);
    if (kept.some((bar) => overlaps(part, bar))) return;
    kept.push(part);
  });
  if (!kept.length) {
    candidates.filter((part) => fallbackTitleRank(monarchy, part.label) >= 0)
      .sort((a, b) => fallbackTitleRank(monarchy, a.label) - fallbackTitleRank(monarchy, b.label))
      .forEach((part) => {
        if ((part.openEnded && deceased) || kept.some((bar) => overlaps(part, bar))) return;
        kept.push(part);
      });
  }
  if (!kept.length && !deceased) {
    const openCrown = candidates
      .filter((part) => part.openEnded && part.crown)
      .sort((a, b) => b.start - a.start)[0];
    if (openCrown) kept.push(openCrown);
  }
  return mergeTouching(kept);
}

const DYNASTY_COLORS = [
  '#166534', '#1D4ED8', '#B45309', '#7C3AED', '#BE123C', '#0F766E', '#A16207', '#4338CA',
];

export function dynastyColor(family, fallback) {
  const name = typeof family === 'string' ? family.trim() : '';
  if (!name) return fallback;
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash + name.charCodeAt(i) * (i + 3)) >>> 0;
  return DYNASTY_COLORS[hash % DYNASTY_COLORS.length];
}

// Undated monarchs have no reign to draw. A run of them is spaced between the
// neighbouring dated reigns so the empty years read as missing dates, not as
// a claim that nobody ruled.
function placeUndated(bars) {
  let index = 0;
  while (index < bars.length) {
    if (!bars[index].missing) {
      index += 1;
      continue;
    }
    let end = index;
    while (end < bars.length && bars[end].missing) end += 1;
    const run = bars.slice(index, end);
    const previous = bars.slice(0, index).reverse().find((bar) => !bar.missing && (bar.end != null || bar.start != null));
    const next = bars.slice(end).find((bar) => !bar.missing && bar.start != null);
    const from = previous ? (previous.end ?? previous.start) : (next ? next.start : null);
    const to = next ? next.start : from;
    if (from != null) {
      const span = to == null ? 0 : to - from;
      run.forEach((bar, offset) => {
        bar.markerYear = span === 0 ? from : from + ((offset + 1) / (run.length + 1)) * span;
      });
    }
    index = end;
  }
  return bars;
}

// Undated marks sit on their own row(s) under the reigns, never on top of a
// dated bar. In list order, each is as near its spot between the dated
// neighbours as the room allows and at least MARK_PITCH px from the one
// before, so a run with no years between its neighbours still shows every
// ruler. A run is not spread across years, so no date is implied. When the
// track is too narrow for one row, the marks split evenly over more rows.
export const MARK_WIDTH = 8;
export const MARK_PITCH = 10;

export function placeMarks(bars, domain, width) {
  const marks = bars.filter((bar) => bar.missing && bar.markerYear != null);
  if (!marks.length || !(width > 0)) return { marks: [], rows: 0 };
  const last = Math.max(0, width - MARK_WIDTH);
  const perRow = Math.floor(last / MARK_PITCH) + 1;
  const rows = Math.ceil(marks.length / perRow);
  const placed = [];
  for (let row = 0; row < rows; row += 1) {
    const chunk = marks.slice(Math.floor((row * marks.length) / rows), Math.floor(((row + 1) * marks.length) / rows));
    const xs = [];
    chunk.forEach((bar, index) => {
      const spot = Math.min(last, Math.max(0, yearToX(bar.markerYear, domain, width)));
      xs.push(index ? Math.max(spot, xs[index - 1] + MARK_PITCH) : spot);
    });
    for (let index = xs.length - 1; index >= 0; index -= 1) {
      xs[index] = Math.min(xs[index], index === xs.length - 1 ? last : xs[index + 1] - MARK_PITCH);
    }
    chunk.forEach((bar, index) => placed.push({ bar, x: xs[index], row }));
  }
  return { marks: placed, rows };
}

function assignRows(bars) {
  const dated = bars.filter((bar) => !bar.missing);
  const ordered = [...dated].sort((a, b) => a.start - b.start || (a.end ?? 1e9) - (b.end ?? 1e9));
  const rowEnds = [];
  ordered.forEach((bar) => {
    const end = bar.end ?? Infinity;
    let row = 0;
    while ((rowEnds[row] ?? -Infinity) > bar.start) row += 1;
    rowEnds[row] = end;
    bar.row = row;
  });
  bars.forEach((bar) => {
    if (bar.missing) bar.row = 0;
  });
  return Math.max(1, rowEnds.length);
}

function buildLane(name, index, payload) {
  const ids = payload?.monarchList || [];
  const nodes = payload?.nodes || {};
  // A few listed rulers have no person record: nothing to name or open.
  const monarchs = ids.map((id, order) => {
    const person = nodes[id];
    if (!person) return null;
    return {
      id,
      label: person.label || id,
      family: typeof person.family === 'string' ? person.family : '',
      order,
      segments: reignSegments(person, name),
    };
  }).filter(Boolean);
  const bars = [];
  monarchs.forEach((monarch, order) => {
    if (!monarch.segments.length) {
      bars.push({
        id: monarch.id,
        label: monarch.label,
        order,
        start: null,
        end: null,
        family: monarch.family,
        openEnded: false,
        missing: true,
        markerYear: null,
        row: 0,
      });
      return;
    }
    monarch.segments.forEach((segment) => {
      bars.push({
        id: monarch.id,
        label: monarch.label,
        order,
        start: segment.start,
        end: segment.end,
        family: monarch.family,
        openEnded: segment.openEnded,
        missing: false,
        markerYear: null,
        row: 0,
      });
    });
  });
  return {
    monarchy: name,
    index,
    color: monarchyColors(index).male,
    monarchs,
    bars,
    rowCount: assignRows(placeUndated(bars) || bars),
  };
}

export function buildReignLanes(payloads, selected) {
  const lanes = [];
  (selected || []).forEach((name, index) => {
    const payload = payloads?.[index];
    if (!payload || payload.type === 'house') return;
    lanes.push(buildLane(name, index, payload));
  });
  return lanes;
}

export function sharedDomain(lanes, nowYear) {
  let start = Infinity;
  let end = -Infinity;
  let open = false;
  (lanes || []).forEach((lane) => {
    lane.bars.forEach((bar) => {
      if (bar.missing || bar.start == null) return;
      start = Math.min(start, bar.start);
      if (bar.end != null) end = Math.max(end, bar.end);
      if (bar.openEnded) open = true;
    });
  });
  if (start === Infinity) return { start: 0, end: 1 };
  if (end === -Infinity) end = start;
  if (open) end = Math.max(end, nowYear);
  if (end <= start) end = start + 1;
  return { start, end };
}

export function yearToX(year, domain, width) {
  const span = domain.end - domain.start;
  if (!(span > 0)) return 0;
  return ((year - domain.start) / span) * width;
}

export function laneCoverage(lane) {
  const missing = lane.monarchs.filter((monarch) => monarch.segments.length === 0);
  const open = lane.monarchs.filter((monarch) => monarch.segments.some((part) => part.openEnded));
  const withStartAndEnd = lane.monarchs.filter((monarch) => (
    monarch.segments.some((part) => part.start != null && part.end != null)
  ));
  return {
    total: lane.monarchs.length,
    withStartAndEnd: withStartAndEnd.length,
    open: open.length,
    missing,
  };
}

export function successiveBreaks(monarchs) {
  const breaks = [];
  for (let i = 1; i < monarchs.length; i += 1) {
    const previous = monarchs[i - 1];
    const current = monarchs[i];
    const ends = previous.segments.map((part) => part.end).filter((year) => year != null);
    const starts = current.segments.map((part) => part.start).filter((year) => year != null);
    if (!ends.length || !starts.length) continue;
    const end = Math.max(...ends);
    const start = Math.min(...starts);
    if (start > end + 1) {
      breaks.push({
        after: previous.label,
        end,
        before: current.label,
        start,
        years: start - end,
      });
    }
  }
  return breaks;
}

export function formatReignYear(year) {
  if (year == null) return '';
  if (year > 0) return String(year);
  return `${1 - year} BCE`;
}
