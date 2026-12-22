import React, { Component } from 'react';
import { ResponsiveContainer, LineChart, CartesianGrid, BarChart, Bar, XAxis, YAxis, Tooltip, Line, ReferenceArea } from 'recharts';
// NOAA Oceanic Niño Index is fetched at runtime from public/snow/oni.json
// (see ONI_URL). Season S is the DJF anomaly CPC labels year S+1.
// https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt
import HomeButton from '../components/HomeButton';
import MobileDrawer from '../components/MobileDrawer';
import { withViewport } from '../hooks/useViewport';
import useThemeTokens from '../hooks/useThemeTokens';
import './Snow.css';
import {
    AVERAGE_SEASON,
    LA_NINA_AVG,
    EL_NINO_AVG,
    MAX_LOW_SAMPLE_STEP_INCHES,
    buildChartRows,
    convertData,
    MIN_SNAPSHOT_PEERS,
    passSnapshot,
    pickExtremeSeasons,
    previousSeasonWithData,
    resolveSeason,
    seasonHasData,
} from './snowStats';

/*
TODO:
Add links
    Ski resort
    WSDOT webcams
Add forecast?

Done:
- Average season line (per-calendar-day mean across all seasons)
- La Nina / El Nino average lines (ONI-classified, per-calendar-day mean)
- Runtime data lives in public/snow/ and is refreshed locally with
  `npm run snow:refresh` (my-app).
 */

// Fetched at runtime from public/snow/. Refresh with `npm run snow:refresh`.
const SNOW_DATA_URL = process.env.PUBLIC_URL + '/snow/pass_snowfall_data.json';
const SNOW_META_URL = process.env.PUBLIC_URL + '/snow/meta.json';
const ENSO_URL = process.env.PUBLIC_URL + '/snow/enso.json';
const ONI_URL = process.env.PUBLIC_URL + '/snow/oni.json';

// ENSO classification from an ONI DJF anomaly (standard +/-0.5 thresholds).
const ensoPhase = (anom) => {
    if (anom === undefined || anom === null) return null;
    if (anom >= 0.5) return 'El Nino';
    if (anom <= -0.5) return 'La Nina';
    return 'Neutral';
}

// The phase keys match enso.json and the CSS; this is how they are shown.
const spellPhase = (text) => text.replace('Nino', 'Niño').replace('Nina', 'Niña');

const ensoStrength = (anom) => {
    const a = Math.abs(anom);
    if (a < 0.5) return '';
    if (a < 1.0) return 'weak';
    if (a < 1.5) return 'moderate';
    if (a < 2.0) return 'strong';
    return 'very strong';
}

// Signed ONI anomaly value, e.g. "+1.50" or "-0.37".
const formatOni = (anom) => (anom === undefined || anom === null)
    ? '?'
    : `${anom > 0 ? '+' : ''}${anom.toFixed(2)}`;

const formatWeek = (iso) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!match) return '';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${Number(match[3])} ${months[Number(match[2]) - 1]} ${match[1]}`;
};

const seasonMap = (oni) => (
    oni && oni.seasons && typeof oni.seasons === 'object' ? oni.seasons : {}
);

const anomalyOf = (oni, season) => {
    const value = seasonMap(oni)[season];
    return typeof value === 'number' ? value : undefined;
};

const formatFetchedAt = (value) => {
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value || ''));
    return match ? formatWeek(match[1]) : '';
};

// Finished-winter label, e.g. "La Niña, moderate (ONI -1.47)".
const describeAnomaly = (anom) => {
    const phase = ensoPhase(anom);
    if (!phase) return null;
    if (phase === 'Neutral') return `Neutral (ONI ${formatOni(anom)})`;
    return `${spellPhase(phase)}, ${ensoStrength(anom)} (ONI ${formatOni(anom)})`;
};

// Current badge: the CPC alert plus the latest overlapping ONI season.
// A snowfall year with no DJF yet uses that latest row, not last winter.
const describeCurrentStatus = (oni, enso) => {
    const latest = oni && oni.latest;
    const value = latest && Number(latest.value);
    const hasValue = Number.isFinite(value);
    const alertName = (enso && enso.status) || '';
    if (!hasValue && !alertName) return null;
    const phase = hasValue ? ensoPhase(value) : (enso && enso.phase);
    const head = alertName || phase;
    if (!head) return null;
    if (!hasValue) return spellPhase(head);
    const seasonLabel = latest.season && latest.year != null
        ? `${latest.season} ${latest.year}`
        : '';
    const asOf = formatFetchedAt(oni.fetchedAt);
    const bits = [`ONI ${formatOni(value)}`];
    if (seasonLabel) bits.push(seasonLabel);
    if (asOf) bits.push(`as of ${asOf}`);
    return `${spellPhase(head)} (${bits.join(', ')})`;
};

const statusPhase = (oni, enso) => {
    const latest = oni && oni.latest;
    const value = latest && Number(latest.value);
    if (Number.isFinite(value)) return ensoPhase(value);
    return (enso && enso.phase) || null;
};

// Series strokes, measured 2026-11-17 against the page background and the
// low-confidence band in both themes. Each pair is at least 3:1. Average
// keeps --chart-reference, which already clears that bar per theme.
const SERIES_COLOR = {
    current: '#8855CC',
    previous: '#0F766E',
    highest: '#1E8A45',
    lowest: '#C25A16',
    laNina: '#2A7CC0',
    elNino: '#C4473A',
};

const AXIS_MONTHS = ['Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'];

// "2025" -> "2025–26". Baseline names (Average, La Nina avg) pass through.
const seasonRange = (season) => {
    if (!/^\d{4}$/.test(String(season))) return String(season);
    const end = String(Number(season) + 1).slice(-2);
    return `${season}\u2013${end}`;
};

const seriesLabel = (season, role) => (
    role ? `${seasonRange(season)} (${role})` : seasonRange(season)
);

// Phone widths skip the 15th, and the narrowest phones also skip every other
// month, so the remaining month names have room.
const axisTicks = (width) => {
    const months = width <= 480
        ? AXIS_MONTHS.filter((_, index) => index % 2 === 0)
        : AXIS_MONTHS;
    if (width > 1100) {
        return AXIS_MONTHS.flatMap((month) => [`1-${month}`, `15-${month}`]);
    }
    return months.map((month) => `1-${month}`);
};

const formatAxisTick = (value, width) => {
    const [day, month] = String(value).split('-');
    if (!month) return String(value);
    return width > 1100 ? `${month} ${day}` : month;
};

const formatCalendarDay = (value) => {
    const [day, month] = String(value).split('-');
    return month ? `${month} ${day}` : String(value);
};

const prefersReducedMotion = () => (
    typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
);

const listen = (target, event, handler) => {
    if (!target) return () => {};
    if (typeof target.addEventListener === 'function') {
        target.addEventListener(event, handler);
        return () => target.removeEventListener(event, handler);
    }
    if (typeof target.addListener === 'function') {
        target.addListener(handler);
        return () => target.removeListener(handler);
    }
    return () => {};
};


// 1 -> "1st", 12 -> "12th", 22 -> "22nd".
const ordinal = (n) => {
    const tens = n % 100;
    if (tens >= 11 && tens <= 13) return `${n}th`;
    return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'}`;
};

const formatInches = (value) => `${Math.round(value * 10) / 10} in`;

// The comparison line under the snapshot figures.
const describeComparison = (snapshot) => {
    const { comparison } = snapshot;
    const by = `By ${formatWeek(snapshot.date)}`;
    if (!comparison.available) {
        if (comparison.reason === 'no-total') return 'No snowfall total in this report, so no comparison with other winters.';
        return `Too few earlier winters reported on this date to compare (${comparison.peers} of ${MIN_SNAPSHOT_PEERS} needed).`;
    }
    // Early in the season the mean can be a fraction of an inch; never show it as 0.
    const { mean } = comparison;
    const usualInches = mean < 1 ? Number(mean.toPrecision(2)) : Math.round(mean);
    const usual = comparison.percent === null
        ? 'earlier winters averaged 0 in'
        : `${Math.round(comparison.percent)}% of the usual ${usualInches} in`;
    const tied = comparison.tiedWith
        ? ` (tied with ${comparison.tiedWith} other${comparison.tiedWith === 1 ? '' : 's'})`
        : '';
    return `${by}: ${usual}, ${ordinal(comparison.rank)} snowiest of ${comparison.winters} winters${tied}.`;
};

// "How is this winter going?" for the selected pass, anchored to its latest
// report and independent of the chart's season controls.
function PassSnapshot({ snapshot }) {
    if (snapshot.status === 'none') {
        return (
            <section className="snow-snapshot" aria-label="Latest report" data-testid="pass-snapshot">
                <p className="snow-snapshot-when">No reports from this pass yet.</p>
            </section>
        );
    }
    const value = (inches) => (inches === null ? 'Not reported' : formatInches(inches));
    return (
        <section className="snow-snapshot" aria-label="Latest report" data-testid="pass-snapshot">
            {snapshot.status === 'previous' ? (
                <p className="snow-snapshot-note">No report yet this winter ({seasonRange(snapshot.currentSeason)}).</p>
            ) : null}
            <p className="snow-snapshot-when">
                {snapshot.status === 'previous' ? 'Last report' : 'Latest report'}: {formatWeek(snapshot.date)} · {seasonRange(snapshot.season)} winter
            </p>
            <dl className="snow-snapshot-figures">
                <div>
                    <dt>Snow depth</dt>
                    <dd>{value(snapshot.depth)}</dd>
                </div>
                <div>
                    <dt>Snowfall so far</dt>
                    <dd>{value(snapshot.total)}</dd>
                </div>
            </dl>
            <p className="snow-snapshot-compare">{describeComparison(snapshot)}</p>
        </section>
    );
}

const passNames = {
    'Blewett_Pass_US-97': 'Blewett Pass US-97',
    'Sherman_Pass_SR-20': 'Sherman Pass SR-20',
    'Stevens_Pass_US-2': 'Stevens Pass US-2',
    'Snoqualmie_Pass_I-90': 'Snoqualmie Pass I-90',
    'White_Pass_US-12': 'White Pass US-12'
}

class Snow extends Component {
    constructor(props) {
        super(props);

        this.state = {
            snowFallData: null,
            dataThrough: '',
            loadError: null,
            currentEnso: null,
            oni: null,
            passName: "Stevens_Pass_US-2",
            currentSeason: "",
            previousSeason: "",
            highestSeason: "",
            lowestSeason: "",
            data: [],
            hiddenSeries: {},
            controlsDrawerOpen: false,
            reduceMotion: prefersReducedMotion(),
            viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1280,
        };
    }

    // Toggle one series on every chart. The key is the series role, so
    // "this season" and "highest" stay independent when they share a year.
    toggleSeries = (id) => {
        if (id === undefined || id === null) return;
        this.setState(prev => {
            const next = { ...prev.hiddenSeries };
            if (next[id]) {
                delete next[id];
            } else {
                next[id] = true;
            }
            return { hiddenSeries: next };
        });
    }

    tooltipFormatter = (value, name) => [
        typeof value === 'number' ? `${value.toFixed(1)} inches` : value,
        name,
    ]

    onChange = async (evt) => {
        if (evt.target.name === "passNameSelect") {
            this.changePass(evt.target.value, this.state.currentSeason);
        }
        if (evt.target.name === "seasonSelect") {
            this.changePass(this.state.passName, evt.target.value);
        }
    }

    componentDidMount() {
        this.mounted = true;
        this.loadData();
        this.motionMedia = window.matchMedia('(prefers-reduced-motion: reduce)');
        this.onMotionChange = () => {
            if (this.mounted) this.setState({ reduceMotion: this.motionMedia.matches });
        };
        this.removeMotionListener = listen(this.motionMedia, 'change', this.onMotionChange);
        this.onResize = () => {
            if (this.mounted) this.setState({ viewportWidth: window.innerWidth });
        };
        this.removeResizeListener = listen(window, 'resize', this.onResize);
    }

    componentWillUnmount() {
        this.mounted = false;
        if (this.removeMotionListener) this.removeMotionListener();
        if (this.removeResizeListener) this.removeResizeListener();
    }

    loadData = () => {
        this.setState({ loadError: null });
        fetch(ENSO_URL)
            .then(res => (res.ok ? res.json() : null))
            .then(currentEnso => {
                if (this.mounted && currentEnso && (currentEnso.status || currentEnso.anomaly != null)) {
                    this.setState({ currentEnso });
                }
            })
            .catch(() => {});
        fetch(ONI_URL)
            .then(res => (res.ok ? res.json() : null))
            .then(oni => {
                if (!this.mounted || !oni) return;
                this.setState({ oni }, () => {
                    if (this.state.snowFallData) {
                        this.changePass(this.state.passName, this.state.currentSeason || null);
                    }
                });
            })
            .catch(() => {});
        fetch(SNOW_META_URL)
            .then(res => (res.ok ? res.json() : null))
            .then(meta => {
                const through = meta && formatWeek(meta.dataThrough);
                if (this.mounted && through) this.setState({ dataThrough: meta.dataThrough });
            })
            .catch(() => {});
        fetch(SNOW_DATA_URL)
            .then(res => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.json();
            })
            .then(snowFallData => {
                if (!this.mounted) return;
                if (!snowFallData || !snowFallData[this.state.passName]) {
                    throw new Error('unexpected data format');
                }
                this.setState({ snowFallData }, () => {
                    this.changePass(this.state.passName, null);
                });
            })
            .catch(err => {
                console.error('Failed to load snowfall data', err);
                if (this.mounted) this.setState({ loadError: err.message || String(err) });
            });
    }

    changePass(passName, requestedSeason) {
        const { snowFallData } = this.state;
        const passData = snowFallData[passName] || {};
        const phaseOf = (season) => ensoPhase(anomalyOf(this.state.oni, season));
        const [chartData, highestPerYear_accumulatedSnowFall]
            = convertData(passName, snowFallData, phaseOf)

        // Keep the chosen season if this pass has it; otherwise (e.g.
        // Snoqualmie 2000 -> Stevens, whose data starts in 2004) fall back to
        // the pass's newest season with data.
        const currentSeason = resolveSeason(passData, requestedSeason);
        const previousSeason = previousSeasonWithData(passData, currentSeason);
        const { highestSeason, lowestSeason }
            = pickExtremeSeasons(passData, highestPerYear_accumulatedSnowFall);

        const seasons = [
            currentSeason,
            previousSeason,
            highestSeason,
            lowestSeason,
            AVERAGE_SEASON,
            LA_NINA_AVG,
            EL_NINO_AVG,
        ].filter(Boolean)

        this.setState({
            passName: passName,
            currentSeason: currentSeason || '',
            previousSeason: previousSeason || '',
            highestSeason: highestSeason || '',
            lowestSeason: lowestSeason || '',
            data: buildChartRows(chartData, seasons),
        });
    }

    lineSeries() {
        const { currentSeason, previousSeason, highestSeason, lowestSeason } = this.state;
        const specs = [];
        if (currentSeason) {
            specs.push({ id: 'current', season: currentSeason, role: 'this season', color: SERIES_COLOR.current });
        }
        if (previousSeason) {
            specs.push({ id: 'previous', season: previousSeason, role: 'last year', color: SERIES_COLOR.previous });
        }
        if (highestSeason) {
            specs.push({ id: 'highest', season: highestSeason, role: 'highest', color: SERIES_COLOR.highest });
        }
        if (lowestSeason) {
            specs.push({ id: 'lowest', season: lowestSeason, role: 'lowest', color: SERIES_COLOR.lowest });
        }
        specs.push({
            id: AVERAGE_SEASON,
            season: AVERAGE_SEASON,
            role: null,
            color: this.props.referenceColor,
            dash: '5 5',
        });
        specs.push({
            id: LA_NINA_AVG,
            season: LA_NINA_AVG,
            role: null,
            color: SERIES_COLOR.laNina,
            dash: '6 3',
            linesOnly: true,
        });
        specs.push({
            id: EL_NINO_AVG,
            season: EL_NINO_AVG,
            role: null,
            color: SERIES_COLOR.elNino,
            dash: '6 3',
            linesOnly: true,
        });
        return specs;
    }

    renderLegend(specs) {
        return (
            <div className="snow-legend">
                <p className="snow-legend-unit">Values in inches</p>
                <ul aria-label="Chart series, in inches">
                    {specs.map((spec) => {
                        const hidden = !!this.state.hiddenSeries[spec.id];
                        return (
                            <li key={spec.id}>
                                <button
                                    type="button"
                                    className={hidden ? 'snow-legend-button is-off' : 'snow-legend-button'}
                                    aria-pressed={!hidden}
                                    onClick={() => this.toggleSeries(spec.id)}
                                >
                                    <span
                                        className="snow-legend-swatch"
                                        style={{ background: spec.color }}
                                        aria-hidden="true"
                                    />
                                    {seriesLabel(spec.season, spec.role)}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            </div>
        );
    }

    renderAxes(isMobile) {
        const width = this.state.viewportWidth;
        const animate = !this.state.reduceMotion;
        return (
            <>
                <CartesianGrid strokeDasharray="3 3" vertical={!isMobile} />
                <XAxis
                    dataKey="name"
                    ticks={axisTicks(width)}
                    interval={0}
                    minTickGap={0}
                    tickFormatter={(value) => formatAxisTick(value, width)}
                    tick={{ fontSize: 12 }}
                    tickMargin={6}
                    padding={{ left: 16, right: 16 }}
                    height={32}
                />
                <YAxis
                    width={56}
                    tick={{ fontSize: 12 }}
                    label={{ value: 'Inches', angle: -90, position: 'insideLeft', style: { textAnchor: 'middle' } }}
                />
                <Tooltip
                    formatter={this.tooltipFormatter}
                    labelFormatter={formatCalendarDay}
                    isAnimationActive={animate}
                    animationDuration={animate ? 400 : 0}
                />
            </>
        );
    }

    renderLines(specs, suffix) {
        const animate = !this.state.reduceMotion;
        return specs.map((spec) => (
            <Line
                key={spec.id}
                dot={false}
                connectNulls
                isAnimationActive={animate}
                animationDuration={animate ? 400 : 0}
                dataKey={`${spec.season}${suffix}`}
                name={seriesLabel(spec.season, spec.role)}
                stroke={spec.color}
                strokeWidth={2.5}
                strokeDasharray={spec.dash}
                hide={!!this.state.hiddenSeries[spec.id]}
            />
        ));
    }

    renderLineChart(title, dataKey, specs) {
        const isMobile = this.props.viewport && this.props.viewport.isMobile;
        const titleId = `snow-${dataKey}-title`;
        return (
            <section className="snow-chart" aria-labelledby={titleId}>
                <h2 id={titleId} className="snow-chart-title">{title}</h2>
                <div className={isMobile ? 'snow-chart-plot is-mobile' : 'snow-chart-plot'}>
                    <ResponsiveContainer width="100%" height="100%">
                        <LineChart
                            data={this.state.data}
                            margin={{ top: 8, right: 8, left: 12, bottom: 0 }}
                        >
                            {!this.state.hiddenSeries[AVERAGE_SEASON] && lowConfidenceSpans(this.state.data).map(([x1, x2]) => (
                                <ReferenceArea
                                    key={`${x1}-${x2}`}
                                    x1={x1}
                                    x2={x2}
                                    fill={this.props.bandColor}
                                    fillOpacity={1}
                                    strokeOpacity={0}
                                    ifOverflow="hidden"
                                />
                            ))}
                            {this.renderAxes(isMobile)}
                            {this.renderLines(specs, dataKey)}
                        </LineChart>
                    </ResponsiveContainer>
                </div>
                {this.renderLegend(specs)}
            </section>
        );
    }

    renderBarChart(specs) {
        const isMobile = this.props.viewport && this.props.viewport.isMobile;
        const animate = !this.state.reduceMotion;
        return (
            <section className="snow-chart" aria-labelledby="snow-daily-title">
                <h2 id="snow-daily-title" className="snow-chart-title">New Daily Snowfall</h2>
                <div className={isMobile ? 'snow-chart-plot is-mobile' : 'snow-chart-plot'}>
                    <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                            data={this.state.data}
                            margin={{ top: 8, right: 8, left: 12, bottom: 0 }}
                            barSize={40}
                            barGap={-40}
                        >
                            {this.renderAxes(isMobile)}
                            {specs.map((spec) => (
                                <Bar
                                    key={spec.id}
                                    isAnimationActive={animate}
                                    animationDuration={animate ? 400 : 0}
                                    dataKey={`${spec.season}newDailySnowFall`}
                                    name={seriesLabel(spec.season, spec.role)}
                                    fill={spec.color}
                                    stroke={spec.color}
                                    hide={!!this.state.hiddenSeries[spec.id]}
                                />
                            ))}
                        </BarChart>
                    </ResponsiveContainer>
                </div>
                {this.renderLegend(specs)}
            </section>
        );
    }

    liveSeasonText(season) {
        const text = describeAnomaly(anomalyOf(this.state.oni, season));
        if (!text) return `${seasonRange(season)} season`;
        return `${seasonRange(season)} season: ${text}`;
    }

    renderHeading() {
        return (
            <div className="snow-heading">
                <p className="snow-kicker">WA Snowfall</p>
                <h1 className="snow-title">{passNames[this.state.passName]}</h1>
                <p className="snow-season-line">
                    {this.liveSeasonText(this.state.currentSeason)}
                </p>
            </div>
        );
    }

    renderLabeledSelect({ id, label, name, value, children, autoFocus = false }) {
        return (
            <label className="snow-field" htmlFor={id}>
                <span>{label}</span>
                <select
                    id={id}
                    name={name}
                    value={value}
                    autoFocus={autoFocus}
                    onChange={evt => this.onChange(evt)}
                >
                    {children}
                </select>
            </label>
        );
    }

    closeControls = () => {
        this.setState({ controlsDrawerOpen: false }, () => {
            if (this.controlsButton) this.controlsButton.focus();
        });
    }

    render() {
        const isMobile = this.props.viewport && this.props.viewport.isMobile;

        if (!this.state.snowFallData) {
            return (
                <div className="snow-status">
                    <HomeButton />
                    <h1>WA Snowfall</h1>
                    {this.state.loadError ? (
                        <>
                            <div role="alert">
                                Couldn't load WA Snowfall data ({this.state.loadError}).
                            </div>
                            <button type="button" className="btn-primary snow-controls" onClick={this.loadData}>
                                Retry
                            </button>
                        </>
                    ) : (
                        'Loading WA Snowfall data...'
                    )}
                </div>
            );
        }

        // The badge is the CPC alert plus the latest ONI season. It does not
        // look up a DJF value the current snowfall year does not have yet.
        const live = this.state.currentEnso;
        const badgeText = describeCurrentStatus(this.state.oni, live);
        const currentEnsoPhase = statusPhase(this.state.oni, live) || 'Neutral';
        const latest = this.state.oni && this.state.oni.latest;
        const asOf = formatFetchedAt(this.state.oni && this.state.oni.fetchedAt);
        const latestLabel = latest && latest.season && latest.year != null
            ? `${latest.season} ${latest.year}`
            : '';
        const winterLine = latestLabel && asOf ? `${latestLabel} · as of ${asOf}` : 'NOAA CPC';

        const seasonOptions = Object.keys(this.state.snowFallData[this.state.passName])
            .filter(season => seasonHasData(this.state.snowFallData[this.state.passName][season]));
        const ensoBadge = (
            <span className="enso-badge" data-phase={currentEnsoPhase}>
                {badgeText || 'Unavailable'}
            </span>
        );

        const lineSpecs = this.lineSeries();
        const barSpecs = lineSpecs.filter(spec => !spec.linesOnly);
        const passOptions = Object.keys(passNames).map(name =>
            <option key={name} value={name}>{passNames[name]}</option>
        );
        const seasonChoices = seasonOptions.map(season => {
            const anom = anomalyOf(this.state.oni, season);
            return (
                <option key={season} value={season}>
                    {seasonRange(season)}{anom === undefined ? '' : `: ${spellPhase(ensoPhase(anom))} (${formatOni(anom)})`}
                </option>
            );
        });

        return (
            <div className="snow-page">
                <HomeButton />
                {isMobile ? (
                    <header className="snow-header is-mobile">
                        {this.renderHeading()}
                        <button
                            type="button"
                            className="btn-primary snow-controls"
                            ref={(node) => { this.controlsButton = node; }}
                            onClick={() => this.setState({ controlsDrawerOpen: true })}
                        >
                            Controls
                        </button>
                    </header>
                ) : (
                    <header className="snow-header">
                        {this.renderHeading()}
                        <div className="snow-enso">
                            <span className="snow-enso-caption">Current ENSO status</span>
                            {ensoBadge}
                            <span className="snow-enso-winter">
                                {winterLine}
                            </span>
                        </div>
                        <div className="snow-selects">
                            {this.renderLabeledSelect({
                                id: 'snow-pass',
                                label: 'Mountain pass',
                                name: 'passNameSelect',
                                value: this.state.passName,
                                children: passOptions,
                            })}
                            {this.renderLabeledSelect({
                                id: 'snow-season',
                                label: 'Season',
                                name: 'seasonSelect',
                                value: this.state.currentSeason,
                                children: seasonChoices,
                            })}
                        </div>
                    </header>
                )}
                <div className={isMobile ? 'snow-main is-mobile' : 'snow-main'}>
                    <PassSnapshot snapshot={passSnapshot(
                        this.state.snowFallData[this.state.passName],
                        this.state.snowFallData.lastDate && this.state.snowFallData.lastDate[this.state.passName],
                    )} />
                    {this.renderLineChart('Snow Depth', 'totalSnowFall', lineSpecs)}
                    {this.renderLineChart('Accumulated Snowfall', 'accumulatedSnowFall', lineSpecs)}
                    <p className="snow-note" data-testid="season-tail-note">
                        September and June readings are charted. Shading marks days averaged from only 3–6 seasons; on those days each average stays within {MAX_LOW_SAMPLE_STEP_INCHES} inches of the previous day.
                    </p>
                    {this.renderBarChart(barSpecs)}
                    {formatWeek(this.state.dataThrough) ? (
                        <p className="snow-source" data-testid="data-through">
                            Data through {formatWeek(this.state.dataThrough)}
                        </p>
                    ) : null}
                    <div className="snow-source">
                        Data Source: {' '}
                        <a
                            href="https://wsdot.com/travel/real-time/mountainpasses/snowfallreport"
                            target="_blank"
                            rel="noopener noreferrer"
                        >
                            WSDOT Snowfall Data
                        </a>
                    </div>
                </div>
                {isMobile && (
                    <MobileDrawer
                        open={this.state.controlsDrawerOpen}
                        onClose={this.closeControls}
                        title="Snowfall controls"
                    >
                        <div className="mobile-drawer-section">Current ENSO status</div>
                        <div className="snow-enso">
                            {ensoBadge}
                            <span className="snow-enso-winter">
                                {winterLine}
                            </span>
                        </div>
                        {this.renderLabeledSelect({
                            id: 'snow-pass',
                            label: 'Mountain pass',
                            name: 'passNameSelect',
                            value: this.state.passName,
                            autoFocus: true,
                            children: passOptions,
                        })}
                        {this.renderLabeledSelect({
                            id: 'snow-season',
                            label: 'Season',
                            name: 'seasonSelect',
                            value: this.state.currentSeason,
                            children: seasonChoices,
                        })}
                    </MobileDrawer>
                )}
            </div>
        );
    }
}

/* The Average series is a neutral reference, not a season: #555555 on the
   light page, and the lighter --chart-reference grey in dark, where #555555
   was 2.6:1 against the chart background. Recharts and the legend swatch need
   a real colour, so read the token here. */
// Consecutive thin-sample days, as [first, last] calendar-day names.
function lowConfidenceSpans(rows) {
    const spans = [];
    let start = null;
    let end = null;
    for (const row of rows) {
        if (row.lowConfidence) {
            if (!start) start = row.name;
            end = row.name;
        } else if (start) {
            spans.push([start, end]);
            start = null;
        }
    }
    if (start) spans.push([start, end]);
    return spans;
}

function SnowWithChartTokens(props) {
    const { tokens } = useThemeTokens(['--chart-reference', '--color-primary-soft']);
    return (
        <Snow
            {...props}
            referenceColor={tokens['--chart-reference'] || '#555555'}
            bandColor={tokens['--color-primary-soft'] || 'rgba(22, 101, 52, 0.12)'}
        />
    );
}

export default withViewport(SnowWithChartTokens);
