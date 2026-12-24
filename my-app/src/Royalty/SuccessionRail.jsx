import React from 'react';
import PropTypes from 'prop-types';
import { MARK_WIDTH, dynastyColor, formatReignYear, placeMarks } from './reignBars';
import './RoyalTreeStyle.css';

function barLabel(bar) {
  if (bar.missing) return `${bar.label}, no dated reign`;
  const start = formatReignYear(bar.start);
  if (bar.openEnded) return `${bar.label}, ${start}– , open-ended`;
  return `${bar.label}, ${start}–${formatReignYear(bar.end)}`;
}

function barLayout(bar, domain) {
  const span = domain.end - domain.start;
  const year = bar.start;
  if (year == null || !(span > 0)) return null;
  const end = bar.openEnded || bar.end == null ? domain.end : bar.end;
  const left = ((year - domain.start) / span) * 100;
  const width = ((end - year) / span) * 100;
  // Shorter reigns sit on top, so a few months is not hidden by the next reign.
  const zIndex = Math.max(1, 200 - Math.round(end - year));
  return { left, width, zIndex };
}

const ROW = 16;
// Used until the track has been measured (and in tests, which have no layout).
const DEFAULT_TRACK_WIDTH = 1000;

function SuccessionRail({
  lanes,
  domain,
  collapsed,
  highlightId = null,
  onToggle,
  onSelect,
}) {
  const count = lanes.length;
  const axisRef = React.useRef(null);
  const [trackWidth, setTrackWidth] = React.useState(0);
  React.useEffect(() => {
    const element = axisRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => setTrackWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const width = trackWidth || DEFAULT_TRACK_WIDTH;
  const button = (bar, key, style) => {
    const active = bar.id === highlightId;
    return (
      <button
        key={key}
        type="button"
        className={[
          'succession-rail-bar',
          bar.missing ? 'is-gap' : '',
          bar.openEnded ? 'is-open' : '',
          active ? 'is-active' : '',
        ].filter(Boolean).join(' ')}
        style={style}
        title={barLabel(bar)}
        aria-label={barLabel(bar)}
        aria-current={active ? 'true' : undefined}
        data-person={bar.id}
        data-order={bar.order}
        data-start={bar.start ?? ''}
        data-end={bar.end ?? ''}
        data-open={bar.openEnded ? 'true' : 'false'}
        data-missing={bar.missing ? 'true' : 'false'}
        onClick={() => onSelect(bar.id)}
      />
    );
  };
  return (
    <section
      className={`succession-rail${collapsed ? ' is-collapsed' : ''}`}
      aria-label="Reigns"
      data-domain-start={domain.start}
      data-domain-end={domain.end}
    >
      <div className="succession-rail-header">
        <button
          type="button"
          className="succession-rail-toggle"
          aria-expanded={!collapsed}
          aria-controls="succession-rail-lanes"
          onClick={onToggle}
        >
          {collapsed ? 'Show reigns' : 'Hide reigns'}
        </button>
        <span className="succession-rail-title">
          {count === 1 ? '1 monarchy' : `${count} monarchies`}
        </span>
      </div>
      <div id="succession-rail-lanes" hidden={collapsed}>
        <div className="succession-rail-axis" aria-hidden="true">
          <span />
          <span className="succession-rail-axis-track" ref={axisRef}>
            <span>{formatReignYear(domain.start)}</span>
            <span>{formatReignYear(Math.round((domain.start + domain.end) / 2))}</span>
            <span>{formatReignYear(domain.end)}</span>
          </span>
        </div>
        {lanes.map((lane) => {
          const marks = placeMarks(lane.bars, domain, width);
          return (
            <div className="succession-rail-lane" key={lane.monarchy} data-lane={lane.monarchy}>
              <span className="succession-rail-name" title={lane.monarchy.replace(/_/g, ' ')}>
                <span className="succession-rail-swatch" style={{ background: lane.color }} />
                {lane.monarchy.replace(/_/g, ' ')}
              </span>
              <div
                className="succession-rail-track"
                data-lane-track={lane.monarchy}
                style={{ height: (lane.rowCount + marks.rows) * ROW + 4 }}
              >
                {lane.bars.map((bar, index) => {
                  if (bar.missing) return null;
                  const layout = barLayout(bar, domain);
                  if (!layout) return null;
                  return button(bar, `${bar.id}-${bar.start}-${index}`, {
                    left: `${layout.left}%`,
                    width: `${layout.width}%`,
                    top: 2 + bar.row * ROW,
                    zIndex: layout.zIndex,
                    backgroundColor: dynastyColor(bar.family, lane.color),
                  });
                })}
                {marks.marks.map(({ bar, x, row }) => button(bar, `${bar.id}-gap-${bar.order}`, {
                  left: `${(x / width) * 100}%`,
                  width: `${MARK_WIDTH}px`,
                  top: 2 + (lane.rowCount + row) * ROW,
                  borderColor: dynastyColor(bar.family, '#1c1c1c'),
                }))}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

SuccessionRail.propTypes = {
  lanes: PropTypes.arrayOf(PropTypes.shape({
    monarchy: PropTypes.string.isRequired,
    color: PropTypes.string.isRequired,
    rowCount: PropTypes.number.isRequired,
    bars: PropTypes.array.isRequired,
  })).isRequired,
  domain: PropTypes.shape({
    start: PropTypes.number.isRequired,
    end: PropTypes.number.isRequired,
  }).isRequired,
  collapsed: PropTypes.bool.isRequired,
  highlightId: PropTypes.string,
  onToggle: PropTypes.func.isRequired,
  onSelect: PropTypes.func.isRequired,
};

export default React.memo(SuccessionRail);
