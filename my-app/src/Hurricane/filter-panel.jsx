import * as React from 'react';

function FilterPanel(props) {
    const {filterPanelOpen, plotType, plotTypeOptions, basin, basinOptions, name, systemStatus, systemStatusOptions,
        minYear, maxYear, seasonMin, seasonMax, minMonth, maxMonth, minWind, maxWind,
        filterByPressure, minPressure, maxPressure, landfall, showSpurs, showMaxWindPoly, showWindPoly,
        only6Hour, onChange, toggleFilterPanel, embedded} = props;

    const PLOT_TYPE_DESCRIPTIONS = {
        STORM: "Showing the entire tracks of storm systems.",
        SCATTER_PLOT: "Showing individual track points.",
        HEATMAP: "Showing heatmap from individual track points.",
        GRID: "Showing bar graph from sum of individual points in the column area.",
        MAX_WIND_GRID: "Showing bar graph from the max wind of all individual points in the column area."
    }

    const controlPanelStyles = {
        position: 'absolute',
        top: 0,
        right: 0,
        maxWidth: '320px',
        maxHeight: 'calc(100vh - 40px)',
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
                            <label>Mode: </label>
                            <select name="plotType" value={plotType} onChange={evt => onChange(evt)}>
                                {Object.values(plotTypeOptions).map(option =>
                                    <option key={option} value={option}>{option}</option>)}
                            </select>
                        </div>

                        <div key={'basin'} className="select" style={{marginTop: 10}}>
                            <label>Basin: </label>
                            <select name="basin" value={basin} onChange={evt => onChange(evt)}>
                                {Object.keys(basinOptions).map(key=>
                                    <option key={key} value={key}>{basinOptions[key]}</option>)}
                            </select>
                        </div>

                        {plotType === "Storm" &&
                            <div key={'name'} className="input">
                                <label>Name: </label>
                                <input
                                    name="name"
                                    type="text"
                                    value={name}
                                    onChange={evt => onChange(evt)}
                                />
                            </div>
                        }

                        <div key={'minYear'} className="input">
                            <label>Min Year: </label>
                            <input
                                name="minYear"
                                type="number"
                                value={minYear}
                                min={seasonMin}
                                max={seasonMax}
                                onChange={evt => onChange(evt)}
                            />
                        </div>

                        <div key={'maxYear'} className="input">
                            <label>Max Year: </label>
                            <input
                                name="maxYear"
                                type="number"
                                value={maxYear}
                                min={seasonMin}
                                max={seasonMax}
                                onChange={evt => onChange(evt)}
                            />
                        </div>

                        <div key={'minMonth'} className="input">
                            <label>Min Month: {minMonth}</label>
                            <input
                                name="minMonth"
                                type="range"
                                value={minMonth}
                                min={1}
                                max={12}
                                onChange={evt => onChange(evt)}
                            />
                        </div>

                        <div key={'maxMonth'} className="input">
                            <label>Max Month: {maxMonth}</label>
                            <input
                                name="maxMonth"
                                type="range"
                                value={maxMonth}
                                min={1}
                                max={12}
                                onChange={evt => onChange(evt)}
                            />
                        </div>

                        <div key={'filterByPressure'} className="input">
                            <label>Filter by Pressure:</label>
                            <input
                                type="checkbox"
                                name="filterByPressure"
                                value={filterByPressure}
                                onChange={evt => onChange(evt)}
                            />
                        </div>

                        {filterByPressure &&
                            (<div>
                                <div key={'minPressure'} className="input">
                                    <label>Min Pressure: {minPressure} mb</label>
                                    <input
                                        name="minPressure"
                                        type="range"
                                        value={minPressure}
                                        min={870}
                                        max={1024}
                                        step={1}
                                        onChange={evt => onChange(evt)}
                                    />
                                </div>

                                <div key={'maxPressure'} className="input">
                                    <label>Max Pressure: {maxPressure} mb</label>
                                    <input
                                        name="maxPressure"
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
                            <label>Min Wind: {minWind} kt</label>
                            <input
                                name="minWind"
                                type="range"
                                value={minWind}
                                min={0}
                                max={190}
                                step={5}
                                onChange={evt => onChange(evt)}
                            />
                        </div>

                        <div key={'maxWind'} className="input">
                            <label>Max Wind: {maxWind} kt</label>
                            <input
                                name="maxWind"
                                type="range"
                                value={maxWind}
                                min={0}
                                max={190}
                                step={5}
                                onChange={evt => onChange(evt)}
                            />
                        </div>

                        <div key={'systemStatus'} className="select">
                            <label>System Status: </label>
                            <select name="systemStatus" value={systemStatus} onChange={evt => onChange(evt)}>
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
                                <label>Show spur tracks:</label>
                                <input
                                    type="checkbox"
                                    name="showSpurs"
                                    checked={!!showSpurs}
                                    onChange={evt => onChange(evt)}
                                />
                            </div>

                            <div key={'showMaxWindPoly'} className="input">
                                <label>Show Max Wind Radii:</label>
                                <input
                                    type="checkbox"
                                    name="showMaxWindPoly"
                                    checked={!!showMaxWindPoly}
                                    onChange={evt => onChange(evt)}
                                />
                            </div>

                            <div key={'showWindPoly'} className="input">
                                <label>Show 34/50/64 Wind Radii:</label>
                                <input
                                    type="checkbox"
                                    name="showWindPoly"
                                    checked={!!showWindPoly}
                                    onChange={evt => onChange(evt)}
                                />
                            </div>
                        </div>
                        }

                        {plotType === "Scatter Plot" && <div key={'only6Hour'} className="input">
                            <label>Only 6 Hour Points:</label>
                            <input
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
                        top: 20,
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