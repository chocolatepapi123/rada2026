import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const EDGE_FN_PATH = path.resolve('supabase/functions/spot-details-extract/index.ts');
const source = fs.readFileSync(EDGE_FN_PATH, 'utf8');

function extractPredicateFunctions() {
  const match = source.match(
    /const ACCOMMODATION_CATEGORY_LIST[\s\S]*?function isEligibleForExtraction[\s\S]*?\n\}/,
  );
  assert.ok(match, 'Expected accommodation filtering helpers to exist in spot-details-extract/index.ts');
  // Strip TypeScript annotations so the exact source logic executes cleanly in Node.
  const jsCode = match[0]
    .replace(/ as const/g, '')
    .replace(/<string>/g, '')
    .replace(/\(category: unknown\): boolean/g, '(category)')
    .replace(/\(spot: \{ category\?: unknown \} \| null \| undefined, accommodationMode: boolean\): boolean/g, '(spot, accommodationMode)');
  return new Function(
    `${jsCode}\nreturn { ACCOMMODATION_CATEGORY_LIST, isAccommodationCategory, isEligibleForExtraction };`,
  )() as {
    ACCOMMODATION_CATEGORY_LIST: string[];
    isAccommodationCategory: (category: unknown) => boolean;
    isEligibleForExtraction: (spot: { category?: unknown } | null | undefined, accommodationMode: boolean) => boolean;
  };
}

test('accommodation_mode batch filter only permits Hotels & Stays and Getaways & Resorts', () => {
  const { ACCOMMODATION_CATEGORY_LIST, isEligibleForExtraction } = extractPredicateFunctions();
  assert.deepEqual([...ACCOMMODATION_CATEGORY_LIST], ['Hotels & Stays', 'Getaways & Resorts']);

  const mixedSpots = [
    { id: '1', category: 'Hotels & Stays' },
    { id: '2', category: 'Getaways & Resorts' },
    { id: '3', category: 'Restaurants' },
    { id: '4', category: 'Cafes & Bakeries' },
    { id: '5', category: 'Bars & Chill Spots' },
    { id: '6', category: null },
  ];

  const filteredAccommodation = mixedSpots.filter((s) => isEligibleForExtraction(s, true));
  assert.deepEqual(
    filteredAccommodation.map((s) => s.id),
    ['1', '2'],
  );

  // Normal extraction mode remains unfiltered across all categories
  const filteredNormal = mixedSpots.filter((s) => isEligibleForExtraction(s, false));
  assert.deepEqual(
    filteredNormal.map((s) => s.id),
    ['1', '2', '3', '4', '5', '6'],
  );
});

test('single-spot spot_id filtering and batch query guards are enforced in index.ts', () => {
  // Single-spot guard rejects ineligible categories with 422 before processSpot runs
  assert.match(
    source,
    /if \(accommodationMode && targetSpot && !isAccommodationCategory\(targetSpot\.category\)\)[\s\S]*?status: "skipped"[\s\S]*?422\)/,
  );

  // Batch query applies category IN filter when accommodationMode is true
  assert.match(
    source,
    /if \(accommodationMode\) \{\s*filtered = filtered\.in\("category", \[\.\.\.ACCOMMODATION_CATEGORY_LIST\]\);\s*\}/,
  );

  // Batch todo filter also enforces isEligibleForExtraction
  assert.match(
    source,
    /const todo = spots\.filter\(\(s\) => !done\.has\(s\.id\) && isEligibleForExtraction\(s, accommodationMode\)\);/,
  );

  // Defense-in-depth guard at the top of processSpot
  assert.match(
    source,
    /async function processSpot\([\s\S]*?if \(accommodationMode && !isAccommodationCategory\(spot\?\.category\)\) \{\s*return \{ status: "skipped"/,
  );
});

test('spot-details-extract preserves public URL safety, robots.txt check, and verified-row protection', () => {
  assert.match(source, /function isSafePublicUrl/);
  assert.match(source, /async function checkRobotsAllowed/);
  assert.match(source, /if \(existing\?\.verified\) return json\(\{ error: "that spot is verified; not overwriting" \}, 409\);/);
});
