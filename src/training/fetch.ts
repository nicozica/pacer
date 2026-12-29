import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';
import type { SourceActivity, SourceLap, SourceStreamPayload } from '../session/source';
import { getStreamStartPoint } from '../session/source';
import { ensureDir } from '../utils/storage';
import {
  TrainingFetchOptions,
  TrainingSourceName,
  createTrainingSource,
  getConfiguredTrainingSourceName,
} from './source';
import { autoNameFetchedIntervalsActivities } from './automatic-activity-naming';

interface ActivitiesBundle {
  fetched_at: string;
  source: string;
  count: number;
  activities: SourceActivity[];
  latest_activity_laps: SourceLap[];
  latest_activity_streams: SourceStreamPayload | null;
  latest_activity_temp_stream: number[] | null;
}

function dateOf(activity: SourceActivity): string | null {
  const value = activity.start_date_local || activity.start_date;
  return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
}

/** A bounded refresh must not discard cached activities outside its requested window. */
export function mergeBoundedActivities(existing: SourceActivity[], fetched: SourceActivity[], oldest?: string, newest?: string): SourceActivity[] {
  const inWindow = (activity: SourceActivity): boolean => {
    const date = dateOf(activity);
    return date !== null && (!oldest || date >= oldest) && (!newest || date <= newest);
  };
  const retained = existing.filter((activity) => !inWindow(activity));
  const byId = new Map<number, SourceActivity>();
  for (const activity of [...retained, ...fetched]) if (typeof activity.id === 'number') byId.set(activity.id, activity);
  return [...byId.values()].sort((left, right) => Date.parse(right.start_date) - Date.parse(left.start_date));
}

export interface FetchAndSaveActivitiesOptions extends TrainingFetchOptions {
  source?: TrainingSourceName;
}

function getLatestActivityId(activities: SourceActivity[]): number | null {
  const latest = [...activities].sort((left, right) => {
    return Date.parse(right.start_date) - Date.parse(left.start_date);
  })[0];
  return typeof latest.id === 'number' ? latest.id : null;
}

function extractTempStream(streams: SourceStreamPayload | null): number[] | null {
  const temp = streams?.temp;

  if (Array.isArray(temp)) {
    const filtered = temp.filter((value): value is number => typeof value === 'number');
    return filtered.length > 0 ? filtered : null;
  }

  if (!temp || typeof temp !== 'object' || !Array.isArray((temp as { data?: unknown[] }).data)) {
    return null;
  }

  const filtered = (temp as { data?: unknown[] }).data!.filter((value): value is number => typeof value === 'number');
  return filtered.length > 0 ? filtered : null;
}

function buildRangeLabel(options: TrainingFetchOptions): string {
  if (options.oldest && options.newest) return `${options.oldest} to ${options.newest}`;
  if (options.oldest) return `since ${options.oldest}`;
  if (options.newest) return `through ${options.newest}`;
  return 'recent';
}

export async function fetchAndSaveActivities(options: FetchAndSaveActivitiesOptions = {}): Promise<void> {
  const sourceName = options.source ?? getConfiguredTrainingSourceName();
  const source = createTrainingSource(sourceName);
  const range = { oldest: options.oldest, newest: options.newest };

  console.log(`Fetching ${buildRangeLabel(range)} activities from ${source.displayName}...`);

  const activities = await source.fetchActivities(range);

  let latestActivityLaps: SourceLap[] = [];
  let latestActivityStreams: SourceStreamPayload | null = null;
  let latestActivityTempStream: number[] | null = null;
  const latestActivityId = getLatestActivityId(activities);

  if (latestActivityId !== null) {
    latestActivityLaps = source.fetchActivityLaps ? await source.fetchActivityLaps(latestActivityId) : [];
    latestActivityStreams = source.fetchActivityStreams ? await source.fetchActivityStreams(latestActivityId) : null;
    latestActivityTempStream = extractTempStream(latestActivityStreams);
  }

  const outputDir = path.join(config.storageDir, 'json');
  ensureDir(outputDir);
  const outputFile = path.join(outputDir, 'activities.latest.json');
  const bounded = Boolean(options.oldest || options.newest);
  let exportedActivities = activities;
  if (bounded && fs.existsSync(outputFile)) {
    try {
      const previous = JSON.parse(fs.readFileSync(outputFile, 'utf8')) as Partial<ActivitiesBundle>;
      if (Array.isArray(previous.activities)) exportedActivities = mergeBoundedActivities(previous.activities, activities, options.oldest, options.newest);
    } catch { /* A malformed cache must not block a fresh bounded fetch. */ }
  }
  const bundle: ActivitiesBundle = {
    fetched_at: new Date().toISOString(),
    source: source.bundleSource,
    count: exportedActivities.length,
    activities: exportedActivities,
    latest_activity_laps: latestActivityLaps,
    latest_activity_streams: latestActivityStreams,
    latest_activity_temp_stream: latestActivityTempStream,
  };

  fs.writeFileSync(outputFile, JSON.stringify(bundle, null, 2));

  console.log(`${exportedActivities.length} activities saved to: ${outputFile}`);
  // The newest stream may not yet be in the per-activity cache.
  const start = getStreamStartPoint(latestActivityStreams);
  await autoNameFetchedIntervalsActivities(activities.map(activity =>
    start && activity.id === latestActivityId && !activity.start_latlng
      ? { ...activity, start_latlng: start }
      : activity));
}
