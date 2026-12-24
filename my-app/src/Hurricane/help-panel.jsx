import * as React from 'react';
import HelpModal, { helpSectionTitle as sectionTitle, helpList as list, helpListItem as li } from '../components/HelpModal';
import { MISSING_WIND_COLOR, MISSING_WIND_LABEL, WIND_CATEGORIES } from './trackSemantics';

const scaleRow = { display: "flex", alignItems: "center", gap: 6 };

function swatch(color) {
    return {
        width: 14,
        height: 14,
        borderRadius: 3,
        backgroundColor: `rgb(${color[0]}, ${color[1]}, ${color[2]})`,
        border: "1px solid var(--color-border-strong)",
        display: "inline-block",
        boxSizing: "border-box",
    };
}

function HelpPanel({ isMobile, open, onOpen, onClose, fabPosition = { top: 20, left: 70 } }) {
    return (
        <HelpModal
            open={open}
            onOpen={onOpen}
            onClose={onClose}
            title="Hurricane Explorer — Guide"
            fabPosition={fabPosition}
            fabTitle="How to use this map"
        >
            {isMobile ? (
                <>
                    <p style={{ marginTop: 8, color: "var(--color-text-muted)" }}>
                        Every tropical cyclone on record since 1842. The map opens on the latest season.
                    </p>
                    <ul style={list}>
                        <li style={li}>Drag to move the map and pinch to zoom.</li>
                        <li style={li}><strong>Tap a point</strong> on a track to open that storm, then use the slider or <strong>Play</strong> to step through it with satellite images.</li>
                        <li style={li}><strong>Controls</strong> (bottom-right) finds a storm by name, changes the years, and switches to scatter, heatmap or grid views. Tap a search result to open that storm.</li>
                        <li style={li}>The address bar links to the open storm and point. Share it to show someone the same view.</li>
                        <li style={li}><strong>Map / Globe</strong> (top) shows the same storms on a globe you can turn. Heatmap and Grid views need the flat map.</li>
                    </ul>
                </>
            ) : (
                <>
            <p style={{ marginTop: 8, color: "var(--color-text-muted)" }}>
                Explore every tropical cyclone in the IBTrACS record with track data and
                infrared satellite imagery. Pan with W, A, S, and D. Scroll or pinch to zoom.
                Arrow keys step through a selected storm and do not move the map.
            </p>

            <p>
                <strong>Map / Globe</strong> (top-right) shows the same storms on a globe you can turn, keeping
                the open storm and filters. The globe has no place names, and Heatmap and both Grid views
                need the flat map.
            </p>

            <h3 style={sectionTitle}>Display modes</h3>
            <p style={{ margin: "0 0 6px" }}>
                Set with <em>Mode</em>. On a wide screen it is in the filter panel (top-right).
                On a phone it is in the Controls drawer (bottom-right).
            </p>
            <ul style={list}>
                <li style={li}><strong>Storm</strong> — draws each track as a line with a point at every fix. Click a point to open that storm. Click the line to open the storm at the source fix of that segment.</li>
                <li style={li}><strong>Scatter Plot</strong> — one dot per track point, including fixes between the 6-hour times. Hover a dot for its values. Scatter dots do not open the storm panel.</li>
                <li style={li}><strong>Heatmap</strong> — density of the 6-hour track points.</li>
                <li style={li}><strong>Grid</strong> — 3D bars counting 6-hour track points per cell. Hover a bar for the count.</li>
                <li style={li}><strong>Max Wind Grid</strong> — 3D bars of the strongest wind in each cell. Hover a bar for that wind, in kt.</li>
            </ul>

            <h3 style={sectionTitle}>Filters</h3>
            <ul style={list}>
                <li style={li}><strong>Basin</strong> — limit to one of the seven ocean basins, or All.</li>
                <li style={li}><strong>Name</strong> (Storm mode) — type to filter by storm name, e.g. <em>KATRINA</em>. A search looks through every season unless you have set the years. Up to 10 matching storms, newest first, are listed under the box with basin, dates and peak category; Tab to one and press Enter to open it. Setting Min and Max Year to one season lists that season's storms too.</li>
                <li style={li}><strong>Min / Max Year</strong> and <strong>Min / Max Month</strong> — restrict the time window. The map opens on the latest season; <strong>Show all years</strong> opens the whole record. Month bounds are an inclusive window (min ≤ max, no wrap); in Storm mode a storm is kept only when every fix's month is in range.</li>
                <li style={li}><strong>Min / Max Wind</strong> — knots. Storm mode keeps storms whose peak wind is in range. The other modes keep individual points in range. A point with no reported wind is left out.</li>
                <li style={li}><strong>Filter by Pressure</strong> — enable, then set a min / max central pressure (mb). Storm mode uses the storm minimum. In the other modes, points without pressure are dropped.</li>
                <li style={li}><strong>System Status</strong> — Storm mode keeps storms that reached that status. The other modes keep points with that status.</li>
                <li style={li}><strong>Show spur tracks</strong> (Storm mode, off by default) — spur tracks duplicate another track. Heatmap, Grid, Max Wind Grid, and Scatter leave them out.</li>
                <li style={li}><strong>Show Max Wind Radii</strong> / <strong>Show 34/50/64 Wind Radii</strong> (Storm mode) — overlay the open storm's wind-field polygons.</li>
                <li style={li}><strong>Only 6 Hour Points</strong> (Scatter mode) — drop fixes that are not at 00:00, 06:00, 12:00, or 18:00. Heatmap and Grid always use those 6-hour points.</li>
            </ul>

            <h3 style={sectionTitle}>Storm detail (click a point in Storm mode)</h3>
            <ul style={list}>
                <li style={li}>Opens the storm at the bottom-left on a wide screen, or in a sheet at the bottom on a phone. The phone sheet can collapse to one row.</li>
                <li style={li}>The panel shows the name, season, a wind (kt) and pressure (mb) chart, and an <strong>infrared satellite image</strong> for the selected point — HURSAT-B1 for 1978–2015, RAMMB/CIRA for 2016 and later. If an exact frame is missing, a nearby one is shown.</li>
                <li style={li}>Use the <strong>Select Point</strong> slider, the <strong>&lt;</strong> / <strong>&gt;</strong> buttons, or the arrow keys to step through the storm. W, A, S, and D pan the map. Neither does anything while a form field is focused. The image and the highlighted chart point update together.</li>
                <li style={li}><strong>Play</strong> steps through the storm on its own, waiting for each satellite image, and stops at the last point. Any manual step stops it. Play is hidden when your device asks for reduced motion.</li>
                <li style={li}>An open storm is drawn even when the filters would hide it, such as a spur track. The filters stay as they were and apply again when the storm closes.</li>
                <li style={li}>The address bar holds a link to the open storm and point (<code>?storm=…&amp;pt=…</code>). Copy it to share this view. Stepping through points does not add Back history.</li>
                <li style={li}>Close it with the <strong>×</strong> in its corner.</li>
            </ul>

            <h3 style={sectionTitle}>Other controls</h3>
            <ul style={list}>
                <li style={li}><strong>Hover</strong> a track point for a tooltip: name, date and time, position, wind in kt, pressure in mb, and the full status name. The track line does not show a tooltip.</li>
                <li style={li}><strong>Settings</strong> changes point size, line width, grid cell size, and heatmap radius for the current mode. On a wide screen it is the <em>Settings +</em> button at the bottom-right, beside Data &amp; imagery sources. On a phone it is the Rendering section of the Controls drawer.</li>
                <li style={li}><strong>Data &amp; imagery sources</strong> — attribution and links. It sits beside Settings on a wide screen, and in the Controls drawer on a phone.</li>
            </ul>
                </>
            )}

            <h3 style={sectionTitle}>Color scale (by wind speed)</h3>
            <p style={{ margin: "0 0 6px" }}>The same scale is drawn on the map. Lightness rises from tropical depression to Category 5.</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 14px" }}>
                {WIND_CATEGORIES.map((entry) => (
                    <div key={entry.label} style={scaleRow}>
                        <span style={swatch(entry.color)} />
                        <span>{entry.label}</span>
                    </div>
                ))}
                <div style={scaleRow}>
                    <span style={swatch(MISSING_WIND_COLOR)} />
                    <span>{MISSING_WIND_LABEL} — not on this scale</span>
                </div>
            </div>
        </HelpModal>
    );
}

export default React.memo(HelpPanel);
