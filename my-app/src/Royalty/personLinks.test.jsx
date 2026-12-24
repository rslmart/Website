import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import NodeToolTip from './NodeToolTip';
import { MARK_PITCH, MARK_WIDTH, buildReignLanes, placeMarks, sharedDomain } from './reignBars';

const ROYALTY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/royalty');

describe('person source links', () => {
  it('gives monarchs Wikidata and Wikipedia, others Wikidata only, and marriages none', () => {
    const { rerender } = render(<NodeToolTip data={{ id: 'Q7207', label: 'Henry VIII', monarch: true }} />);
    const wikidata = screen.getByRole('link', { name: 'Henry VIII on Wikidata (opens in a new tab)' });
    expect(wikidata).toHaveAttribute('href', 'https://www.wikidata.org/wiki/Q7207');
    expect(wikidata).toHaveAttribute('target', '_blank');
    expect(wikidata).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByRole('link', { name: /on Wikipedia/ }))
      .toHaveAttribute('href', 'https://www.wikidata.org/wiki/Special:GoToLinkedPage/enwiki/Q7207');

    rerender(<NodeToolTip data={{ id: 'Q80823', label: 'Anne Boleyn' }} />);
    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual(['Wikidata']);

    rerender(<NodeToolTip data={{ id: 'Q1-Q2', label: '', type: 'marriage' }} />);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('says so when the clipboard is refused, without throwing', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: () => Promise.reject(new Error('denied')) } });
    render(<NodeToolTip data={{ id: 'Q7207', label: 'Henry VIII' }} pinned />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    });
    expect(screen.getByRole('status')).toHaveTextContent('Could not copy');
    vi.unstubAllGlobals();
  });
});

describe('undated reign marks', () => {
  const undated = (id, order, markerYear) => ({ id, label: id, order, missing: true, markerYear, row: 0 });

  it('separates marks stacked on one year, in list order, and wraps when the track is narrow', () => {
    const bars = [1, 2, 3, 4, 5].map((n) => undated(`Q${n}`, n, 1000));
    const domain = { start: 900, end: 1100 };
    const { marks, rows } = placeMarks(bars, domain, 400);
    expect(rows).toBe(1);
    expect(marks.map((mark) => mark.bar.id)).toEqual(['Q1', 'Q2', 'Q3', 'Q4', 'Q5']);
    marks.slice(1).forEach((mark, index) => expect(mark.x - marks[index].x).toBeGreaterThanOrEqual(MARK_PITCH));
    expect(marks[0].x).toBe(200); // starts at its own spot, not at an invented year

    const narrow = placeMarks(bars, domain, 30);
    expect(narrow.rows).toBe(2);
    narrow.marks.forEach((mark) => expect(mark.x + MARK_WIDTH).toBeLessThanOrEqual(30));
  });

  it('leaves no two undated marks overlapping in any tree, on a phone or a desktop', () => {
    const index = JSON.parse(readFileSync(path.join(ROYALTY, 'index.json'), 'utf8'));
    index.monarchies.forEach((name) => {
      const payload = JSON.parse(gunzipSync(readFileSync(path.join(ROYALTY, `${name}.json.gz`))).toString('utf8'));
      const lanes = buildReignLanes([payload], [name]);
      const domain = sharedDomain(lanes, 2026);
      [276, 1200].forEach((width) => {
        lanes.forEach((lane) => {
          const { marks } = placeMarks(lane.bars, domain, width);
          expect(marks.length, name).toBe(lane.bars.filter((bar) => bar.missing && bar.markerYear != null).length);
          marks.slice(1).forEach((mark, i) => {
            if (mark.row === marks[i].row) expect(mark.x - marks[i].x, `${name} @${width}`).toBeGreaterThanOrEqual(MARK_PITCH);
          });
        });
      });
    });
  });
});
