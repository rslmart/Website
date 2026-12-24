import * as React from 'react';
import { MISSING_WIND_LABEL, WIND_CATEGORIES } from "./trackSemantics";

// Results shown at once. The status line above them gives the full count.
export const RESULT_LIMIT = 10;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (dateTime) => `${MONTHS[Number(dateTime.slice(5, 7)) - 1]} ${Number(dateTime.slice(8, 10))}`;

// "TS" or "Cat 3" from the storm's peak wind, as in the legend.
function category(wind) {
    if (wind == null) return MISSING_WIND_LABEL;
    const entry = WIND_CATEGORIES.filter(c => wind >= c.min).pop();
    return entry.label.match(/\((.+)\)/)[1];
}

// Same-name and same-season storms differ by basin, dates and peak category.
// Unnamed ones can match on all of those, so they also show their ID.
function resultDetail(storm, basinOptions) {
    const points = storm.track_points;
    const dates = `${day(points[0].date_time)} – ${day(points[points.length - 1].date_time)}`;
    const id = storm.name === "UNNAMED" ? ` · ${storm.id}` : "";
    return `${basinOptions[storm.basin] || storm.basin} · ${dates} · ${category(storm.max_wind)}${id}`;
}

function FilterPanel(props) {
    const {filterPanelOpen, plotType, plotTypeOptions, basin, basinOptions, name, matchCount, olderSeasons, latestFrom, systemStatus, systemStatusOptions,
        minYear, maxYear, seasonMin, seasonMax, minMonth, maxMonth, minWind, maxWind,
        filterByPressure, minPressure, maxPressure, landfall, showSpurs, showMaxWindPoly, showWindPoly,
        stormOpen, only6Hour, onChange, toggleFilterPanel, embedded, results, onSelectStorm, flatOnlyPlotTypes} = props;

    const PLOT_TYPE_DESCRIPTIONS = {
        STORM: "Showing the entire tracks of storm systems.",
        SCATTER_PLOT: "Showing individual track points.",
        HEATMAP: "Showing heatmap from individual track points.",
        GRID: "Showing bar graph from sum of individual points in the column area.",
        MAX_WIND_GRID: "Showing bar graph from the max wind of all individual points in the column area."
    }

    const controlPanelStyles = {
        position: 'absolute',
        // Below the Map / Globe switch.
        top: 48,
        right: 0,
        maxWidth: '320px',
        // Stops above the Settings and sources buttons.
        maxHeight: 'calc(100vh - 146px)',
        overflowY: 'auto',
        backgroundColor: 'var(--color-surface)',
        boxShadow: 'var(--shadow-panel)',
        borderRadius: 'var(--radius)',
        padding: '10px 14px',
        margin: '20px',
        fontSize: '13px',
        lineHeight: 2,
        color: 'var(--color-text-muted)',
        outline: 'none',
        zIndex: 9999,
    };

    const fields = (
                    <div>
                        <div key={'plotType'} className="select" style={{marginTop: 10}}>
                            <label htmlFor="plotType">Mode: </label>
                            <select id="plotType" name="plotType" value={plotType} onChange={evt => onChange(evt)}
                                aria-describedby={flatOnlyPlotTypes ? "plotTypeNote" : undefined}>
                                {Object.values(plotTypeOptions).map(option =>
                                    <option key={option} value={option}
                                        disabled={!!flatOnlyPlotTypes && flatOnlyPlotTypes.includes(option)}>{option}</option>)}
                            </select>
                            {flatOnlyPlotTypes && <div id="plotTypeNote">Heatmap and Grid views need the flat map.</div>}
                        </div>

                        <div key={'basin'} className="select" style={{marginTop: 10}}>
                            <label htmlFor="basin">Basin: </label>
                            <select id="basin" name="basin" value={basin} onChange={evt => onChange(evt)}>
                                {Object.keys(basinOptions).map(key=>
                                    <option key={key} value={key}>{basinOptions[key]}</option>)}
                            </select>
                        </div>

                        {plotType === "Storm" &&
                            <div key={'name'} className="input">
                                <label htmlFor="name">Name: </label>
                                <input
                                    id="name" name="name"
                                    type="text"
                                    value={name}
                                    onChange={evt => onChange(evt)}
                                />
                                <div role="status">
                                    {olderSeasons === "loading" && name ? "Searching older seasons…" : matchCount == null ? "" : matchCount === 0 ? "No storms match"
                                        : `${matchCount.toLocaleString("en-US")} ${matchCount === 1 ? "storm" : "storms"}`}
                                </div>
                                {results && results.length > 0 && (
                                    <ul aria-label="Matching storms" style={{listStyle: "none", margin: 0, padding: 0, lineHeight: 1.3}}>
                                        {results.slice(0, RESULT_LIMIT).map(storm => (
                                            <li key={storm.id}>
                                                <button
                                                    type="button"
                                                    onClick={() => onSelectStorm(storm)}
                                                    style={{
                                                        display: "block", width: "100%", textAlign: "left", margin: "4px 0", padding: "4px 8px",
                                                        font: "inherit", lineHeight: 1.3, cursor: "pointer", color: "var(--color-text)", background: "var(--color-surface)",
                                                        border: "1px solid var(--color-border)", borderRadius: "var(--radius-sm)",
                                                    }}
                                                >
                                                    <strong>{storm.name} {storm.season}</strong>
                                                    <br />
                                                    <small>{resultDetail(storm, basinOptions)}</small>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                                {results && results.length > RESULT_LIMIT && (
                                    <div>{`Newest ${RESULT_LIMIT} of ${results.length.toLocaleString("en-US")} shown. Type more of the name or set one season.`}</div>
                                )}
                            </div>
                        }

                        <div key={'minYear'} className="input">
                            <label htmlFor="minYear">Min Year: </label>
                            <input
                                id="minYear" name="minYear"
                                type="number"
                                value={minYear}
                                min={seasonMin}
                                max={seasonMax}
                                onChange={evt => onChange(evt)}
                            />
                        </div>

                        <div key={'maxYear'} className="input">
                            <label htmlFor="maxYear">Max Year: </label>
                            <input
                                id="maxYear" name="maxYear"
                                type="number"
                                value={maxYear}
                                min={seasonMin}
                                max={seasonMax}
                                onChange={evt => onChange(evt)}
                            />
                        </div>

                        {olderSeasons && (
                            <div role="status">
                                {`Seasons before ${latestFrom} ${olderSeasons === "loading" ? "are still loading…" : "could not load."}`}
                            </div>
                        )}

                        {(Number(minYear) !== Number(seasonMin) || Number(maxYear) !== Number(seasonMax)) && (
                            <button type="button" name="allYears" onClick={evt => onChange(evt)}>
                                Show all years
                            </button>
                        )}

                        <div key={'minMonth'} className="input">
                            <label htmlFor="minMonth">Min Month: {minMonth}</label>
                            <input
                                id="minMonth" name="minMonth"
                                type="range"
                                value={minMonth}
                                min={1}
                                max={12}
                                onChange={evt => onChange(evt)}
                            />
                        </div>

                        <div key={'maxMonth'} className="input">
                            <label htmlFor="maxMonth">Max Month: {maxMonth}</label>
                            <input
                                id="maxMonth" name="maxMonth"
                                type="range"
                                value={maxMonth}
                                min={1}
                                max={12}
                                onChange={evt => onChange(evt)}
                            />
                        </div>

                        <div key={'filterByPressure'} className="input">
                            <label htmlFor="filterByPressure">Filter by Pressure:</label>
                            <input
                                id="filterByPressure"
                                type="checkbox"
                                name="filterByPressure"
                                value={filterByPressure}
                                onChange={evt => onChange(evt)}
                            />
                        </div>

                        {filterByPressure &&
                            (<div>
                                <div key={'minPressure'} className="input">
                                    <label htmlFor="minPressure">Min Pressure: {minPressure} mb</label>
                                    <input
                                        id="minPressure" name="minPressure"
                                        type="range"
                                        value={minPressure}
                                        min={870}
                                        max={1024}
                                        step={1}
                                        onChange={evt => onChange(evt)}
                                    />
                                </div>

                                <div key={'maxPressure'} className="input">
                                    <label htmlFor="maxPressure">Max Pressure: {maxPressure} mb</label>
                                    <input
                                        id="maxPressure" name="maxPressure"
                                        type="range"
                                        value={maxPressure}
                                        min={870}
                                        max={1024}
                                        step={1}
                                        onChange={evt => onChange(evt)}
                                    />
                                </div>
                            </div>)
                        }

                        <div key={'minWind'} className="input">
                            <label htmlFor="minWind">Min Wind: {minWind} kt</label>
                            <input
                                id="minWind" name="minWind"
                                type="range"
                                value={minWind}
                                min={0}
                                max={190}
                                step={5}
                                onChange={evt => onChange(evt)}
                            />
                        </div>

                        <div key={'maxWind'} className="input">
                            <label htmlFor="maxWind">Max Wind: {maxWind} kt</label>
                            <input
                                id="maxWind" name="maxWind"
                                type="range"
                                value={maxWind}
                                min={0}
                                max={190}
                                step={5}
                                onChange={evt => onChange(evt)}
                            />
                        </div>

                        <div key={'systemStatus'} className="select">
                            <label htmlFor="systemStatus">System Status: </label>
                            <select id="systemStatus" name="systemStatus" value={systemStatus} onChange={evt => onChange(evt)}>
                                {Object.keys(systemStatusOptions).map(option =>
                                    <option key={option} value={option}>{option}</option>)}
                            </select>
                        </div>

                        {/*<div key={'landfall'} className="input">*/}
                        {/*    <label>Landfall:</label>*/}
                        {/*    <input*/}
                        {/*        type="checkbox"*/}
                        {/*        name="landfall"*/}
                        {/*        value={landfall}*/}
                        {/*        onChange={evt => onChange(evt)}*/}
                        {/*    />*/}
                        {/*</div>*/}

                        {plotType === "Storm" && <div>
                            <div key={'showSpurs'} className="input">
                                <label htmlFor="showSpurs">Show spur tracks:</label>
                                <input
                                    id="showSpurs"
                                    type="checkbox"
                                    name="showSpurs"
                                    checked={!!showSpurs}
                                    onChange={evt => onChange(evt)}
                                />
                            </div>

                            <div key={'showMaxWindPoly'} className="input">
                                <label htmlFor="showMaxWindPoly">Show Max Wind Radii:</label>
                                <input
                                    id="showMaxWindPoly"
                                    type="checkbox"
                                    name="showMaxWindPoly"
                                    checked={!!showMaxWindPoly}
                                    onChange={evt => onChange(evt)}
                                />
                            </div>

                            <div key={'showWindPoly'} className="input">
                                <label htmlFor="showWindPoly">Show 34/50/64 Wind Radii:</label>
                                <input
                                    id="showWindPoly"
                                    type="checkbox"
                                    name="showWindPoly"
                                    checked={!!showWindPoly}
                                    onChange={evt => onChange(evt)}
                                />
                            </div>
                            {(showMaxWindPoly || showWindPoly) && !stormOpen && (
                                <div role="status">Open a storm to see its wind radii.</div>
                            )}
                        </div>
                        }

                        {plotType === "Scatter Plot" && <div key={'only6Hour'} className="input">
                            <label htmlFor="only6Hour">Only 6 Hour Points:</label>
                            <input
                                id="only6Hour"
                                type="checkbox"
                                name="only6Hour"
                                checked={!!only6Hour}
                                onChange={evt => onChange(evt)}
                            />
                        </div>
                        }
                    </div>
    );

    if (embedded) {
        return fields;
    }

    return (filterPanelOpen ?
                <div style={controlPanelStyles}>
                    <div style={{display: "flex", justifyContent: "space-between", alignItems: "center"}}>
                        <h3 style={{margin: 0, fontSize: 16, color: "var(--color-text)"}}>Hurricane Data</h3>
                        <button
                            onClick={evt => toggleFilterPanel(evt)}
                            aria-label="Collapse panel"
                            style={{border: "none", background: "none", fontSize: 20, lineHeight: 1, cursor: "pointer", color: "var(--color-text-muted)"}}
                        >
                            −
                        </button>
                    </div>
                    {fields}
                </div> :
                <button
                    onClick={evt => toggleFilterPanel(evt)}
                    style={{
                        position: "absolute",
                        top: 68,
                        right: 20,
                        border: "none",
                        backgroundColor: "var(--color-surface)",
                        boxShadow: "var(--shadow-panel)",
                        borderRadius: "var(--radius-sm)",
                        padding: "8px 12px",
                        fontSize: "13px",
                        fontWeight: 600,
                        color: "var(--color-text)",
                        cursor: "pointer",
                        zIndex: 9999,
                    }}
                >
                    Filters +
                </button>
    );
}

export default React.memo(FilterPanel);