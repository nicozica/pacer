import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';
import {
  ActivityBundle,
  SourceActivity,
  SourceStreamPayload,
  averageTemperature,
  fetchHistoricalWeather,
  findActivityById,
  getActivityLaps,
  getActivityTempFromBundle,
  getActivityType,
  isRunLike,
  paceSecPerKmFromSpeed,
  readActivityBundle,
  resolveSourceActivity,
  sortActivitiesDesc,
} from './source';
import {
  SessionFingerprintInput,
  getStoredSessionByActivityFingerprint,
  getLatestWeeklySnapshot,
  getStoredSessionBySourceActivityId,
  initSessionStore,
  listPublishedSessions,
  listStoredFutureWorkouts,
  listStoredSessionSummaries,
  markSessionPublished,
  recordSessionPublishAttempt,
  getLatestSessionPublishAttempt,
  reassignSessionSourceActivityId,
  saveStoredSession,
  upsertWeeklySnapshot,
} from './storage';
import {
  ActivityContextExport,
  ActivityContextItem,
  ActivityLogExport,
  ActivityLogItem,
  EditorBootstrap,
  EditorSession,
  PublishArtifacts,
  PublishStatus,
  RecentRunOption,
  SaveSessionInput,
  SaveSessionOptions,
  SessionAIInput,
  SessionAIMetadata,
  SessionExportArchiveItem,
  SessionExportArchiveList,
  SessionExportLatest,
  SessionExportNextRun,
  SessionFilesInput,
  SessionLapRecord,
  SessionManualInput,
  SessionNextRunWorkout,
  SessionSourceSummary,
  StoredSession,
  WeeklyBar,
  WeeklySnapshotRecord,
} from './types';
import type { StoredFutureWorkout } from './storage';
import { buildRouteMetadata } from './route';
import { ensureDir } from '../utils/storage';
import { deployRunSite } from './deploy';
import { deriveActivityContext, isRideActivity, isTrainingActivity } from '../activity-context';
import { getActivitySourceLabel, getTrainingSourceForBundle } from '../training/source';
import { CANONICAL_SESSION_TYPES, buildActivityNameMetadata, normalizeSessionTypeAlias } from '../training/activity-names';
import { validateSessionAiIdentity } from './identity';
import { findMatchingRace, listRaces } from '../races/service';
import { estimateFutureWorkoutDistanceKm } from '../workouts/distance';
import { formatFutureWorkoutStructure } from '../workouts/preview';
import type { FutureWorkoutProposal } from '../workouts/types';

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SESSION_TYPES: Set<string> = new Set(CANONICAL_SESSION_TYPES);

function blankManual(): SessionManualInput {
  return {
    sessionType: '',
    legs: '',
    sleepScore: null,
    restedness: '',
    extraNotes: '',
  };
}

function blankFiles(): SessionFilesInput {
  return {
    tcxFilename: '',
    tcxAttached: false,
    briefFilename: '',
  };
}

function blankAI(): SessionAIInput {
  return {
    sourceActivityId: null,
    sessionDate: '',
    signalTitle: '',
    signalParagraphs: [],
    carryForward: '',
    nextRunTitle: '',
    nextRunSummary: '',
    nextRunDurationMin: null,
    nextRunDurationMax: null,
    nextRunDistanceKm: null,
    nextRunPaceMinSecPerKm: null,
    nextRunPaceMaxSecPerKm: null,
    nextRunWorkout: null,
    weekTitle: '',
    weekSummary: '',
  };
}

function roundOneDecimal(value: number): number {
  return Number(value.toFixed(1));
}

function formatDuration(seconds: number | null): string {
  if (!seconds || seconds <= 0) return '—';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = Math.floor(seconds % 60);

  if (hours > 0) {
    return `${hours}h ${minutes.toString().padStart(2, '0')}m`;
  }

  return `${minutes}m ${remainingSeconds.toString().padStart(2, '0')}s`;
}

function toActivityContextTraining(activity: SourceActivity | null | undefined): ActivityContextItem | null {
  if (!activity) {
    return null;
  }

  return {
    sourceActivityId: activity.id ?? null,
    title: getActivityTitle(activity),
    sport: getActivityType(activity),
    startDateLocal: activity.start_date_local || activity.start_date,
    metrics: [
      { label: 'duration', value: activity.moving_time ?? null },
      { label: 'avgHr', value: activity.average_heartrate ?? null },
      { label: 'maxHr', value: activity.max_heartrate ?? null },
    ],
  };
}

function toActivityContextRide(activity: SourceActivity | null | undefined): ActivityContextItem | null {
  if (!activity) {
    return null;
  }

  return {
    sourceActivityId: activity.id ?? null,
    title: getActivityTitle(activity),
    sport: getActivityType(activity),
    startDateLocal: activity.start_date_local || activity.start_date,
    metrics: [
      { label: 'distance', value: activity.distance ?? null },
      { label: 'movingTime', value: activity.moving_time ?? null },
      { label: 'avgHr', value: activity.average_heartrate ?? null },
    ],
  };
}

function buildActivityContextExport(bundle: ActivityBundle | null): ActivityContextExport {
  const { latestTraining, latestRide } = deriveActivityContext(bundle);

  return {
    generatedAt: new Date().toISOString(),
    latestTraining: toActivityContextTraining(latestTraining),
    latestRide: toActivityContextRide(latestRide),
  };
}

function normalizeActivityNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function buildActivityLogExport(bundle: ActivityBundle | null): ActivityLogExport {
  const activities: ActivityLogItem[] = bundle
    ? sortActivitiesDesc(bundle.activities).map((activity) => {
      const id = typeof activity.id === 'number' ? activity.id : null;
      const averageSpeed = normalizeActivityNumber(activity.average_speed);
      const route = buildRouteMetadata(activity.map?.summary_polyline || null);
      const source = activity.source ?? getActivitySourceLabel(getTrainingSourceForBundle(bundle.source));
      const sourceActivityUrl = activity.sourceActivityUrl
        ?? activity.originalActivityUrl
        ?? null;

      return {
        id,
        source,
        sourceActivityId: activity.sourceActivityId ?? id,
        originalActivityId: activity.originalActivityId ?? (id === null ? null : String(id)),
        rawActivityName: getActivityRawName(activity),
        displayActivityName: getActivityTitle(activity),
        workoutCode: getActivityWorkoutCode(activity),
        sessionTypeSuggestion: getActivitySessionTypeSuggestion(activity),
        title: getActivityTitle(activity),
        type: activity.type || getActivityType(activity),
        sportType: activity.sport_type ?? null,
        startDate: activity.start_date,
        startDateLocal: activity.start_date_local || null,
        distanceM: normalizeActivityNumber(activity.distance),
        movingTimeS: normalizeActivityNumber(activity.moving_time),
        elapsedTimeS: normalizeActivityNumber(activity.elapsed_time),
        averageHeartrate: normalizeActivityNumber(activity.average_heartrate),
        maxHeartrate: normalizeActivityNumber(activity.max_heartrate),
        calories: normalizeActivityNumber(activity.calories),
        elevationGainM: normalizeActivityNumber(activity.total_elevation_gain),
        paceSecPerKm: isRunLike(activity) && averageSpeed ? paceSecPerKmFromSpeed(averageSpeed) : null,
        averageSpeedMps: averageSpeed,
        averageCadence: normalizeActivityNumber(activity.average_cadence),
        trainingLoad: normalizeActivityNumber(activity.training_load),
        deviceName: activity.device_name ?? null,
        routeSvgPoints: route.routeSvgPoints,
        sourceActivityUrl,
      };
    })
    : [];

  return {
    generatedAt: new Date().toISOString(),
    count: activities.length,
    activities,
  };
}

function formatPaceFromSeconds(secPerKm: number | null): string | null {
  if (!secPerKm || secPerKm <= 0) return null;
  const minutes = Math.floor(secPerKm / 60);
  const seconds = Math.round(secPerKm % 60);
  return `${minutes}:${seconds.toString().padStart(2, '0')} /km`;
}

function formatDistanceKm(distanceM: number | null): number | null {
  if (typeof distanceM !== 'number' || distanceM <= 0) return null;
  return roundOneDecimal(distanceM / 1000);
}

function getActivityTitle(activity: SourceActivity): string {
  if (isRunLike(activity)) {
    try {
      const race = findMatchingRace(listRaces(), {
        date: (activity.start_date_local || activity.start_date).slice(0, 10),
        distanceKm: typeof activity.distance === 'number' ? activity.distance / 1000 : null,
        workoutCode: getActivityWorkoutCode(activity),
      });
      if (race) return race.title;
    } catch {
      // Race-calendar configuration must not prevent normal activity rendering.
    }
  }

  return activity.displayActivityName || buildActivityNameMetadata(activity.name, getActivityType(activity)).displayActivityName;
}

function getActivityRawName(activity: SourceActivity): string | null {
  return activity.rawActivityName ?? buildActivityNameMetadata(activity.name, getActivityType(activity)).rawActivityName ?? null;
}

function getCanonicalSessionType(value: string | null | undefined): string | null {
  const normalized = normalizeSessionTypeAlias(value);
  return normalized && SESSION_TYPES.has(normalized) ? normalized : null;
}

function getActivitySessionTypeSuggestion(activity: SourceActivity): string | null {
  const metadata = buildActivityNameMetadata(activity.name, getActivityType(activity));
  const candidates = [
    activity.sessionTypeSuggestion,
    activity.displayActivityName,
    activity.rawActivityName,
    activity.name,
    metadata.sessionTypeSuggestion,
    metadata.displayActivityName,
    metadata.rawActivityName,
  ];

  for (const candidate of candidates) {
    const sessionType = getCanonicalSessionType(candidate);
    if (sessionType) {
      return sessionType;
    }
  }

  return null;
}

function activityLocalDate(activity: SourceActivity): string | null {
  const value = activity.start_date_local || activity.start_date;
  return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
}

function sameActivityTitle(left: string | null | undefined, right: string): boolean {
  return typeof left === 'string' && left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();
}

/**
 * Matches a completed run to an active planned workout without persisting a
 * pairing. A direct Intervals pairing is authoritative. If Intervals reports no
 * pairing, the fallback accepts either the scheduled date or an earlier date:
 * runners may complete a uniquely titled planned workout before its calendar
 * date. In both cases it requires one active plan, one completed run on that
 * activity date, and the exact title.
 */
function findCompletedPlannedWorkout(
  activity: SourceActivity,
  activities: SourceActivity[],
  workouts: StoredFutureWorkout[],
): StoredFutureWorkout | null {
  if (!isRunLike(activity)) return null;
  const active = workouts.filter(({ workout, skip }) => !skip
    && workout.lifecycle.approvalStatus === 'approved'
    && workout.lifecycle.syncStatus === 'synced'
    && Boolean(workout.lifecycle.intervalsEventId));
  const paired = activity.pairedEventId === null || activity.pairedEventId === undefined
    ? []
    : active.filter(({ workout }) => String(workout.lifecycle.intervalsEventId) === String(activity.pairedEventId));
  if (paired.length === 1) return paired[0];
  if (activity.pairedEventId !== null && activity.pairedEventId !== undefined) return null;

  const date = activityLocalDate(activity);
  if (!date) return null;
  const runsOnDate = activities.filter((candidate) => isRunLike(candidate) && activityLocalDate(candidate) === date);
  if (runsOnDate.length !== 1) return null;

  const titleMatched = active.filter(({ workout }) => workout.schedule.localDate >= date
    && [activity.displayActivityName, activity.rawActivityName, activity.name]
      .some((title) => sameActivityTitle(title, workout.title)));
  return titleMatched.length === 1 ? titleMatched[0] : null;
}

/**
 * Supplies only the canonical planned type for an unsaved completed run. A direct
 * Intervals pairing is authoritative. When Intervals explicitly has no pairing,
 * the fallback requires one active, exact-title plan and one completed run on
 * its scheduled date or earlier; it never persists or reclassifies the activity.
 */
export function getPlannedWorkoutSessionTypeSuggestion(
  activity: SourceActivity,
  activities: SourceActivity[],
  workouts: StoredFutureWorkout[],
): string | null {
  return getCanonicalSessionType(findCompletedPlannedWorkout(activity, activities, workouts)?.workout.workoutType);
}

/** A verified Intervals pairing is authoritative for the completed session title. */
export function getCanonicalCompletedActivityTitle(
  activity: SourceActivity,
  activities: SourceActivity[],
  workouts: StoredFutureWorkout[],
): string {
  return findCompletedPlannedWorkout(activity, activities, workouts)?.workout.title ?? getActivityTitle(activity);
}

function completedPlannedWorkoutIds(activities: SourceActivity[], workouts: StoredFutureWorkout[]): Set<string> {
  const completed = new Set<string>();
  for (const activity of activities) {
    const workout = findCompletedPlannedWorkout(activity, activities, workouts);
    if (workout) completed.add(workout.workout.pacerWorkoutId);
  }
  return completed;
}

function getActivityWorkoutCode(activity: SourceActivity): string | null {
  return activity.workoutCode ?? buildActivityNameMetadata(activity.name, getActivityType(activity)).workoutCode;
}

function buildActivityFingerprint(activity: SourceActivity): SessionFingerprintInput {
  return {
    sessionDate: (activity.start_date_local || activity.start_date).slice(0, 10),
    sport: getActivityType(activity),
    startDateLocal: activity.start_date_local || activity.start_date || null,
    distanceM: typeof activity.distance === 'number' ? roundOneDecimal(activity.distance) : null,
    movingTimeS: typeof activity.moving_time === 'number' ? Math.round(activity.moving_time) : null,
    elapsedTimeS: typeof activity.elapsed_time === 'number' ? Math.round(activity.elapsed_time) : null,
  };
}

function findStoredSessionForActivity(activity: SourceActivity): { session: StoredSession | null; matchedBy: 'id' | 'fingerprint' | null } {
  if (typeof activity.id === 'number') {
    const exact = getStoredSessionBySourceActivityId(activity.id);
    if (exact) return { session: exact, matchedBy: 'id' };
  }

  const fingerprintMatch = getStoredSessionByActivityFingerprint(buildActivityFingerprint(activity));
  return {
    session: fingerprintMatch,
    matchedBy: fingerprintMatch ? 'fingerprint' : null,
  };
}

function formatHrLine(hrAvg: number | null, hrMax: number | null): string | null {
  if (hrAvg === null && hrMax === null) return null;
  if (hrAvg !== null && hrMax !== null) return `${hrAvg} avg / ${hrMax} max bpm`;
  if (hrAvg !== null) return `${hrAvg} avg bpm`;
  return `${hrMax} max bpm`;
}

function formatWeatherLine(tempC: number | null, condition: string | null, windKmh: number | null): string | null {
  const parts: string[] = [];
  if (typeof tempC === 'number') parts.push(`${Math.round(tempC)}C`);
  if (condition) parts.push(condition);
  if (typeof windKmh === 'number') parts.push(`wind ${Math.round(windKmh)} km/h`);
  return parts.length > 0 ? parts.join(' | ') : null;
}

function sanitizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function sanitizeOptionalNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function sanitizeParagraphs(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter(Boolean);
  }

  if (typeof value !== 'string') return [];

  const normalized = value
    .replace(/\r/g, '')
    .split(/\n{2,}/)
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (normalized.length > 0) return normalized;

  return value
    .split('\n')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function sanitizeNextRunWorkout(value: unknown): SessionNextRunWorkout | null {
  if (value === undefined || value === null || value === '') return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('nextRunWorkout must be an object or null.');
  }

  const title = sanitizeText((value as { title?: unknown }).title);
  const titleType = normalizeSessionTypeAlias(title);
  const inputType = normalizeSessionTypeAlias(sanitizeText((value as { type?: unknown }).type));
  const type = titleType && SESSION_TYPES.has(titleType) && (titleType !== title || !inputType)
    ? titleType
    : inputType ?? '';
  if (!SESSION_TYPES.has(type)) {
    throw new Error(`nextRunWorkout.type must be one of: ${Array.from(SESSION_TYPES).join(', ')}.`);
  }

  const rawBlocks = (value as { blocks?: unknown }).blocks;
  if (!Array.isArray(rawBlocks)) {
    throw new Error('nextRunWorkout.blocks must be an array of strings.');
  }

  const blocks = rawBlocks
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trimEnd())
    .filter((entry) => entry.trim());

  if (blocks.length === 0) {
    throw new Error('nextRunWorkout.blocks must include at least one block.');
  }

  return {
    ...(title ? { title } : {}),
    type,
    blocks,
  };
}

function buildRecentRunOptions(bundle: ActivityBundle, workouts = listStoredFutureWorkouts()): RecentRunOption[] {
  const savedSessions = new Map(
    listStoredSessionSummaries().map((session) => [session.sourceActivityId, session]),
  );

  return sortActivitiesDesc(bundle.activities)
    .filter(isRunLike)
    .filter((activity): activity is SourceActivity & { id: number } => typeof activity.id === 'number')
    .slice(0, 12)
    .map((activity) => {
      const exactSaved = savedSessions.get(activity.id) ?? null;
      const resolvedSaved = exactSaved
        ? { sessionId: exactSaved.sessionId, signalTitle: exactSaved.signalTitle, matchedBy: 'id' as const }
        : (() => {
          const match = findStoredSessionForActivity(activity);
          return match.session
            ? { sessionId: match.session.core.id, signalTitle: match.session.ai.signalTitle || null, matchedBy: match.matchedBy }
            : null;
        })();

      return {
        sourceActivityId: activity.id,
        sessionDate: (activity.start_date_local || activity.start_date).slice(0, 10),
        title: getActivityTitle(activity),
        rawActivityName: getActivityRawName(activity),
        displayActivityName: getActivityTitle(activity),
        workoutCode: getActivityWorkoutCode(activity),
        sessionTypeSuggestion: getPlannedWorkoutSessionTypeSuggestion(activity, bundle.activities, workouts)
          ?? getActivitySessionTypeSuggestion(activity),
        distanceKm: formatDistanceKm(activity.distance),
        movingTimeLabel: formatDuration(activity.moving_time),
        savedSessionId: resolvedSaved?.sessionId ?? null,
        savedSessionMatchedBy: resolvedSaved?.matchedBy ?? null,
        savedSignalTitle: resolvedSaved?.signalTitle ?? null,
      };
    });
}

function buildSourceSummary(
  bundle: ActivityBundle,
  activity: SourceActivity,
  stored: StoredSession | null,
  workouts = listStoredFutureWorkouts(),
): SessionSourceSummary {
  const sessionDate = (activity.start_date_local || activity.start_date).slice(0, 10);
  const paceSecPerKm = paceSecPerKmFromSpeed(activity.average_speed);
  const weatherTemp = stored?.core.weatherTempC ?? getActivityTempFromBundle(bundle, activity.id ?? -1);
  const weatherLine = formatWeatherLine(
    weatherTemp,
    stored?.core.weatherCondition ?? null,
    stored?.core.weatherWindKmh ?? null,
  );

  return {
    sourceActivityId: activity.id ?? 0,
    sessionDate,
    title: getActivityTitle(activity),
    rawActivityName: getActivityRawName(activity),
    displayActivityName: getActivityTitle(activity),
    workoutCode: getActivityWorkoutCode(activity),
    sessionTypeSuggestion: getPlannedWorkoutSessionTypeSuggestion(activity, bundle.activities, workouts)
      ?? getActivitySessionTypeSuggestion(activity),
    sport: getActivityType(activity),
    source: bundle.source,
    distanceKm: formatDistanceKm(activity.distance),
    movingTimeLabel: formatDuration(activity.moving_time),
    elapsedTimeLabel: formatDuration(activity.elapsed_time ?? null),
    paceLabel: formatPaceFromSeconds(paceSecPerKm),
    hrLine: formatHrLine(
      typeof activity.average_heartrate === 'number' ? Math.round(activity.average_heartrate) : null,
      typeof activity.max_heartrate === 'number' ? Math.round(activity.max_heartrate) : null,
    ),
    elevationLabel: activity.total_elevation_gain > 0 ? `+${Math.round(activity.total_elevation_gain)} m` : null,
    weatherLine,
    city: stored?.core.city ?? activity.location_city ?? null,
  };
}

function defaultTcxFilename(activity: SourceActivity, sourceActivityId: number): string {
  const sessionDate = (activity.start_date_local || activity.start_date).slice(0, 10);
  return `pacer-${sessionDate}-${sourceActivityId}.tcx`;
}

function describePublication(stored: StoredSession | null): EditorSession['publication'] {
  const publishedAt = stored?.core.publishedAt ?? null;
  if (!stored || !publishedAt) return { state: 'draft', publishedAt: null, attemptedAt: null, message: null };
  const attempt = getLatestSessionPublishAttempt(stored.core.id);
  if (attempt && !attempt.ok) return { state: 'failed', publishedAt, attemptedAt: attempt.attemptedAt, message: attempt.message };
  return { state: 'published', publishedAt, attemptedAt: attempt?.attemptedAt ?? null, message: attempt?.message ?? null };
}

async function buildEditorSession(
  bundle: ActivityBundle,
  sourceActivityId: number,
  workouts = listStoredFutureWorkouts(),
): Promise<EditorSession> {
  const resolvedSource = await resolveSourceActivity(bundle, sourceActivityId);
  const activity = resolvedSource.activity;
  const { session: stored } = findStoredSessionForActivity(activity);
  const suggestedSessionType = getPlannedWorkoutSessionTypeSuggestion(activity, bundle.activities, workouts)
    ?? getActivitySessionTypeSuggestion(activity);
  const suggestedManual = suggestedSessionType
    ? { ...blankManual(), sessionType: suggestedSessionType }
    : blankManual();
  const files = stored?.files ?? {
    ...blankFiles(),
    tcxFilename: defaultTcxFilename(activity, sourceActivityId),
  };
  const normalizedLaps = buildNormalizedLaps({
    sourceLaps: resolvedSource.laps,
    streamPayload: resolvedSource.streamPayload,
    existing: stored,
    tcxFilename: files.tcxFilename,
  });

  return {
    selectedSourceActivityId: sourceActivityId,
    publication: describePublication(stored),
    savedSessionId: stored?.core.id ?? null,
    source: buildSourceSummary(bundle, activity, stored, workouts),
    manual: stored?.manual
      ? {
        ...stored.manual,
        sessionType: normalizeSessionTypeAlias(stored.manual.sessionType) ?? '',
      }
      : suggestedManual,
    files,
    ai: stored
      ? {
        sourceActivityId,
        sessionDate: (activity.start_date_local || activity.start_date).slice(0, 10),
        signalTitle: stored.ai.signalTitle,
        signalParagraphs: stored.ai.signalParagraphs,
        carryForward: stored.ai.carryForward,
        nextRunTitle: stored.ai.nextRunTitle,
        nextRunSummary: stored.ai.nextRunSummary,
        nextRunDurationMin: stored.ai.nextRunDurationMin,
        nextRunDurationMax: stored.ai.nextRunDurationMax,
        nextRunDistanceKm: stored.ai.nextRunDistanceKm,
        nextRunPaceMinSecPerKm: stored.ai.nextRunPaceMinSecPerKm,
        nextRunPaceMaxSecPerKm: stored.ai.nextRunPaceMaxSecPerKm,
        nextRunWorkout: stored.ai.nextRunWorkout,
        weekTitle: stored.ai.weekTitle,
        weekSummary: stored.ai.weekSummary,
      }
      : {
        ...blankAI(),
        sourceActivityId,
        sessionDate: (activity.start_date_local || activity.start_date).slice(0, 10),
      },
    laps: normalizedLaps.laps,
    lapSource: normalizedLaps.lapSource,
    intervalsSegments: resolvedSource.intervalsSegments,
    garminDeviceLaps: resolvedSource.garminDeviceLaps,
    wellness: resolvedSource.wellness,
    updatedAt: stored?.core.updatedAt ?? null,
  };
}

function selectDefaultSourceActivityId(bundle: ActivityBundle, requested: number | null): number | null {
  const options = buildRecentRunOptions(bundle);
  if (requested !== null && options.some((option) => option.sourceActivityId === requested)) {
    return requested;
  }
  return options[0]?.sourceActivityId ?? null;
}

function buildWeeklyBars(referenceDate: Date, sessions: StoredSession[]): WeeklyBar[] {
  const bars: WeeklyBar[] = [];

  for (let offset = 6; offset >= 0; offset -= 1) {
    const day = new Date(Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate() - offset,
    ));
    const date = day.toISOString().slice(0, 10);
    const distanceKm = roundOneDecimal(sessions
      .filter((session) => session.core.sessionDate === date && session.core.sport === 'Run')
      .reduce((sum, session) => sum + ((session.core.distanceM ?? 0) / 1000), 0));

    bars.push({
      date,
      label: DAY_LABELS[day.getUTCDay()],
      distanceKm,
    });
  }

  return bars;
}

function deriveWeekTitle(totalKm: number, totalRuns: number): string {
  if (totalKm >= 30 || totalRuns >= 4) return 'Building well';
  if (totalKm >= 18 || totalRuns >= 3) return 'Steady base';
  return 'Light but consistent';
}

function deriveWeekSummary(totalKm: number, totalRuns: number): string {
  return `${totalKm.toFixed(1)} km across ${totalRuns} run${totalRuns === 1 ? '' : 's'}. Enough structure to read the week clearly without overcomplicating it.`;
}

function splitIntoSentences(text: string): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return [];
  }

  const decimalSafe = normalized.replace(/(\d)\.(\d)/g, '$1__DECIMAL_DOT__$2');

  return decimalSafe
    .match(/[^.!?]+[.!?]?/g)
    ?.map((sentence) => sentence.replace(/__DECIMAL_DOT__/g, '.').trim())
    .filter(Boolean) ?? [];
}

function trimSentenceToLength(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }

  const preferredBreak = Math.max(
    text.lastIndexOf('. ', maxLength),
    text.lastIndexOf('; ', maxLength),
    text.lastIndexOf(' — ', maxLength),
    text.lastIndexOf(', ', maxLength)
  );

  const hardBreak = text.lastIndexOf(' ', maxLength);
  const cutIndex = preferredBreak > 40 ? preferredBreak + 1 : hardBreak;

  if (cutIndex <= 0) {
    return text.slice(0, maxLength).trimEnd();
  }

  return text.slice(0, cutIndex).trimEnd().replace(/[,:;—-]+$/, '').trimEnd();
}

function ensureTerminalPunctuation(text: string): string {
  if (!text) return text;
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

function stripWorkoutLeadClause(sentence: string): string {
  return sentence.replace(/:\s*[^.!?]+(?=[.!?]|$)/, '.');
}

function stripWorkoutPaceClause(sentence: string): string {
  return sentence
    .replace(
      /\s+around\s+\d{1,2}:\d{2}\s*(?:to|-|–)\s*\d{1,2}:\d{2}\s+per\s+[a-z]+(?:metre|meter)?\s*[—-]?\s*/i,
      ' '
    )
    .replace(
      /\s+around\s+\d{1,2}:\d{2}\s*(?:to|-|–)\s*\d{1,2}:\d{2}\s*\/km\s*[—-]?\s*/i,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCompactSentence(sentence: string): string {
  return sentence
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;!?])/g, '$1')
    .replace(/\.\.+/g, '.')
    .trim();
}

function looksLikeWorkoutDetailSentence(sentence: string): boolean {
  const normalized = sentence.toLowerCase();

  const hasWorkoutVocabulary = /\b(warm ?up|cool ?down|recover(?:y|ies)|easy jog|reps?|repeat|blocks?)\b/.test(normalized);
  const hasStructuredNumbers =
    /\b\d+\s*(?:x|×)\s*\d+\b/.test(normalized)
    || /\b\d+\s*(?:minutes?|mins?|min)\b/.test(normalized)
    || /@\s*\d/.test(normalized)
    || /\d{1,2}:\d{2}\s*(?:to|-|–)\s*\d{1,2}:\d{2}/.test(normalized)
    || /\/km\b/.test(normalized)
    || /\bper kilomet(?:re|er)\b/.test(normalized);

  return hasWorkoutVocabulary && hasStructuredNumbers;
}

function compactWeekSummary(summary: string): string {
  const normalized = sanitizeText(summary);
  if (!normalized) return '';

  const candidate = splitIntoSentences(normalized).slice(0, 2).join(' ');
  return ensureTerminalPunctuation(trimSentenceToLength(candidate || normalized, 150));
}

/**
 * Week summaries are planning prose, not historical activity metadata. Avoid
 * publishing a weekday when it directly schedules a future running workout,
 * while retaining the editorial instruction itself.
 */
export function compactPublicWeekSummary(summary: string): string {
  return compactWeekSummary(summary).replace(
    /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s*[’']s\s+((?:(?:long|easy|recovery|tempo|interval|speed|steady|aerobic|threshold|hill|race)\s+){0,2}(?:run|workout|session))\b/gi,
    (_match, workout: string) => `The ${workout}`,
  );
}

function compactNextRunSummary(summary: string, workout: SessionNextRunWorkout | null): string {
  const normalized = sanitizeText(summary);
  if (!normalized) return '';

  let candidate = normalized;

  if (workout) {
    candidate = stripWorkoutPaceClause(stripWorkoutLeadClause(candidate));
  }

  const sentences = splitIntoSentences(candidate)
    .map((sentence) => normalizeCompactSentence(stripWorkoutPaceClause(stripWorkoutLeadClause(sentence))))
    .filter(Boolean);

  const preferredSentences = workout
    ? sentences.filter((sentence) => !looksLikeWorkoutDetailSentence(sentence))
    : sentences;

  const chosenPool = preferredSentences.length > 0 ? preferredSentences : sentences;
  const chosen = chosenPool.slice(0, 2).join(' ');

  return ensureTerminalPunctuation(trimSentenceToLength(chosen || candidate, 155));
}

function withNextRunWorkoutTitle(workout: SessionNextRunWorkout | null, title: string): SessionNextRunWorkout | null {
  if (!workout) return null;
  const normalizedTitle = workout.title || title.trim();
  const titleType = normalizeSessionTypeAlias(normalizedTitle);
  const inputType = normalizeSessionTypeAlias(workout.type);
  const normalizedType = titleType && SESSION_TYPES.has(titleType) && (titleType !== normalizedTitle || !inputType)
    ? titleType
    : inputType ?? workout.type;
  return {
    ...(normalizedTitle ? { title: normalizedTitle } : {}),
    type: normalizedType,
    blocks: workout.blocks,
  };
}

function buildWeeklySnapshotFromSessions(sessions: StoredSession[]): WeeklySnapshotRecord | null {
  if (sessions.length === 0) return null;

  const latestSession = sessions[0];
  const latestDate = new Date(`${latestSession.core.sessionDate}T00:00:00Z`);
  const startDate = new Date(latestDate);
  startDate.setUTCDate(startDate.getUTCDate() - 6);

  const windowStart = startDate.toISOString().slice(0, 10);
  const windowEnd = latestDate.toISOString().slice(0, 10);

  const windowSessions = sessions.filter((session) => {
    return session.core.sessionDate >= windowStart && session.core.sessionDate <= windowEnd;
  });

  const runSessions = windowSessions.filter((session) => session.core.sport === 'Run');
  const totalKm = roundOneDecimal(runSessions.reduce((sum, session) => sum + ((session.core.distanceM ?? 0) / 1000), 0));
  const totalRuns = runSessions.length;
  const totalTimeS = Math.round(windowSessions.reduce((sum, session) => sum + (session.core.movingTimeS ?? 0), 0));
  const aiWeekTitle = latestSession.ai.weekTitle || runSessions.find((session) => session.ai.weekTitle)?.ai.weekTitle || '';
  const aiWeekSummary = latestSession.ai.weekSummary || runSessions.find((session) => session.ai.weekSummary)?.ai.weekSummary || '';

  return {
    id: 0,
    snapshotDate: latestSession.core.sessionDate,
    windowStart,
    windowEnd,
    totalKm,
    totalRuns,
    totalTimeS,
    title: aiWeekTitle || deriveWeekTitle(totalKm, totalRuns),
    summary: compactPublicWeekSummary(aiWeekSummary || deriveWeekSummary(totalKm, totalRuns)),
    bars: buildWeeklyBars(latestDate, windowSessions),
  };
}

function buildLatestExport(session: StoredSession, sourceActivity: SourceActivity | null = null): SessionExportLatest {
  const route = buildRouteMetadata(session.core.polyline);
  const manual = {
    ...session.manual,
    sessionType: normalizeSessionTypeAlias(session.manual.sessionType) ?? '',
  };

  return {
    sessionId: session.core.id,
    sourceActivityId: session.core.sourceActivityId,
    sessionDate: session.core.sessionDate,
    startDateLocal: session.core.startDateLocal,
    title: session.core.title,
    publicationSlug: session.core.publicationSlug ?? null,
    rawActivityName: sourceActivity ? getActivityRawName(sourceActivity) : null,
    displayActivityName: sourceActivity ? getActivityTitle(sourceActivity) : session.core.title,
    workoutCode: sourceActivity ? getActivityWorkoutCode(sourceActivity) : null,
    sessionTypeSuggestion: sourceActivity ? getActivitySessionTypeSuggestion(sourceActivity) : null,
    sport: session.core.sport,
    distanceM: session.core.distanceM,
    movingTimeS: session.core.movingTimeS,
    elapsedTimeS: session.core.elapsedTimeS,
    paceSecPerKm: session.core.paceSecPerKm,
    hrAvg: session.core.hrAvg,
    hrMax: session.core.hrMax,
    elevationM: session.core.elevationM,
    weatherTempC: session.core.weatherTempC,
    weatherCondition: session.core.weatherCondition,
    weatherWindKmh: session.core.weatherWindKmh,
    city: session.core.city,
    startLat: route.startLat,
    startLon: route.startLon,
    routeSvgPoints: route.routeSvgPoints,
    manual,
    files: session.files,
    ai: {
      sourceActivityId: session.core.sourceActivityId,
      sessionDate: session.core.sessionDate,
      signalTitle: session.ai.signalTitle,
      signalParagraphs: session.ai.signalParagraphs,
      carryForward: session.ai.carryForward,
      nextRunTitle: session.ai.nextRunTitle,
      nextRunSummary: compactNextRunSummary(session.ai.nextRunSummary, session.ai.nextRunWorkout),
      nextRunDurationMin: session.ai.nextRunDurationMin,
      nextRunDurationMax: session.ai.nextRunDurationMax,
      nextRunDistanceKm: session.ai.nextRunDistanceKm,
      nextRunPaceMinSecPerKm: session.ai.nextRunPaceMinSecPerKm,
      nextRunPaceMaxSecPerKm: session.ai.nextRunPaceMaxSecPerKm,
      nextRunWorkout: withNextRunWorkoutTitle(session.ai.nextRunWorkout, session.ai.nextRunTitle),
      weekTitle: session.ai.weekTitle,
      weekSummary: compactWeekSummary(session.ai.weekSummary),
    },
    laps: session.laps,
    updatedAt: session.core.updatedAt,
  };
}

function publicWorkoutDurationMinutes(workout: FutureWorkoutProposal): number | null {
  let seconds = 0;
  for (const block of workout.blocks) {
    if (block.kind === 'repeat') {
      for (const step of block.steps) {
        if (step.duration.unit !== 'time') return null;
        seconds += step.duration.seconds * block.repetitions;
      }
    } else {
      if (block.duration.unit !== 'time') return null;
      seconds += block.duration.seconds;
    }
  }
  return seconds > 0 ? Math.round(seconds / 60) : null;
}

function publicWorkoutPaceRange(workout: FutureWorkoutProposal): { min: number | null; max: number | null } {
  const steps = workout.blocks.flatMap((block) => block.kind === 'repeat' ? block.steps : [block]);
  const targets = steps.flatMap((step) => step.target.kind === 'pace' ? [step.target] : []);
  return targets.length
    ? { min: Math.min(...targets.map((target) => target.minSecPerKm)), max: Math.max(...targets.map((target) => target.maxSecPerKm)) }
    : { min: null, max: null };
}

/** The same eligibility rules as the global home-screen Next workout, without selected-session actions. */
function selectPublicNextWorkout(
  workouts: ReturnType<typeof listStoredFutureWorkouts>,
  today: string,
  activities: SourceActivity[],
): FutureWorkoutProposal | null {
  const completed = completedPlannedWorkoutIds(activities, workouts);
  return workouts
    .filter(({ workout, skip }) => !skip
      && !completed.has(workout.pacerWorkoutId)
      && workout.lifecycle.approvalStatus === 'approved'
      && workout.lifecycle.syncStatus === 'synced'
      && workout.schedule.localDate >= today)
    .sort((left, right) => left.workout.schedule.localDate.localeCompare(right.workout.schedule.localDate)
      || right.workout.proposalRevision - left.workout.proposalRevision
      || left.workout.pacerWorkoutId.localeCompare(right.workout.pacerWorkoutId))[0]?.workout ?? null;
}

function localToday(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch { return new Date().toISOString().slice(0, 10); }
}

/**
 * A future-workout-v1 proposal deliberately has no editorial distance field.
 * Reuse Coachat's estimate only when its saved session is the proposal's exact
 * source and names that same next workout; never borrow an older suggestion.
 */
function coachatDistanceForFutureWorkout(workout: FutureWorkoutProposal): number | null {
  const source = getStoredSessionBySourceActivityId(workout.sourceSession.sourceActivityId);
  if (!source
    || source.core.sessionDate !== workout.sourceSession.sessionDate
    || source.ai.nextRunTitle.trim() !== workout.title.trim()) return null;

  const distanceKm = source.ai.nextRunDistanceKm;
  return typeof distanceKm === 'number' && Number.isFinite(distanceKm) && distanceKm > 0
    ? roundOneDecimal(distanceKm)
    : null;
}

/**
 * Public Next Run is always a current, eligible planned workout. Completed-session
 * editorial advice is deliberately not a fallback: it can refer to a workout that
 * has since been skipped, cancelled, or superseded.
 */
function buildCurrentPublicNextRun(
  latestSession: StoredSession | null,
  workouts: ReturnType<typeof listStoredFutureWorkouts>,
  activities: SourceActivity[],
): SessionExportNextRun | null {
  if (!latestSession) return null;
  const timezone = workouts[0]?.workout.schedule.timezone ?? 'UTC';
  const workout = selectPublicNextWorkout(workouts, localToday(timezone), activities);
  if (!workout) return null;
  const durationMin = publicWorkoutDurationMinutes(workout);
  const pace = publicWorkoutPaceRange(workout);
  return {
    fromSessionId: latestSession.core.id,
    sessionDate: latestSession.core.sessionDate,
    title: workout.title,
    summary: `${workout.workoutType} planned next.`,
    type: workout.workoutType,
    durationMin,
    durationMax: durationMin,
    distanceKm: coachatDistanceForFutureWorkout(workout) ?? estimateFutureWorkoutDistanceKm(workout.blocks),
    paceMinSecPerKm: pace.min,
    paceMaxSecPerKm: pace.max,
    workout: { title: workout.title, type: workout.workoutType, blocks: formatFutureWorkoutStructure(workout.blocks) },
    updatedAt: workout.updatedAt,
  };
}

/** Rewrites only the public next-run snapshot; completed-session exports and historical metrics are untouched. */
export function refreshPublicNextRunSnapshot(expectedWorkoutId?: string): SessionExportNextRun {
  initSessionStore();
  const workouts = listStoredFutureWorkouts();
  const publishedSessions = listPublishedSessions();
  const latestSession = publishedSessions[0];
  if (!latestSession) throw new Error('A published completed session is required before refreshing the public Next Run.');
  const activities = readActivityBundle()?.activities ?? [];
  const timezone = workouts[0]?.workout.schedule.timezone ?? 'UTC';
  const workout = selectPublicNextWorkout(workouts, localToday(timezone), activities);
  if (!workout) throw new Error('No eligible approved and synchronized future workout is available for public Next Run.');
  if (expectedWorkoutId && workout.pacerWorkoutId !== expectedWorkoutId) throw new Error('Only the current eligible Next workout can be published.');
  const nextRun = buildCurrentPublicNextRun(latestSession, workouts, activities);
  if (!nextRun) throw new Error('No eligible approved and synchronized future workout is available for public Next Run.');
  writeJsonFile('next-run.json', nextRun);
  return nextRun;
}

function buildArchiveList(sessions: StoredSession[]): SessionExportArchiveList {
  const items: SessionExportArchiveItem[] = sessions.map((session) => ({
    sessionId: session.core.id,
    sessionDate: session.core.sessionDate,
    startDateLocal: session.core.startDateLocal,
    title: session.core.title,
    sport: session.core.sport,
    sessionType: normalizeSessionTypeAlias(session.manual.sessionType),
    distanceM: session.core.distanceM,
    movingTimeS: session.core.movingTimeS,
    paceSecPerKm: session.core.paceSecPerKm,
    signalTitle: session.ai.signalTitle || null,
    nextRunTitle: session.ai.nextRunTitle || null,
    updatedAt: session.core.updatedAt,
  }));

  return {
    count: items.length,
    sessions: items,
  };
}

function getLatestPublishedDate(): string | null {
  return listPublishedSessions()[0]?.core.sessionDate ?? null;
}

function writeJsonFile(fileName: string, payload: unknown): void {
  ensureDir(config.cmsExportDir);
  fs.writeFileSync(path.join(config.cmsExportDir, fileName), JSON.stringify(payload, null, 2));
}

function hasAiContent(ai: SessionAIInput): boolean {
  return Boolean(
    ai.signalTitle ||
    ai.signalParagraphs.length > 0 ||
    ai.carryForward ||
    ai.nextRunTitle ||
    ai.nextRunSummary ||
    ai.weekTitle ||
    ai.weekSummary,
  );
}

function sanitizeManualInput(
  input: SaveSessionInput['manual'],
  previousSleepScore: number | null = null,
): SessionManualInput {
  const includesSleepScore = Boolean(input) && Object.prototype.hasOwnProperty.call(input, 'sleepScore');
  return {
    sessionType: normalizeSessionTypeAlias(sanitizeText(input?.sessionType)) ?? '',
    legs: sanitizeText(input?.legs),
    // Sleep score is now sourced from Garmin (with Intervals fallback). Preserve
    // historical manual values when a newer UI no longer submits this field.
    sleepScore: includesSleepScore ? sanitizeOptionalNumber(input?.sleepScore) : previousSleepScore,
    restedness: sanitizeText(input?.restedness),
    extraNotes: sanitizeText(input?.extraNotes),
  };
}

function sanitizeFilesInput(input: SaveSessionInput['files']): SessionFilesInput {
  return {
    tcxFilename: sanitizeText(input?.tcxFilename),
    tcxAttached: Boolean(input?.tcxAttached),
    briefFilename: sanitizeText(input?.briefFilename),
  };
}

function sanitizeAiInput(input: SaveSessionInput['ai']): SessionAIInput {
  const nextRunWorkout = sanitizeNextRunWorkout(input?.nextRunWorkout);

  return {
    sourceActivityId: typeof input?.sourceActivityId === 'number' && Number.isInteger(input.sourceActivityId)
      ? input.sourceActivityId
      : null,
    sessionDate: sanitizeText(input?.sessionDate),
    signalTitle: sanitizeText(input?.signalTitle),
    signalParagraphs: sanitizeParagraphs(input?.signalParagraphs),
    carryForward: sanitizeText(input?.carryForward),
    nextRunTitle: sanitizeText(input?.nextRunTitle),
    nextRunSummary: compactNextRunSummary(sanitizeText(input?.nextRunSummary), nextRunWorkout),
    nextRunDurationMin: sanitizeOptionalNumber(input?.nextRunDurationMin),
    nextRunDurationMax: sanitizeOptionalNumber(input?.nextRunDurationMax),
    nextRunDistanceKm: sanitizeOptionalNumber(input?.nextRunDistanceKm),
    nextRunPaceMinSecPerKm: sanitizeOptionalNumber(input?.nextRunPaceMinSecPerKm),
    nextRunPaceMaxSecPerKm: sanitizeOptionalNumber(input?.nextRunPaceMaxSecPerKm),
    nextRunWorkout,
    weekTitle: sanitizeText(input?.weekTitle),
    weekSummary: compactWeekSummary(sanitizeText(input?.weekSummary)),
  };
}

async function resolveWeather(activity: SourceActivity, tempStream: number[] | null, existing: StoredSession | null) {
  const streamTemp = averageTemperature(tempStream);
  const historical = await fetchHistoricalWeather(activity);

  return {
    tempC: historical?.tempC ?? existing?.core.weatherTempC ?? streamTemp ?? null,
    condition: historical?.condition ?? existing?.core.weatherCondition ?? null,
    windKmh: historical?.windKmh ?? existing?.core.weatherWindKmh ?? null,
  };
}

function mapSourceLapsToRecords(laps: ReturnType<typeof getActivityLaps>): SessionLapRecord[] {
  return laps.map((lap, index) => ({
    id: null,
    lapIndex: typeof lap.lap_index === 'number' ? lap.lap_index : index + 1,
    distanceM: typeof lap.distance === 'number' ? roundOneDecimal(lap.distance) : null,
    durationS: typeof lap.moving_time === 'number' ? Math.round(lap.moving_time) : null,
    paceSecPerKm: typeof lap.average_speed === 'number' ? paceSecPerKmFromSpeed(lap.average_speed) : null,
    hrAvg: typeof lap.average_heartrate === 'number' ? Math.round(lap.average_heartrate) : null,
    lapSource: 'intervals',
  }));
}

function extractXmlNumber(source: string, tagName: string): number | null {
  const match = source.match(new RegExp(`<${tagName}[^>]*>\\s*([\\d.]+)\\s*</${tagName}>`, 'i'));
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseTcxLapsFromText(text: string): SessionLapRecord[] {
  const laps: SessionLapRecord[] = [];
  const lapMatches = text.matchAll(/<Lap\b[\s\S]*?<\/Lap>/gi);

  for (const match of lapMatches) {
    const lapXml = match[0];
    const distanceM = extractXmlNumber(lapXml, 'DistanceMeters');
    const durationS = extractXmlNumber(lapXml, 'TotalTimeSeconds');
    const averageHr = lapXml.match(/<AverageHeartRateBpm>\s*<Value>\s*([\d.]+)\s*<\/Value>\s*<\/AverageHeartRateBpm>/i);
    const hrAvg = averageHr ? Number(averageHr[1]) : null;
    const paceSecPerKm = distanceM && durationS && distanceM > 0
      ? Math.round((durationS / distanceM) * 1000)
      : null;

    if (!distanceM && !durationS && !paceSecPerKm && !hrAvg) {
      continue;
    }

    laps.push({
      id: null,
      lapIndex: laps.length + 1,
      distanceM: typeof distanceM === 'number' ? roundOneDecimal(distanceM) : null,
      durationS: typeof durationS === 'number' ? Math.round(durationS) : null,
      paceSecPerKm,
      hrAvg: typeof hrAvg === 'number' && Number.isFinite(hrAvg) ? Math.round(hrAvg) : null,
      lapSource: 'tcx',
    });
  }

  return laps;
}

function resolveTcxFilePath(fileName: string | null | undefined): string | null {
  const normalized = path.basename((fileName ?? '').trim());
  if (!normalized) return null;

  const candidates = [
    path.join(config.storageDir, 'files', 'tcx', normalized),
    path.join(config.storageDir, 'uploads', 'tcx', normalized),
    path.join(config.storageDir, 'tcx', normalized),
    path.join(config.storageDir, 'files', normalized),
    path.join(config.storageDir, 'uploads', normalized),
  ];

  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

function readTcxLaps(fileName: string | null | undefined): SessionLapRecord[] {
  const filePath = resolveTcxFilePath(fileName);
  if (!filePath) return [];

  try {
    return parseTcxLapsFromText(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return [];
  }
}

function readNumberStream(payload: SourceStreamPayload | null, key: string): number[] {
  const source = payload?.[key];

  if (Array.isArray(source)) {
    return source.filter((value): value is number => typeof value === 'number');
  }

  if (source && typeof source === 'object' && Array.isArray(source.data)) {
    return source.data.filter((value): value is number => typeof value === 'number');
  }

  return [];
}

function readBooleanStream(payload: SourceStreamPayload | null, key: string): boolean[] {
  const source = payload?.[key];

  if (Array.isArray(source)) {
    return source.filter((value): value is boolean => typeof value === 'boolean');
  }

  if (source && typeof source === 'object' && Array.isArray(source.data)) {
    return source.data.filter((value): value is boolean => typeof value === 'boolean');
  }

  return [];
}

function interpolateTimeAtDistance(distances: number[], times: number[], targetDistanceM: number): number | null {
  if (distances.length === 0 || times.length === 0) {
    return null;
  }

  if (targetDistanceM <= 0) {
    return 0;
  }

  if (targetDistanceM > distances[distances.length - 1]) {
    return null;
  }

  for (let index = 0; index < distances.length; index += 1) {
    const currentDistance = distances[index];
    const currentTime = times[index];

    if (currentDistance === targetDistanceM) {
      return currentTime;
    }

    if (currentDistance > targetDistanceM) {
      const previousDistance = index === 0 ? 0 : distances[index - 1];
      const previousTime = index === 0 ? 0 : times[index - 1];
      const distanceSpan = currentDistance - previousDistance;

      if (distanceSpan <= 0) {
        return currentTime;
      }

      const ratio = (targetDistanceM - previousDistance) / distanceSpan;
      return previousTime + ((currentTime - previousTime) * ratio);
    }
  }

  return times[times.length - 1] ?? null;
}

function averageHeartRateForRange(
  distances: number[],
  heartRates: number[],
  moving: boolean[],
  startDistanceM: number,
  endDistanceM: number
): number | null {
  const values: number[] = [];
  const sampleCount = Math.min(distances.length, heartRates.length);

  for (let index = 0; index < sampleCount; index += 1) {
    const distance = distances[index];

    if (distance <= startDistanceM || distance > endDistanceM) {
      continue;
    }

    if (moving.length > index && moving[index] === false) {
      continue;
    }

    values.push(heartRates[index]);
  }

  if (values.length === 0) {
    return null;
  }

  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function buildKilometerSplitsFromStreams(streamPayload: SourceStreamPayload | null): SessionLapRecord[] {
  const distances = readNumberStream(streamPayload, 'distance');
  const times = readNumberStream(streamPayload, 'time');
  const heartRates = readNumberStream(streamPayload, 'heartrate');
  const moving = readBooleanStream(streamPayload, 'moving');
  const sampleCount = Math.min(distances.length, times.length);

  if (sampleCount < 8) {
    return [];
  }

  const normalizedDistances = distances.slice(0, sampleCount);
  const normalizedTimes = times.slice(0, sampleCount);
  const totalDistanceM = normalizedDistances[sampleCount - 1];

  if (!Number.isFinite(totalDistanceM) || totalDistanceM < 800) {
    return [];
  }

  const boundaries = [0];
  for (let marker = 1000; marker < totalDistanceM; marker += 1000) {
    boundaries.push(marker);
  }
  boundaries.push(totalDistanceM);

  const laps: SessionLapRecord[] = [];

  for (let index = 1; index < boundaries.length; index += 1) {
    const startDistanceM = boundaries[index - 1];
    const endDistanceM = boundaries[index];
    const splitDistanceM = endDistanceM - startDistanceM;

    if (splitDistanceM < 100) {
      continue;
    }

    const startTime = interpolateTimeAtDistance(normalizedDistances, normalizedTimes, startDistanceM);
    const endTime = interpolateTimeAtDistance(normalizedDistances, normalizedTimes, endDistanceM);

    if (startTime === null || endTime === null || endTime <= startTime) {
      continue;
    }

    const durationS = Math.round(endTime - startTime);
    const paceSecPerKm = durationS > 0
      ? Math.round((durationS / splitDistanceM) * 1000)
      : null;

    laps.push({
      id: null,
      lapIndex: laps.length + 1,
      distanceM: roundOneDecimal(splitDistanceM),
      durationS,
      paceSecPerKm,
      hrAvg: averageHeartRateForRange(normalizedDistances, heartRates, moving, startDistanceM, endDistanceM),
      lapSource: 'intervals',
    });
  }

  return laps;
}

export function buildNormalizedLaps(input: {
  sourceLaps?: ReturnType<typeof getActivityLaps>;
  streamPayload?: SourceStreamPayload | null;
  existing?: StoredSession | null;
  tcxFilename?: string | null;
  tcxLaps?: SessionLapRecord[];
}): { laps: SessionLapRecord[]; lapSource: 'intervals' | 'tcx' | 'none' } {
  const kilometerSplits = buildKilometerSplitsFromStreams(input.streamPayload ?? null);

  if (kilometerSplits.length > 0) {
    return { laps: kilometerSplits, lapSource: 'intervals' };
  }

  if (input.sourceLaps && input.sourceLaps.length > 0) {
    return { laps: mapSourceLapsToRecords(input.sourceLaps), lapSource: 'intervals' };
  }

  const tcxLaps = input.tcxLaps ?? readTcxLaps(input.tcxFilename);
  if (tcxLaps.length > 0) {
    return {
      laps: tcxLaps.map((lap, index) => ({ ...lap, id: null, lapIndex: index + 1, lapSource: 'tcx' })),
      lapSource: 'tcx',
    };
  }

  if (input.existing?.laps.length) {
    const source = input.existing.laps[0]?.lapSource;
    return {
      laps: input.existing.laps,
      lapSource: source === 'intervals' || source === 'tcx' ? source : 'none',
    };
  }

  return { laps: [], lapSource: 'none' };
}

export async function getEditorBootstrap(sourceActivityId: number | null = null): Promise<EditorBootstrap> {
  initSessionStore();
  const bundle = readActivityBundle();
  if (!bundle) {
    return {
      recentRuns: [],
      selectedSession: null,
      latestPublishedAt: getLatestPublishedDate() ?? getLatestWeeklySnapshot()?.snapshotDate ?? null,
    };
  }

  const selectedSourceActivityId = selectDefaultSourceActivityId(bundle, sourceActivityId);
  const workouts = listStoredFutureWorkouts();
  const recentRuns = buildRecentRunOptions(bundle, workouts);

  return {
    recentRuns,
    selectedSession: selectedSourceActivityId === null ? null : await buildEditorSession(bundle, selectedSourceActivityId, workouts),
    latestPublishedAt: getLatestPublishedDate() ?? getLatestWeeklySnapshot()?.snapshotDate ?? null,
  };
}

export async function saveSession(input: SaveSessionInput, options: SaveSessionOptions): Promise<{
  session: StoredSession;
  bootstrap: EditorBootstrap;
  publishArtifacts: PublishArtifacts | null;
  publishStatus: PublishStatus | null;
}> {
  const bundle = readActivityBundle();
  if (!bundle) {
    throw new Error('Could not find activities.latest.json. Refresh training data first.');
  }

  const resolvedSource = await resolveSourceActivity(bundle, input.sourceActivityId);
  const activity = resolvedSource.activity;
  const sessionDate = (activity.start_date_local || activity.start_date).slice(0, 10);
  const ai = sanitizeAiInput(input.ai);
  if (hasAiContent(ai)) {
    validateSessionAiIdentity(ai, {
      sourceActivityId: input.sourceActivityId,
      sessionDate,
    });
  }
  initSessionStore();
  const workouts = listStoredFutureWorkouts();
  const matchedSession = findStoredSessionForActivity(activity);
  const existing = matchedSession.session && matchedSession.matchedBy === 'fingerprint'
    ? reassignSessionSourceActivityId(matchedSession.session.core.id, bundle.source, input.sourceActivityId)
    : matchedSession.session;
  const manual = sanitizeManualInput(input.manual, existing?.manual.sleepScore ?? null);
  const files = sanitizeFilesInput(input.files);
  const aiMetadata: SessionAIMetadata = {
    modelName: options.aiMetadata?.modelName ?? existing?.ai.modelName ?? null,
    promptVersion: options.aiMetadata?.promptVersion ?? existing?.ai.promptVersion ?? null,
    generatedAt: hasAiContent(ai)
      ? (options.aiMetadata?.generatedAt ?? new Date().toISOString())
      : null,
  };
  const weather = await resolveWeather(activity, resolvedSource.tempStream, existing);

  const normalizedLaps = buildNormalizedLaps({
    sourceLaps: resolvedSource.laps,
    streamPayload: resolvedSource.streamPayload,
    existing,
    tcxFilename: files.tcxFilename,
  });

  const savedSession = saveStoredSession({
    core: {
      sessionDate,
      startDateLocal: activity.start_date_local || activity.start_date || null,
      title: getCanonicalCompletedActivityTitle(activity, bundle.activities, workouts),
      sport: getActivityType(activity),
      source: bundle.source,
      sourceActivityId: input.sourceActivityId,
      distanceM: activity.distance > 0 ? roundOneDecimal(activity.distance) : null,
      movingTimeS: Math.round(activity.moving_time),
      elapsedTimeS: typeof activity.elapsed_time === 'number' ? Math.round(activity.elapsed_time) : null,
      paceSecPerKm: paceSecPerKmFromSpeed(activity.average_speed),
      hrAvg: typeof activity.average_heartrate === 'number' ? Math.round(activity.average_heartrate) : null,
      hrMax: typeof activity.max_heartrate === 'number' ? Math.round(activity.max_heartrate) : null,
      elevationM: activity.total_elevation_gain > 0 ? roundOneDecimal(activity.total_elevation_gain) : null,
      weatherTempC: weather.tempC,
      weatherCondition: weather.condition,
      weatherWindKmh: weather.windKmh,
      polyline: activity.map?.summary_polyline ?? existing?.core.polyline ?? null,
      city: existing?.core.city ?? activity.location_city ?? null,
    },
    manual,
    files,
    ai: {
      ...ai,
      ...aiMetadata,
    },
    laps: normalizedLaps.laps,
  });

  console.info('[Pacer service] Session persisted', {
    sourceActivityId: input.sourceActivityId,
    sessionId: savedSession.core.id,
    publishRequested: options.publish,
    aiSignalTitle: ai.signalTitle,
    aiSignalParagraphCount: ai.signalParagraphs.length,
    aiWeekTitle: ai.weekTitle,
  });

  const session = options.publish
    ? markSessionPublished(savedSession.core.id)
    : savedSession;
  const publishArtifacts = options.publish ? publishSnapshots() : null;
  const publishStatus = options.publish ? await deployRunSite() : null;

  if (publishStatus) {
    recordSessionPublishAttempt(session.core.id, publishStatus.ok, publishStatus.message);
    if (publishStatus.ok) {
      console.info('[Pacer service] Publish hook succeeded', {
        sessionId: session.core.id,
        sourceActivityId: input.sourceActivityId,
        message: publishStatus.message,
        logFile: publishStatus.logFile,
        deployTarget: publishStatus.deployTarget,
        expectedSessionPath: publishStatus.expectedSessionPath,
        publicUrl: publishStatus.publicUrl,
      });
    } else {
      console.error('[Pacer service] Publish hook failed', {
        sessionId: session.core.id,
        sourceActivityId: input.sourceActivityId,
        message: publishStatus.message,
        exitCode: publishStatus.exitCode,
        signal: publishStatus.signal,
        timedOut: publishStatus.timedOut,
        locked: publishStatus.locked,
        logFile: publishStatus.logFile,
        deployTarget: publishStatus.deployTarget,
        verifyOk: publishStatus.verifyOk,
        originVerified: publishStatus.originVerified,
        publicVerified: publishStatus.publicVerified,
        originInconclusive: publishStatus.originInconclusive,
        expectedSessionPath: publishStatus.expectedSessionPath,
        publicUrl: publishStatus.publicUrl,
        outputTail: publishStatus.outputTail,
      });
    }
  }

  return {
    session,
    bootstrap: await getEditorBootstrap(input.sourceActivityId),
    publishArtifacts,
    publishStatus,
  };
}

export function publishSnapshots(): PublishArtifacts {
  initSessionStore();
  const publishedSessions = listPublishedSessions();
  const activityBundle = readActivityBundle();
  const latestSession = publishedSessions[0] ?? null;
  const findSourceActivity = (session: StoredSession): SourceActivity | null => {
    return activityBundle ? findActivityById(activityBundle, session.core.sourceActivityId) : null;
  };
  const publishedSessionExports = publishedSessions.map((session) => buildLatestExport(session, findSourceActivity(session)));
  const latestExport = latestSession ? buildLatestExport(latestSession, findSourceActivity(latestSession)) : null;
  const nextRunExport = buildCurrentPublicNextRun(latestSession, listStoredFutureWorkouts(), activityBundle?.activities ?? []);
  const snapshotDraft = buildWeeklySnapshotFromSessions(publishedSessions);
  const weeklySummary = snapshotDraft ? upsertWeeklySnapshot(snapshotDraft) : null;
  const archiveList = buildArchiveList(publishedSessions.slice(1));
  const activityContext = buildActivityContextExport(activityBundle);
  const activityLog = buildActivityLogExport(activityBundle);
  const generatedAt = new Date().toISOString();

  writeJsonFile('latest-session.json', latestExport);
  writeJsonFile('published-sessions.json', publishedSessionExports);
  writeJsonFile('next-run.json', nextRunExport);
  writeJsonFile('weekly-summary.json', weeklySummary);
  writeJsonFile('archive-list.json', archiveList);
  writeJsonFile('activity-context.json', activityContext);
  writeJsonFile('activity-log.json', activityLog);

  return {
    latestSession: latestExport,
    publishedSessions: publishedSessionExports,
    nextRun: nextRunExport,
    weeklySummary,
    archiveList,
    activityContext,
    activityLog,
    generatedAt,
  };
}

const INITIAL_SEEDS: Array<{
  sourceActivityId: number;
  manual: SessionManualInput;
  files: SessionFilesInput;
  ai: SessionAIInput;
  metadata: SessionAIMetadata;
}> = [
  {
    sourceActivityId: 17694891984,
    manual: {
      sessionType: 'Tempo Session',
      legs: 'Normal',
      sleepScore: 82,
      restedness: '4 - Good',
      extraNotes: 'Controlled effort with a sharper final kilometer.',
    },
    files: {
      tcxFilename: '',
      tcxAttached: false,
      briefFilename: '2026-03-12-session-brief.txt',
    },
    ai: {
      sourceActivityId: 17694891984,
      sessionDate: '2026-03-12',
      signalTitle: 'Solid aerobic signal',
      signalParagraphs: [
        'The session stayed honest from the first kilometer and never drifted into panic pacing. That usually points to aerobic work landing in the right place.',
        'The closing part looked stronger than the opening part, which is exactly the kind of control worth protecting for the rest of the week.',
      ],
      carryForward: 'Keep the week calm and progressive.',
      nextRunTitle: 'Easy reset run',
      nextRunSummary: 'Keep the effort quiet, restore rhythm, and arrive fresh for the next quality day.',
      nextRunDurationMin: 40,
      nextRunDurationMax: 45,
      nextRunDistanceKm: null,
      nextRunPaceMinSecPerKm: 400,
      nextRunPaceMaxSecPerKm: 425,
      nextRunWorkout: null,
      weekTitle: 'Steady base',
      weekSummary: 'Enough volume to move the week forward without turning it into a spreadsheet contest.',
    },
    metadata: {
      modelName: 'manual-seed',
      promptVersion: 'session-ai-v1',
      generatedAt: '2026-03-17T00:00:00.000Z',
    },
  },
  {
    sourceActivityId: 17751752060,
    manual: {
      sessionType: 'Easy Run',
      legs: 'Normal',
      sleepScore: 76,
      restedness: '3 - Normal',
      extraNotes: 'Felt mostly controlled, but heart rate ran a bit higher than a pure reset day.',
    },
    files: {
      tcxFilename: '',
      tcxAttached: false,
      briefFilename: '2026-03-17-session-brief.txt',
    },
    ai: {
      sourceActivityId: 17751752060,
      sessionDate: '2026-03-17',
      signalTitle: 'Not a pure easy run',
      signalParagraphs: [
        'The pace stayed manageable, but the internal cost drifted above what a fully easy day would usually ask for. That does not make it a bad run, but it changes how the next step should be framed.',
        'Treat it as useful aerobic work with a little extra load rather than as a free recovery slot.',
      ],
      carryForward: 'Let the next run absorb the effort instead of stacking more intensity on top of it.',
      nextRunTitle: 'Short recovery shuffle',
      nextRunSummary: 'Run by feel, keep the stride light, and let the heart rate settle lower than today.',
      nextRunDurationMin: 30,
      nextRunDurationMax: 40,
      nextRunDistanceKm: null,
      nextRunPaceMinSecPerKm: 410,
      nextRunPaceMaxSecPerKm: 440,
      nextRunWorkout: null,
      weekTitle: 'Aerobic control first',
      weekSummary: 'The week is moving forward, but the easiest days still need to look easy enough to protect the bigger sessions.',
    },
    metadata: {
      modelName: 'manual-seed',
      promptVersion: 'session-ai-v1',
      generatedAt: '2026-03-17T00:00:00.000Z',
    },
  },
];

export async function seedInitialSessions(): Promise<{ inserted: number; skipped: number; publishArtifacts: PublishArtifacts }> {
  initSessionStore();

  let inserted = 0;
  let skipped = 0;

  for (const seed of INITIAL_SEEDS) {
    if (getStoredSessionBySourceActivityId(seed.sourceActivityId)) {
      skipped += 1;
      continue;
    }

    const result = await saveSession({
      sourceActivityId: seed.sourceActivityId,
      manual: seed.manual,
      files: seed.files,
      ai: seed.ai,
    }, {
      publish: false,
      aiMetadata: seed.metadata,
    });

    markSessionPublished(result.session.core.id, seed.metadata.generatedAt ?? undefined);

    inserted += 1;
  }

  return {
    inserted,
    skipped,
    publishArtifacts: publishSnapshots(),
  };
}
