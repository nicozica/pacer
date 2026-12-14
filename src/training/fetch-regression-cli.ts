import * as assert from 'node:assert/strict';
import { mergeBoundedActivities } from './fetch';
import type { SourceActivity } from '../session/source';

const activity = (id: number, date: string, sport: string): SourceActivity => ({ id, name: sport, distance: 1, moving_time: 1, total_elevation_gain: 0, type: sport, sport_type: sport, start_date: `${date}T10:00:00Z`, start_date_local: `${date}T07:00:00`, average_speed: 1 });
const existing = [activity(1, '2026-12-13', 'Run'), activity(2, '2026-12-12', 'WeightTraining'), activity(3, '2026-12-11', 'Ride'), activity(4, '2026-12-10', 'Workout')];
const merged = mergeBoundedActivities(existing, [activity(1, '2026-12-13', 'Run')], '2026-12-13', '2026-12-13');
assert.deepEqual(merged.map((entry) => entry.id), [1, 2, 3, 4], 'a one-day refresh retains non-running activities outside its window');
assert.equal(mergeBoundedActivities(existing, [activity(1, '2026-12-13', 'Run')], '2026-12-13', '2026-12-13').filter((entry) => entry.sport_type === 'WeightTraining').length, 1);
assert.equal(mergeBoundedActivities(existing, [activity(1, '2026-12-13', 'Run')], '2026-12-13', '2026-12-13').filter((entry) => entry.sport_type === 'Ride').length, 1);
assert.equal(mergeBoundedActivities(existing, [activity(1, '2026-12-13', 'Run')], '2026-12-13', '2026-12-13').filter((entry) => entry.sport_type === 'Workout').length, 1, 'other supported activity categories are retained too');
console.log('Bounded activity fetch regression checks passed.');
