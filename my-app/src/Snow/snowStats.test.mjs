// @vitest-environment node
// Run with: npm test   (from my-app/). Migrated from node --test to Vitest.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    AVERAGE_SEASON,
    EL_NINO_AVG,
    LA_NINA_AVG,
    MAX_LOW_SAMPLE_STEP_INCHES,
    MIN_SEASONS_PER_AVERAGE_DAY,
    buildChartRows,
    convertData,
    isSeasonComplete,
    months,
    passSnapshot,
    pickExtremeSeasons,
    latestOniSeason,
    previousSeasonWithData,
    resolveSeason,
} from './snowStats.js';

const AFTER_ALL_SEASONS = new Date(2030, 0, 1);

// One month of daily readings; accumulated grows by `perDay` each day.
const month = (name, days, perDay = 1, start = 0) => ({
    month: name,
    dailySnowFall: Array.from({ length: days }, (_, i) => ({
        day: i + 1,
        newDailySnowFall: perDay,
        totalSnowFall: start + perDay * (i + 1),
        accumulatedSnowFall: start + perDay * (i + 1),
    })),
});
const fullSeason = (perDay, febDays = 28) => [
    month('Nov', 30, perDay),
    month('Dec', 31, perDay, perDay * 30),
    month('Jan', 31, perDay, perDay * 61),
    month('Feb', febDays, perDay, perDay * 92),
    month('Mar', 31, perDay, perDay * (92 + febDays)),
];

test('previousSeasonWithData is the prior year only when it has readings', () => {
    const pass = { '2024': fullSeason(1), '2025': [], '2026': fullSeason(2) };
    assert.equal(previousSeasonWithData(pass, '2026'), null);
    assert.equal(previousSeasonWithData(pass, '2025'), '2024');
    assert.equal(previousSeasonWithData(pass, 'nope'), null);
});

test('latestOniSeason skips a snowfall year that has no anomaly yet', () => {
    const oni = { '2024': -0.46, '2025': -0.39 };
    assert.equal(latestOniSeason(oni, ['2024', '2025', '2026']), '2025');
    assert.equal(latestOniSeason(oni, ['2026']), null);
});

test('resolveSeason falls back to the newest season with data', () => {
    const stevens = { 2004: fullSeason(1), 2025: fullSeason(1), 2026: [] };
    assert.equal(resolveSeason(stevens, '2000'), '2025'); // Snoqualmie-only season
    assert.equal(resolveSeason(stevens, '2004'), '2004');
    assert.equal(resolveSeason(stevens, '2026'), '2025'); // empty [] season
    assert.equal(resolveSeason(stevens, null), '2025');
    assert.equal(resolveSeason({}, '2000'), null);
});

test('switching to a pass without the chosen season does not throw', () => {
    const data = {
        Snoqualmie: { 2000: fullSeason(2), 2005: fullSeason(1) },
        Stevens: { 2004: fullSeason(1), 2005: fullSeason(3) },
    };
    const passData = data.Stevens;
    const [chartData, peaks] = convertData('Stevens', data);
    const season = resolveSeason(passData, '2000');
    const { highestSeason, lowestSeason } = pickExtremeSeasons(passData, peaks, AFTER_ALL_SEASONS);
    const rows = buildChartRows(chartData, [season, highestSeason, lowestSeason, AVERAGE_SEASON].filter(Boolean));
    assert.equal(season, '2005');
    assert.ok(rows.some(row => row['2005accumulatedSnowFall'] !== undefined));
});

test('lowest season skips empty, gappy and in-progress seasons', () => {
    const passData = {
        2019: fullSeason(2),
        2020: fullSeason(1),                       // genuine lowest
        2021: [month('Nov', 30, 0.5)],             // no Dec-Mar data
        2022: [],                                  // empty
        2023: fullSeason(0.25),                    // still in progress below
    };
    const [, peaks] = convertData('P', { P: passData });
    const midWinter2023 = new Date(2024, 1, 15);
    const { highestSeason, lowestSeason } = pickExtremeSeasons(passData, peaks, midWinter2023);
    assert.equal(lowestSeason, '2020');
    assert.equal(highestSeason, '2019');
    assert.equal(isSeasonComplete('2023', passData[2023], midWinter2023), false);
    assert.equal(isSeasonComplete('2023', passData[2023], new Date(2024, 6, 1)), true);
});

test('averages omit Feb 29 and days with fewer than 3 seasons', () => {
    const passData = {
        2018: fullSeason(1),
        2019: fullSeason(1, 29),   // leap winter (Feb 2020)
        2020: fullSeason(1),
        2021: [...fullSeason(1), month('Apr', 5, 1, 200)], // only season with April
    };
    const [chartData] = convertData('P', { P: passData });
    const average = chartData[AVERAGE_SEASON].map(d => d.name);
    assert.ok(!average.includes('29-Feb'));
    assert.ok(!average.includes('1-Apr'));      // 1 season < MIN_SEASONS_PER_AVERAGE_DAY
    assert.ok(average.includes('28-Feb'));
    assert.ok(chartData['2019'].some(d => d.name === '29-Feb')); // season line keeps it
    assert.equal(MIN_SEASONS_PER_AVERAGE_DAY, 3);
});

test('real data: every pass/season switch works and averages have no spikes', () => {
    const data = JSON.parse(readFileSync(new URL('../../public/snow/pass_snowfall_data.json', import.meta.url)));
    const passes = Object.fromEntries(Object.entries(data).filter(([, value]) => (
        value && typeof value === 'object' && !Array.isArray(value)
        && Object.values(value).every(season => Array.isArray(season))
    )));
    const allSeasons = new Set(Object.values(passes).flatMap(Object.keys));
    for (const pass of Object.keys(passes)) {
        const [chartData, peaks] = convertData(pass, passes);
        const { highestSeason, lowestSeason } = pickExtremeSeasons(passes[pass], peaks);
        assert.ok(highestSeason && lowestSeason, pass);
        for (const requested of allSeasons) {
            const season = resolveSeason(passes[pass], requested);
            assert.ok(season in passes[pass], `${pass} ${requested}`);
            buildChartRows(chartData, [season, highestSeason, lowestSeason, AVERAGE_SEASON]);
        }
        const avg = chartData[AVERAGE_SEASON];
        assert.ok(!avg.some(d => d.name === '29-Feb'), pass);
        const rows = buildChartRows(chartData, [AVERAGE_SEASON]);
        const at = name => rows.find(r => r.name === name)[`${AVERAGE_SEASON}accumulatedSnowFall`];
        // Before the fix Stevens jumped +68.8in into 29-Feb and back.
        assert.ok(Math.abs(at('1-Mar') - at('28-Feb')) < 10, `${pass} 28-Feb -> 1-Mar`);
        for (const key of [AVERAGE_SEASON, LA_NINA_AVG, EL_NINO_AVG]) {
            for (const field of ['accumulatedSnowFall', 'totalSnowFall']) {
                const step = maxThinSampleStep(chartData[key], field);
                assert.ok(
                    step <= MAX_LOW_SAMPLE_STEP_INCHES,
                    `${pass} ${key} ${field} moves ${step.toFixed(1)}in where n is 3–6`,
                );
            }
        }
        assert.ok(avg.some(d => d.lowConfidence), `${pass} has a thin-sample day`);
        assert.ok(avg.some(d => !d.lowConfidence), `${pass} has a well-sampled day`);
        assert.equal(MAX_LOW_SAMPLE_STEP_INCHES, 12);
    }
});

// Largest step between consecutive baseline points where either day has
// only 3–6 seasons. That is the step the dashed line actually draws.
const maxThinSampleStep = (series, field) => {
    let max = 0;
    for (let i = 1; i < series.length; i++) {
        const prev = series[i - 1];
        const cur = series[i];
        if (prev.seasonsUsed > 6 && cur.seasonsUsed > 6) continue;
        max = Math.max(max, Math.abs(cur[field] - prev[field]));
    }
    return max;
};

test('a thin late-season sample cannot cliff the accumulated average', () => {
    const light = [...fullSeason(1), month('Apr', 30, 1, 200)];
    const heavy = [...fullSeason(10), month('Apr', 30, 1, 2000), month('May', 10, 1, 2030)];
    const passData = {
        2010: light, 2011: light, 2012: light,
        2013: heavy, 2014: heavy, 2015: heavy,
    };
    const [chartData] = convertData('P', { P: passData });
    const avg = chartData[AVERAGE_SEASON];
    const apr30 = avg.find(d => d.name === '30-Apr');
    const may1 = avg.find(d => d.name === '1-May');
    assert.equal(apr30.seasonsUsed, 6);
    assert.equal(may1.seasonsUsed, 3);
    assert.ok(may1.lowConfidence);
    // The three heavy seasons are still near 2030in; the old mean of
    // season-to-date totals jumped by hundreds of inches on 1 May.
    assert.ok(Math.abs(may1.accumulatedSnowFall - apr30.accumulatedSnowFall) <= MAX_LOW_SAMPLE_STEP_INCHES);
    assert.ok(Math.abs(may1.totalSnowFall - apr30.totalSnowFall) <= MAX_LOW_SAMPLE_STEP_INCHES);
});

test('September and June readings are charted', () => {
    assert.equal(months[0], 'Sep');
    assert.equal(months.at(-1), 'Jun');
    const data = JSON.parse(readFileSync(new URL('../../public/snow/pass_snowfall_data.json', import.meta.url)));
    const [stevens] = convertData('Stevens_Pass_US-2', data);
    const [snoqualmie] = convertData('Snoqualmie_Pass_I-90', data);
    const hasMonth = (chartData, month) => Object.entries(chartData)
        .filter(([season]) => season !== AVERAGE_SEASON && season !== LA_NINA_AVG && season !== EL_NINO_AVG)
        .some(([, rows]) => rows.some(d => d.name.endsWith(`-${month}`)));
    assert.ok(hasMonth(stevens, 'Sep'), 'Stevens September readings');
    assert.ok(hasMonth(snoqualmie, 'Jun'), 'Snoqualmie June readings');
    const rows = buildChartRows(snoqualmie, ['2011', AVERAGE_SEASON]);
    assert.ok(rows.some(r => r.name === '1-Jun' && r['2011accumulatedSnowFall'] !== undefined));
    assert.ok(rows.some(r => r.lowConfidence), 'thin June days are flagged for the shade');
});

// ---- passSnapshot ----

// One season holding single readings: [month, day, accumulated, depth].
const readings = (...rows) => {
    const byMonth = {};
    rows.forEach(([name, day, accumulated, depth = accumulated]) => {
        (byMonth[name] ||= []).push({ day, newDailySnowFall: 0, totalSnowFall: depth, accumulatedSnowFall: accumulated });
    });
    return Object.entries(byMonth).map(([name, dailySnowFall]) => ({ month: name, dailySnowFall }));
};
const DEC_2026 = new Date(2026, 11, 23);

test('passSnapshot reads the lastDate observation and its winter, October and January alike', () => {
    const pass = { 2026: readings(['Oct', 28, 5, 4], ['Jan', 10, 40, 30]) };
    const oct = passSnapshot(pass, '2026-10-28', DEC_2026);
    assert.deepEqual([oct.status, oct.season, oct.total, oct.depth], ['current', '2026', 5, 4]);
    const jan = passSnapshot(pass, '2027-01-10', new Date(2027, 0, 15));
    assert.deepEqual([jan.status, jan.season, jan.total, jan.depth], ['current', '2026', 40, 30]);
});

test('passSnapshot marks a report from an earlier winter and a pass that never reported', () => {
    const pass = { 2025: readings(['Mar', 25, 90]), 2026: [] };
    const prior = passSnapshot(pass, '2026-03-25', DEC_2026);
    assert.deepEqual([prior.status, prior.season, prior.currentSeason, prior.total], ['previous', '2025', '2026', 90]);
    assert.equal(passSnapshot({ 2026: [] }, undefined, DEC_2026).status, 'none');
});

test('passSnapshot keeps zeros and reports a missing measurement as null', () => {
    const zero = passSnapshot({ 2026: readings(['Dec', 1, 0, 0]) }, '2026-12-01', DEC_2026);
    assert.deepEqual([zero.depth, zero.total], [0, 0]);
    const noDepth = passSnapshot({ 2026: readings(['Dec', 1, 7, null]) }, '2026-12-01', DEC_2026);
    assert.deepEqual([noDepth.depth, noDepth.total], [null, 7]);
    const noTotal = passSnapshot({ 2026: readings(['Dec', 1, undefined, 9]) }, '2026-12-01', DEC_2026);
    assert.deepEqual([noTotal.depth, noTotal.total, noTotal.comparison.reason], [9, null, 'no-total']);
});

test('passSnapshot compares only prior winters with a reading on the exact date', () => {
    const pass = {
        2020: readings(['Dec', 21, 100]),
        2021: readings(['Dec', 20, 999]), // no 21 Dec reading
        2022: readings(['Dec', 21, 60]),
        2023: readings(['Dec', 21, 50]),
        2026: readings(['Dec', 21, 70]),
        2027: readings(['Dec', 21, 999]), // later winters never count
    };
    const { comparison } = passSnapshot(pass, '2026-12-21', DEC_2026);
    assert.equal(comparison.mean, 70);
    assert.equal(comparison.percent, 100);
    assert.deepEqual([comparison.rank, comparison.winters, comparison.tiedWith], [2, 4, 0]);
});

test('passSnapshot needs three peer winters and labels ties in the rank', () => {
    const two = { 2020: readings(['Dec', 1, 10]), 2021: readings(['Dec', 1, 20]), 2026: readings(['Dec', 1, 20]) };
    assert.deepEqual(passSnapshot(two, '2026-12-01', DEC_2026).comparison, { available: false, reason: 'few-peers', peers: 2 });
    const three = { ...two, 2022: readings(['Dec', 1, 30]) };
    const { comparison } = passSnapshot(three, '2026-12-01', DEC_2026);
    // 30 is higher; 20 ties; rank counts only higher winters.
    assert.deepEqual([comparison.rank, comparison.tiedWith, comparison.winters], [2, 1, 4]);
});

test('passSnapshot still ranks against a zero mean but gives no percentage', () => {
    const pass = { 2020: readings(['Oct', 1, 0]), 2021: readings(['Oct', 1, 0]), 2022: readings(['Oct', 1, 0]), 2026: readings(['Oct', 1, 2]) };
    const { comparison } = passSnapshot(pass, '2026-10-01', DEC_2026);
    assert.deepEqual([comparison.mean, comparison.percent, comparison.rank, comparison.winters], [0, null, 1, 4]);
});

test('passSnapshot compares 29 Feb with leap-winter peers only', () => {
    const pass = {
        2011: readings(['Feb', 29, 100]), // Feb 2012
        2014: readings(['Feb', 28, 100]),
        2015: readings(['Feb', 29, 200]), // Feb 2016
        2019: readings(['Feb', 29, 300]), // Feb 2020
        2023: readings(['Feb', 29, 150]), // Feb 2024 (reported)
    };
    const { comparison, season } = passSnapshot(pass, '2024-02-29', new Date(2024, 2, 1));
    assert.equal(season, '2023');
    assert.deepEqual([comparison.mean, comparison.rank, comparison.winters], [200, 3, 4]);
});
