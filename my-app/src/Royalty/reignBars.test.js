import { describe, expect, it } from 'vitest';
import { formatReignYear, reignSegments } from './reignBars';

function office({ label, start, end }) {
  return {
    label,
    'start time': start,
    'end time': end,
  };
}

describe('reignSegments open crown', () => {
  it('keeps a last monarch’s open crown', () => {
    const segments = reignSegments({
      'position held': [
        office({
          label: 'Prince of Wales',
          start: '+1958-07-26T00:00:00Z',
          end: '+2022-09-08T00:00:00Z',
        }),
        office({
          label: 'monarch of the United Kingdom',
          start: '+2022-09-08T00:00:00Z',
        }),
      ],
    }, 'England');

    expect(segments).toEqual([{ start: 2022, end: null, openEnded: true }]);
  });

  it('does not keep a closed crown or an open office that is not a crown', () => {
    const closedCrown = reignSegments({
      'position held': [
        office({
          label: 'king',
          start: '+2010-01-01T00:00:00Z',
          end: '+2020-01-01T00:00:00Z',
        }),
      ],
    }, 'England');
    const openGovernor = reignSegments({
      'position held': [
        office({
          label: 'governor',
          start: '+2022-09-08T00:00:00Z',
        }),
      ],
    }, 'England');
    const latestOpenCrown = reignSegments({
      'position held': [
        office({
          label: 'king',
          start: '+2010-01-01T00:00:00Z',
          end: '+2020-01-01T00:00:00Z',
        }),
        office({
          label: 'king',
          start: '+1990-01-01T00:00:00Z',
        }),
        office({
          label: 'monarch',
          start: '+2022-09-08T00:00:00Z',
        }),
        office({
          label: 'governor',
          start: '+2024-01-01T00:00:00Z',
        }),
      ],
    }, 'England');

    expect(closedCrown).toEqual([]);
    expect(openGovernor).toEqual([]);
    expect(latestOpenCrown).toEqual([{ start: 2022, end: null, openEnded: true }]);
  });

  it('does not keep an open crown for a person who has a death date', () => {
    const segments = reignSegments({
      'date of death': '-1043-01-01T00:00:00Z',
      'position held': [
        office({
          label: 'monarch',
          start: '-1046-01-01T00:00:00Z',
        }),
      ],
    }, 'England');

    expect(segments).toEqual([]);
  });
});

describe('reignSegments on a BCE tree', () => {
  it('draws a Ptolemaic pharaoh’s reign in BCE years', () => {
    const segments = reignSegments({
      'date of death': { time: '-0282-01-01T00:00:00Z', precision: 9 },
      'position held': [office({ label: 'pharaoh', start: '-0304-01-01T00:00:00Z', end: '-0282-01-01T00:00:00Z' })],
    }, 'Ptolemaic');

    expect(segments).toEqual([{ start: -304, end: -282, openEnded: false }]);
    expect(formatReignYear(segments[0].start)).toBe('305 BCE');
  });
});

describe('reignSegments from a noble title', () => {
  const amadeus = {
    'position held': [office({ label: 'count of savoy' })],
    'noble title': [
      office({ label: 'count of savoy', start: '1343-01-01T00:00:00Z', end: '1383-01-01T00:00:00Z' }),
      office({ label: 'Duke of Chablais', start: '1343-01-01T00:00:00Z', end: '1383-01-01T00:00:00Z' }),
    ],
  };

  it('is used only when no office gives a reign', () => {
    expect(reignSegments(amadeus, 'Savoy')).toEqual([{ start: 1343, end: 1383, openEnded: false }]);
    const held = { ...amadeus, 'position held': [office({ label: 'Duke of Savoy', start: '1350-01-01T00:00:00Z', end: '1360-01-01T00:00:00Z' })] };
    expect(reignSegments(held, 'Savoy')).toEqual([{ start: 1350, end: 1360, openEnded: false }]);
  });
});
