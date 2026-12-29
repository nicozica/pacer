import { config } from '../config';
import { getCachedActivityStartPoint, type SourceActivity } from '../session/source';
import type { FutureWorkoutProposal } from '../workouts/types';

/** The small subset required for a name-only completed-activity update. */
export interface IntervalsCompletedActivitySnapshot {
  id: string | number;
  name: string;
  type: string;
  start_date_local: string;
  paired_event_id?: string | number | null;
  strava_id?: string | number | null;
  moving_time?: number | null;
  source?: string | null;
  location_city?: string | null;
  city?: string | null;
  start_latlng?: number[];
  [key: string]: unknown;
}

export interface IntervalsCompletedActivityClient {
  get(activityId: number): Promise<IntervalsCompletedActivitySnapshot>;
  put(activityId: number, body: { name: string }): Promise<IntervalsCompletedActivitySnapshot>;
}

export interface StoredPlannedWorkoutForActivityRename {
  workout: FutureWorkoutProposal;
  /** A skipped plan is historical context, never a candidate for automatic activity naming. */
  skipped?: boolean;
}

export type ActivityRenameDecision =
  | 'eligible'
  | 'already_correct'
  | 'activity_not_found'
  | 'not_running'
  | 'historical_activity'
  | 'missing_paired_event'
  | 'unmatched_paired_event'
  | 'ambiguous_paired_event'
  | 'planned_workout_not_synced'
  | 'paired_event_mismatch'
  | 'missing_strava_link'
  | 'expected_activity_title_mismatch'
  | 'custom_activity_title'
  | 'fallback_requires_null_pair'
  | 'fallback_planned_workout_ambiguous'
  | 'fallback_activity_ambiguous'
  | 'fallback_activity_date_mismatch'
  | 'fallback_duration_incompatible'
  | 'fallback_competing_pair'
  | 'fallback_title_not_generated';

export interface CompletedActivityRenamePlan {
  decision: ActivityRenameDecision;
  eligible: boolean;
  activityId: number | null;
  plannedWorkoutId: string | null;
  existingTitle: string | null;
  proposedTitle: string | null;
  stravaActivityId: string | null;
  reason: string;
}

export interface CompletedActivityRenameInput {
  activityId: number;
  plannedWorkoutId: string;
  expectedActivityTitle: string;
  /** Explicit cut-over date. This is required so a one-off cannot rename old activity history. */
  notBeforeLocalDate: string;
  /** Manual, selected-activity exception only; never supplied by automated execution. */
  allowCustomTitle?: boolean;
  /** Internal automatic-only evidence for a strictly null-pair fallback. */
  nullPairFallbackActivities?: SourceActivity[];
  /** Location evidence from the same Intervals list entry, retained for the pre-write check. */
  sourceActivity?: SourceActivity;
  dryRun?: boolean;
}

const RUN_TYPES = new Set(['run', 'trailrun', 'virtualrun']);
const GENERIC_RUN_TITLES = new Set(['run', 'running', 'morning run', 'afternoon run', 'evening run', 'night run', 'lunch run']);
const MAX_CITY_DISTANCE_KM = 5;
const DEMONSTRATED_GENERATED_WORKOUT_TITLE_LENGTH = 32;
/** A calendar workout is date-only; a completed run must finish within 20% of its fully timed plan. */
export const NULL_PAIR_FALLBACK_DURATION_TOLERANCE = 0.20;

function numericId(value: unknown): number | null {
  const text = typeof value === 'string' ? value.trim().replace(/^i/i, '') : value;
  const number = typeof text === 'number' ? text : Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function localDate(value: string): string | null {
  return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
}

function normalizedSport(value: string): string {
  return value.replace(/[\s_-]+/g, '').toLowerCase();
}

function sourceActivityId(activity: SourceActivity): number | null {
  return numericId(activity.sourceActivityId ?? activity.id);
}

function sourceActivityDate(activity: SourceActivity): string | null {
  return localDate(activity.start_date_local || activity.start_date);
}

function isRunningSourceActivity(activity: SourceActivity): boolean {
  return RUN_TYPES.has(normalizedSport(activity.sport_type || activity.type));
}

/** GeoNames via cities.json (CC BY 4.0). Load only for plausible Garmin titles.
 * A neighbourhood can be nearer than the municipality, so check the named
 * place within a small radius instead of guessing from the nearest entry. */
function matchesNearbyCity(prefix: string, point: number[] | undefined): boolean {
  if (!Array.isArray(point)) return false;
  const [lat, lon] = point;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
  const cities: typeof import('cities.json') = require('cities.json');
  const withoutCitySuffix = prefix.endsWith(' City') ? prefix.slice(0, -5) : null;
  const longitudeScale = Math.cos(lat * Math.PI / 180);
  return cities.some(city => {
    if (city.name !== prefix && city.name !== withoutCitySuffix) return false;
    // Local equirectangular distance in kilometres.
    return 111.2 * Math.hypot(lat - Number(city.lat), (lon - Number(city.lng)) * longitudeScale) <= MAX_CITY_DISTANCE_KM;
  });
}

function isGeneratedLocationTitle(
  activity: IntervalsCompletedActivitySnapshot,
  workoutTitle: string,
  input: CompletedActivityRenameInput,
  allowTruncation: boolean,
): boolean {
  const separator = activity.name.indexOf(' - ');
  if (separator <= 0) return false;
  const prefix = activity.name.slice(0, separator);
  const suffix = activity.name.slice(separator + 3);
  if (!prefix.trim() || prefix !== prefix.trim()) return false;
  const truncated = allowTruncation && suffix === workoutTitle.slice(0, DEMONSTRATED_GENERATED_WORKOUT_TITLE_LENGTH);
  if (suffix !== workoutTitle && !truncated) return false;

  const listed = input.sourceActivity;
  if (listed && sourceActivityId(listed) !== input.activityId) return false;
  const cities = [activity.location_city, activity.city, listed?.location_city].filter(city => city != null);
  if (cities.length) return cities.every(city => city === prefix);

  // Garmin provenance alone cannot distinguish a custom title from a generated one.
  if (activity.source !== 'GARMIN_CONNECT') return false;
  return matchesNearbyCity(prefix, activity.start_latlng ?? listed?.start_latlng ?? getCachedActivityStartPoint(input.activityId));
}

/** Returns null unless every planned step has an exact time duration. */
export function fullyTimedPlannedDurationSeconds(workout: FutureWorkoutProposal): number | null {
  let total = 0;
  for (const block of workout.blocks) {
    if (block.kind === 'repeat') {
      let repeated = 0;
      for (const step of block.steps) {
        if (step.duration.unit !== 'time') return null;
        repeated += step.duration.seconds;
      }
      total += repeated * block.repetitions;
      continue;
    }
    if (block.duration.unit !== 'time') return null;
    total += block.duration.seconds;
  }
  return total > 0 ? total : null;
}

function snapshotMovingTime(activity: IntervalsCompletedActivitySnapshot): number | null {
  return typeof activity.moving_time === 'number' && Number.isFinite(activity.moving_time) && activity.moving_time > 0
    ? activity.moving_time
    : null;
}

function plan(decision: ActivityRenameDecision, activity: IntervalsCompletedActivitySnapshot | null, workout: FutureWorkoutProposal | null, reason: string): CompletedActivityRenamePlan {
  return {
    decision,
    eligible: decision === 'eligible',
    activityId: activity ? numericId(activity.id) : null,
    plannedWorkoutId: workout?.pacerWorkoutId ?? null,
    existingTitle: activity?.name ?? null,
    proposedTitle: workout?.title ?? null,
    stravaActivityId: activity?.strava_id === undefined || activity?.strava_id === null || String(activity.strava_id).trim() === '' ? null : String(activity.strava_id),
    reason,
  };
}

/**
 * Deliberately requires Intervals' paired_event_id. Dates are only a historical
 * guard; they are never used to associate an activity with a workout.
 */
export function planCompletedActivityRename(
  activity: IntervalsCompletedActivitySnapshot | null,
  workouts: StoredPlannedWorkoutForActivityRename[],
  input: CompletedActivityRenameInput,
): CompletedActivityRenamePlan {
  if (!activity || numericId(activity.id) !== input.activityId) return plan('activity_not_found', null, null, 'The fetched activity does not match the selected activity ID.');
  const selected = workouts.filter(({ workout }) => workout.pacerWorkoutId === input.plannedWorkoutId);
  if (selected.length !== 1) return plan('missing_paired_event', activity, null, 'The selected stored Pacer workout was not found exactly once.');
  const workout = selected[0].workout;
  if (!RUN_TYPES.has(normalizedSport(activity.type))) return plan('not_running', activity, workout, 'Only completed running activities are eligible.');
  const date = localDate(activity.start_date_local);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(input.notBeforeLocalDate) || date < input.notBeforeLocalDate) {
    return plan('historical_activity', activity, workout, 'The activity predates the explicit naming cut-over date.');
  }
  if (workout.lifecycle.approvalStatus !== 'approved' || workout.lifecycle.syncStatus !== 'synced' || !workout.lifecycle.intervalsEventId) {
    return plan('planned_workout_not_synced', activity, workout, 'The selected Pacer workout is not an approved, synced calendar workout.');
  }
  const pairedEventId = numericId(activity.paired_event_id);
  if (!pairedEventId) return plan('missing_paired_event', activity, workout, 'Intervals did not provide paired_event_id; date-only matching is prohibited.');
  const paired = workouts.filter(({ workout: candidate }) => Number(candidate.lifecycle.intervalsEventId) === pairedEventId);
  if (paired.length === 0) return plan('unmatched_paired_event', activity, workout, 'paired_event_id does not match a stored Pacer workout.');
  if (paired.length > 1) return plan('ambiguous_paired_event', activity, workout, 'paired_event_id identifies more than one stored Pacer workout.');
  if (String(workout.lifecycle.intervalsEventId) !== String(pairedEventId)) return plan('paired_event_mismatch', activity, workout, 'The selected Pacer workout does not own the activity paired_event_id.');
  if (activity.strava_id === undefined || activity.strava_id === null || String(activity.strava_id).trim() === '') {
    return plan('missing_strava_link', activity, workout, 'Intervals does not expose a linked Strava activity ID, so duplicate safety cannot be established.');
  }
  if (activity.name !== input.expectedActivityTitle) return plan('expected_activity_title_mismatch', activity, workout, 'The activity title no longer matches the explicit expected current title.');
  if (activity.name === workout.title) return plan('already_correct', activity, workout, 'The activity already has the exact planned workout title.');
  const genericTitle = GENERIC_RUN_TITLES.has(activity.name.trim().toLowerCase());
  const generatedTitle = isGeneratedLocationTitle(activity, workout.title, input, true);
  if (!genericTitle && !generatedTitle && !input.allowCustomTitle) {
    return plan('custom_activity_title', activity, workout, 'The title is neither generic nor an exact workout title with a verified location prefix.');
  }
  return plan('eligible', activity, workout, input.allowCustomTitle
    ? 'A manually confirmed exact-title override is scoped to this paired running activity.'
    : generatedTitle
      ? 'The title exactly matches the verified location and generated title pattern for this Pacer workout.'
      : 'paired_event_id uniquely matches the approved, synced Pacer workout and the title is generic.');
}

/**
 * This is intentionally narrower than the paired-event route. It never accepts
 * generic titles: the full location-verified workout title is the proof
 * that lets a null pairing be treated as a recoverable Intervals omission.
 */
export function planNullPairedEventActivityRename(
  activity: IntervalsCompletedActivitySnapshot | null,
  workouts: StoredPlannedWorkoutForActivityRename[],
  input: CompletedActivityRenameInput,
  activities: SourceActivity[],
): CompletedActivityRenamePlan {
  if (!activity || numericId(activity.id) !== input.activityId) return plan('activity_not_found', null, null, 'The fetched activity does not match the selected activity ID.');
  const selected = workouts.filter(({ workout }) => workout.pacerWorkoutId === input.plannedWorkoutId);
  if (selected.length !== 1) return plan('fallback_planned_workout_ambiguous', activity, null, 'The selected stored Pacer workout was not found exactly once.');
  const workout = selected[0].workout;
  if (!RUN_TYPES.has(normalizedSport(activity.type))) return plan('not_running', activity, workout, 'Only completed running activities are eligible.');
  const date = localDate(activity.start_date_local);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(input.notBeforeLocalDate) || date < input.notBeforeLocalDate) {
    return plan('historical_activity', activity, workout, 'The activity predates the explicit naming cut-over date.');
  }
  if (workout.lifecycle.approvalStatus !== 'approved' || workout.lifecycle.syncStatus !== 'synced' || !workout.lifecycle.intervalsEventId) {
    return plan('planned_workout_not_synced', activity, workout, 'The selected Pacer workout is not an approved, synced calendar workout.');
  }
  if (activity.paired_event_id !== null) return plan('fallback_requires_null_pair', activity, workout, 'The fallback only applies when Intervals explicitly reports paired_event_id as null.');
  if (workout.schedule.localDate !== date) return plan('fallback_activity_date_mismatch', activity, workout, 'The activity and planned workout do not share the athlete-local calendar date.');
  const plannedOnDate = workouts.filter(({ workout: candidate }) => candidate.lifecycle.approvalStatus === 'approved'
    && candidate.lifecycle.syncStatus === 'synced' && Boolean(candidate.lifecycle.intervalsEventId) && candidate.schedule.localDate === date);
  if (plannedOnDate.length !== 1 || plannedOnDate[0].workout.pacerWorkoutId !== workout.pacerWorkoutId) {
    return plan('fallback_planned_workout_ambiguous', activity, workout, 'The activity date does not have exactly one approved, synced Pacer Run workout.');
  }
  const runsOnDate = activities.filter((candidate) => isRunningSourceActivity(candidate) && sourceActivityDate(candidate) === date);
  if (runsOnDate.length !== 1 || sourceActivityId(runsOnDate[0]) !== input.activityId) {
    return plan('fallback_activity_ambiguous', activity, workout, 'The activity date does not have exactly one completed Run activity.');
  }
  const competingPair = activities.some((candidate) => sourceActivityId(candidate) !== input.activityId
    && String(candidate.pairedEventId ?? '') === String(workout.lifecycle.intervalsEventId));
  if (competingPair) return plan('fallback_competing_pair', activity, workout, 'Another completed activity is already paired to this planned event.');
  if (activity.strava_id === undefined || activity.strava_id === null || String(activity.strava_id).trim() === '') {
    return plan('missing_strava_link', activity, workout, 'Intervals does not expose a linked Strava activity ID, so duplicate safety cannot be established.');
  }
  if (activity.name !== input.expectedActivityTitle) return plan('expected_activity_title_mismatch', activity, workout, 'The activity title no longer matches the explicit expected current title.');
  if (activity.name === workout.title) return plan('already_correct', activity, workout, 'The activity already has the exact planned workout title.');
  if (!isGeneratedLocationTitle(activity, workout.title, input, false)) {
    return plan('fallback_title_not_generated', activity, workout, 'The null-pair fallback requires a verified location prefix and the full exact workout title.');
  }
  const plannedDuration = fullyTimedPlannedDurationSeconds(workout);
  const actualDuration = snapshotMovingTime(activity);
  if (!plannedDuration || !actualDuration || Math.abs(actualDuration - plannedDuration) / plannedDuration > NULL_PAIR_FALLBACK_DURATION_TOLERANCE) {
    return plan('fallback_duration_incompatible', activity, workout, 'The planned and actual moving durations are unavailable or differ by more than 20%.');
  }
  return plan('eligible', activity, workout, 'paired_event_id is explicitly null, but a unique same-day Pacer Run, exact generated title, linked Strava activity, and compatible duration provide guarded fallback evidence.');
}

function authHeader(): string {
  if (!config.intervalsApiKey) throw new Error('INTERVALS_API_KEY is required for Intervals activity maintenance.');
  return `Basic ${Buffer.from(`API_KEY:${config.intervalsApiKey}`).toString('base64')}`;
}

/** No retries: a caller must explicitly authorize each selected activity update. */
export function createIntervalsCompletedActivityClient(fetchImpl: typeof fetch = fetch): IntervalsCompletedActivityClient {
  const activityUrl = (activityId: number) => `${config.intervalsApiBaseUrl.replace(/\/$/, '')}/activity/i${activityId}`;
  const parse = async (response: Response, action: string): Promise<IntervalsCompletedActivitySnapshot> => {
    if (!response.ok) throw new Error(`Intervals completed-activity ${action} failed (${response.status}).`);
    const body = await response.json() as unknown;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error(`Intervals completed-activity ${action} returned an invalid response.`);
    return body as IntervalsCompletedActivitySnapshot;
  };
  return {
    get: async (activityId) => parse(await fetchImpl(activityUrl(activityId), { headers: { Authorization: authHeader(), Accept: 'application/json' } }), 'GET'),
    put: async (activityId, body) => parse(await fetchImpl(activityUrl(activityId), { method: 'PUT', headers: { Authorization: authHeader(), Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), 'PUT'),
  };
}

export async function renameCompletedIntervalsActivity(
  input: CompletedActivityRenameInput,
  workouts: StoredPlannedWorkoutForActivityRename[],
  client: IntervalsCompletedActivityClient,
): Promise<{ applied: boolean; before: IntervalsCompletedActivitySnapshot; after: IntervalsCompletedActivitySnapshot | null; plan: CompletedActivityRenamePlan }> {
  const before = await client.get(input.activityId);
  const beforePlan = input.nullPairFallbackActivities
    ? planNullPairedEventActivityRename(before, workouts, input, input.nullPairFallbackActivities)
    : planCompletedActivityRename(before, workouts, input);
  if (beforePlan.decision === 'already_correct') return { applied: false, before, after: null, plan: beforePlan };
  if (input.dryRun) return { applied: false, before, after: null, plan: beforePlan };
  if (!beforePlan.eligible) throw new Error(`Completed activity rename refused: ${beforePlan.reason}`);
  const response = await client.put(input.activityId, { name: beforePlan.proposedTitle! });
  if (numericId(response.id) !== input.activityId || response.name !== beforePlan.proposedTitle) throw new Error('Intervals completed-activity PUT returned an unexpected identity or title.');
  const after = await client.get(input.activityId);
  if (numericId(after.id) !== input.activityId || after.name !== beforePlan.proposedTitle || after.type !== before.type || after.start_date_local !== before.start_date_local || numericId(after.paired_event_id) !== numericId(before.paired_event_id) || String(after.strava_id ?? '') !== String(before.strava_id ?? '')) {
    throw new Error('Completed activity rename verification failed after the single PUT.');
  }
  return { applied: true, before, after, plan: beforePlan };
}
