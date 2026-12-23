import { PLOT_TYPES } from "./Hurricane";
import { hasWindInRange, isSpurTrack } from "./trackSemantics";

// Keys are the filter-menu labels. An empty code means "no status filter".
export const SYSTEM_STATUSES = {
    "None": "",
    "Tropical Depression": "TD",
    "Tropical Storm": "TS",
    "Hurricane": "HU",
    "Extra-Tropical": "EX",
    "Sub-Tropical Depression": "SD",
    "Sub-Tropical Storm": "SS",
    "Low": "LO",
    "Disturbance": "DB",
};

// One control change, as the next state patch. `frameStorm` frames the map
// when a storm is opened; every other control is data only.
export function patchFilterState(state, evt, frameStorm) {
    const name = evt.target.name;
    // A name searches every season unless the user chose the years, and closes
    // an open storm, which would otherwise be the only one searched.
    if (name === "name") {
        return {
            name: evt.target.value,
            stormInfo: null,
            selectedPoint: 0,
            ...(state.yearsChosen ? {} : { minYear: evt.target.value ? state.seasonMin : state.openingSeason }),
        };
    }
    if (name === "minYear") return { minYear: evt.target.value, yearsChosen: true };
    if (name === "maxYear") return { maxYear: evt.target.value, yearsChosen: true };
    if (name === "allYears") return { minYear: state.seasonMin, maxYear: state.seasonMax, yearsChosen: true };
    if (name === "minMonth") return { minMonth: evt.target.value };
    if (name === "maxMonth") return { maxMonth: evt.target.value };
    if (name === "minWind") return { minWind: evt.target.value };
    if (name === "maxWind") return { maxWind: evt.target.value };
    if (name === "filterByPressure") return { filterByPressure: evt.target.checked };
    if (name === "minPressure") return { minPressure: evt.target.value };
    if (name === "maxPressure") return { maxPressure: evt.target.value };
    if (name === "systemStatus") return { systemStatus: evt.target.value };
    if (name === "landfall") return { landfall: evt.target.checked };
    if (name === "showSpurs") return { showSpurs: evt.target.checked };
    if (name === "showMaxWindPoly") return { showMaxWindPoly: evt.target.checked };
    if (name === "showWindPoly") return { showWindPoly: evt.target.checked };
    if (name === "only6Hour") return { only6Hour: evt.target.checked };
    if (name === "plotType") return { plotType: evt.target.value };
    if (name === "basin") return { basin: evt.target.value };
    if (name === "selectStorm") {
        const selectedStorm = state.storms[evt.target.value.id];
        return {
            stormInfo: selectedStorm,
            viewState: frameStorm(selectedStorm, false),
            stormSheetCollapsed: false,
        };
    }
    if (name === "selectedPoint") return { selectedPoint: parseInt(evt.target.value, 10) };
    if (name === "backwardSelectedPoint" && state.selectedPoint > 0) {
        return { selectedPoint: state.selectedPoint - 1 };
    }
    if (name === "forwardSelectedPoint" && state.stormInfo && state.selectedPoint < state.stormInfo.track_points.length - 1) {
        return { selectedPoint: state.selectedPoint + 1 };
    }
    if (name === "exitStorm") {
        return { stormInfo: null, selectedPoint: 0, stormSheetCollapsed: false };
    }
    return {};
}

function pointPassesFilters(point, view) {
    return (view.basin === "ALL" ? true : view.storms[point.id].basin === view.basin)
        && point.year >= view.minYear
        && point.year <= view.maxYear
        && point.month >= view.minMonth
        && point.month <= view.maxMonth
        && hasWindInRange(point.wind, view.minWind, view.maxWind)
        && (view.filterByPressure ? point.pressure && point.pressure >= view.minPressure : true)
        && (view.filterByPressure ? point.pressure && point.pressure <= view.maxPressure : true)
        && (SYSTEM_STATUSES[view.systemStatus] ? point.status === SYSTEM_STATUSES[view.systemStatus] : true)
        && (view.landfall ? point.record_type === "L" : true)
        && (view.only6Hour ? point.minutes === 0 && point.hours % 6 === 0 : true);
}

// An open storm draws alone even when the filters would hide it. The filters
// are untouched, so closing it brings the filtered set back.
function stormPassesFilters(storm, view) {
    if (view.stormInfo) return view.stormInfo.id === storm.id;
    return (view.basin === "ALL" ? true : storm.basin === view.basin)
        && (view.name ? storm.name.startsWith(view.name.toUpperCase()) : true)
        && storm.season >= view.minYear
        && storm.season <= view.maxYear
        && storm.track_points.every(point => point.month >= view.minMonth && point.month <= view.maxMonth)
        && (view.showSpurs || !isSpurTrack(storm))
        && hasWindInRange(storm.max_wind, view.minWind, view.maxWind)
        && (view.filterByPressure ? storm.min_pressure && storm.min_pressure >= view.minPressure : true)
        && (view.filterByPressure ? storm.min_pressure && storm.min_pressure <= view.maxPressure : true)
        && (SYSTEM_STATUSES[view.systemStatus] ? storm.status_list.includes(SYSTEM_STATUSES[view.systemStatus]) : true)
        && (view.landfall ? storm.record_type_list.includes("L") : true);
}

// Storms or track points that the current controls keep. Heatmap and Grid
// count synoptic hours only; a landfall filter turns that back off. Spur
// tracks are omitted from every view except the storm list with the toggle on.
export function filteredStormData(state) {
    let only6Hour = state.only6Hour;
    let dataSource;
    if (state.plotType === PLOT_TYPES.STORM) {
        dataSource = state.storms;
    } else {
        dataSource = Object.values(state.storms)
            .filter(storm => !isSpurTrack(storm))
            .flatMap(storm => storm.track_points);
        if (state.plotType === PLOT_TYPES.HEATMAP || state.plotType === PLOT_TYPES.GRID) {
            only6Hour = true;
        }
        if (state.landfall) {
            only6Hour = false;
        }
    }
    const view = only6Hour === state.only6Hour ? state : { ...state, only6Hour };
    const data = Array.isArray(dataSource)
        ? dataSource.filter(point => pointPassesFilters(point, view))
        : Object.fromEntries(Object.entries(dataSource).filter(([, storm]) => stormPassesFilters(storm, view)));
    return { only6Hour, dataSource, data, view };
}
