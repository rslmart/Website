// Builds the globe's land, public/globe/land.json.gz, from Natural Earth 1:50m
// (public domain). Run from my-app/: node src/components/globeLand.build.mjs
//
// The file is a list of polygons, each [outer ring, ...holes], in degrees to
// two places. Large lakes are holes in the land, so the ocean shows through,
// and their islands are land again.

import {mkdirSync, writeFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';

const SOURCE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/';
// Takes in Lake Okeechobee, which shows at landfall zooms.
const MIN_LAKE_KM2 = 1000;
const OUT = new URL('../../public/globe/land.json.gz', import.meta.url);

const load = async (name) => {
    const response = await fetch(SOURCE + name);
    if (!response.ok) throw new Error(`Failed to download ${name} (${response.status})`);
    const {features} = await response.json();
    return features.flatMap(({geometry}) => (
        geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates]
    ));
};

const round = (value) => Math.round(value * 100) / 100;

const tidy = (ring) => ring
    .map(([x, y]) => [round(x), round(y)])
    .filter(([x, y], i, all) => i === 0 || x !== all[i - 1][0] || y !== all[i - 1][1]);

const areaKm2 = (ring) => {
    let twice = 0;
    for (let i = 1; i < ring.length; i++) {
        twice += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1];
    }
    const latitude = ring.reduce((sum, [, y]) => sum + y, 0) / ring.length;
    return (Math.abs(twice) / 2) * Math.cos((latitude * Math.PI) / 180) * 111.2 ** 2;
};

const inside = ([x, y], ring) => {
    let within = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, ay] = ring[i];
        const [bx, by] = ring[j];
        if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) within = !within;
    }
    return within;
};

const [landSource, lakeSource] = await Promise.all([
    load('ne_50m_land.geojson'),
    load('ne_50m_lakes.geojson'),
]);

const land = landSource.map((polygon) => polygon.map(tidy).filter((ring) => ring.length >= 4))
    .filter((polygon) => polygon.length);
const islands = [];
let lakes = 0;
for (const [shore, ...lakeIslands] of lakeSource) {
    const ring = tidy(shore);
    if (ring.length < 4 || areaKm2(ring) < MIN_LAKE_KM2) continue;
    // A hole must lie wholly in one piece of land and clear of the other holes.
    const home = land.find(([outer]) => ring.every((point) => inside(point, outer)));
    if (!home || home.slice(1).some((hole) => ring.some((point) => inside(point, hole)))) continue;
    home.push(ring);
    lakes += 1;
    for (const island of lakeIslands.map(tidy)) {
        if (island.length >= 4) islands.push([island]);
    }
}

const polygons = [...land, ...islands];
const bytes = gzipSync(JSON.stringify(polygons), {level: 9});
mkdirSync(new URL('.', OUT), {recursive: true});
writeFileSync(OUT, bytes);
const vertices = polygons.flat().reduce((sum, ring) => sum + ring.length, 0);
console.log(`${polygons.length} polygons, ${lakes} lakes, ${vertices} vertices, ${bytes.length} bytes gzipped`);
