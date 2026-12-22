import { describe, expect, it } from 'vitest';
import { reignSegments } from './reignBars';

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
