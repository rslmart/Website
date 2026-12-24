import { describe, expect, it } from 'vitest';
import { readTreeLink, treeLinkHref } from './treeLink';

const KNOWN = ['England', 'France', 'Kievan_Rus'];

describe('tree links', () => {
  it('reads known trees and Q-ids, and drops unknown trees and malformed ids', () => {
    expect(readTreeLink('?measure=1', KNOWN)).toBeNull();
    expect(readTreeLink('?trees=France,Atlantis,France,Kievan_Rus&person=Q12&focus=12', KNOWN)).toEqual({
      trees: ['France', 'Kievan_Rus'],
      person: 'Q12',
      focus: null,
    });
    expect(readTreeLink('?trees=Atlantis&person=Q404', KNOWN)).toEqual({ trees: [], person: 'Q404', focus: null });
  });

  it('writes trees, person and focus, keeps other parameters and the hash, and stays clean by default', () => {
    const base = 'https://makoa.link/RoyalTree?measure=1#top';
    expect(treeLinkHref(base, { trees: ['England', 'France'], person: 'Q1', focus: 'Q2' }, ['England']))
      .toBe('https://makoa.link/RoyalTree?measure=1&trees=England,France&person=Q1&focus=Q2#top');
    expect(treeLinkHref('https://makoa.link/RoyalTree?trees=France&person=Q1', { trees: ['England'], person: null, focus: null }, ['England']))
      .toBe('https://makoa.link/RoyalTree');
    // Nothing to change leaves the address exactly as it was.
    expect(treeLinkHref('https://makoa.link/RoyalTree?measure', { trees: ['England'], person: null, focus: null }, ['England']))
      .toBe('https://makoa.link/RoyalTree?measure');
  });
});
