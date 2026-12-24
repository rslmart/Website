// Shareable view: ?trees=England,France&person=Q123&focus=Q456
//
// trees is the selection (left out when it is the default), person is the
// person whose details are pinned open, and focus is focusedPersonId, the
// person whose hourglass is showing. Other query parameters and the hash stay.

const QID = /^Q\d+$/;

export function isQid(id) {
  return typeof id === 'string' && QID.test(id);
}

function sameList(a, b) {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

// Null when the address has no link. Unknown trees and malformed ids are
// dropped here; a person who is not in the loaded trees is dropped later.
export function readTreeLink(search, knownTrees) {
  const params = new URLSearchParams(search);
  if (!['trees', 'person', 'focus'].some((key) => params.has(key))) return null;
  const known = new Set(knownTrees);
  const named = (params.get('trees') || '').split(',').map((name) => name.trim());
  const person = params.get('person');
  const focus = params.get('focus');
  return {
    trees: [...new Set(named.filter((name) => known.has(name)))],
    person: isQid(person) ? person : null,
    focus: isQid(focus) ? focus : null,
  };
}

// The address for this view, or the current one when nothing changes.
export function treeLinkHref(href, { trees, person, focus }, defaultTrees) {
  const url = new URL(href);
  const params = url.searchParams;
  const wanted = {
    trees: trees.length && !sameList(trees, defaultTrees) ? trees.join(',') : null,
    person: person || null,
    focus: focus || null,
  };
  if (Object.entries(wanted).every(([key, value]) => params.get(key) === value)) return href;
  Object.entries(wanted).forEach(([key, value]) => {
    if (value) params.set(key, value);
    else params.delete(key);
  });
  // Commas are legal in a query; keep the tree list readable.
  url.search = params.toString().replace(/%2C/g, ',');
  return url.href;
}

// Replaces the current entry, so Back still leaves the page.
export function writeTreeLink(view, defaultTrees) {
  const href = treeLinkHref(window.location.href, view, defaultTrees);
  if (href !== window.location.href) {
    window.history.replaceState(window.history.state, '', href);
  }
}
