export interface SessionManualInput {
  sessionType: string;
  legs: string;
  sleepScore: number | null;
  restedness: string;
  extraNotes: string;
}

export interface SessionFilesInput {
  tcxFilename: string;
  tcxAttached: boolean;
  briefFilename: string;
}

export interface SessionAIInput {
  sourceActivityId: number | null;
  sessionDate: string;
  signalTitle: string;
  signalParagraphs: string[];
  carryForward: string;
  nextRunTitle: string;
  nextRunSummary: string;
  nextRunDurationMin: number | null;
  nextRunDurationMax: number | null;
  nextRunDistanceKm: number | null;
  nextRunPaceMinSecPerKm: number | null;
  nextRunPaceMaxSecPerKm: number | null;
  nextRunWorkout: SessionNextRunWorkout | null;
  weekTitle: string;
  weekSummary: string;
}

export interface SessionNextRunWorkout {
  title?: string;
  type: string;
  blocks: string[];
}

export interface SessionAIMetadata {
  modelName: string | null;
  promptVersion: string | null;
  generatedAt: string | null;
}

export interface SessionLapRecord {
  id: number | null;
  lapIndex: number;
  distanceM: number | null;
  durationS: number | null;
  paceSecPerKm: number | null;
  hrAvg: number | null;
  lapSource?: 'intervals' | 'tcx' | 'none';
}

export interface SessionCoreRecord {
  id: number;
  sessionDate: string;
  startDateLocal: string | null;
  title: string;
  sport: string;
  source: string;
  sourceActivityId: number;
  distanceM: number | null;
  movingTimeS: number | null;
  elapsedTimeS: number | null;
  paceSecPerKm: number | null;
  hrAvg: number | null;
  hrMax: number | null;
  elevationM: number | null;
  weatherTempC: number | null;
  weatherCondition: string | null;
  weatherWindKmh: number | null;
  polyline: string | null;
  city: string | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  publicationSlug?: string | null;
}

export interface StoredSession {
  core: SessionCoreRecord;
  laps: SessionLapRecord[];
  manual: SessionManualInput;
  files: SessionFilesInput;
  ai: SessionAIInput & SessionAIMetadata;
}

export interface StoredSessionSummary {
  sessionId: number;
  sourceActivityId: number;
  sessionDate: string;
  title: string;
  sport: string;
  distanceM: number | null;
  updatedAt: string;
  publishedAt: string | null;
  signalTitle: string | null;
}

export interface RecentRunOption {
  sourceActivityId: number;
  sessionDate: string;
  title: string;
  rawActivityName: string | null;
  displayActivityName: string | null;
  workoutCode: string | null;
  sessionTypeSuggestion: string | null;
  distanceKm: number | null;
  movingTimeLabel: string;
  savedSessionId: number | null;
  savedSessionMatchedBy: 'id' | 'fingerprint' | null;
  savedSignalTitle: string | null;
}

export interface SessionSourceSummary {
  sourceActivityId: number;
  sessionDate: string;
  title: string;
  rawActivityName: string | null;
  displayActivityName: string | null;
  workoutCode: string | null;
  sessionTypeSuggestion: string | null;
  sport: string;
  source: string;
  distanceKm: number | null;
  movingTimeLabel: string;
  elapsedTimeLabel: string | null;
  paceLabel: string | null;
  hrLine: string | null;
  elevationLabel: string | null;
  weatherLine: string | null;
  city: string | null;
}

/** `published` means the last deploy was verified on the public site (or predates attempt tracking). */
export interface SessionPublication {
  state: 'draft' | 'published' | 'failed';
  publishedAt: string | null;
  attemptedAt: string | null;
  message: string | null;
}

export interface EditorSession {
  selectedSourceActivityId: number;
  publication: SessionPublication;
  savedSessionId: number | null;
  source: SessionSourceSummary;
  manual: SessionManualInput;
  files: SessionFilesInput;
  ai: SessionAIInput;
  laps: SessionLapRecord[];
  lapSource: 'intervals' | 'tcx' | 'none';
  intervalsSegments: import('./source').SourceActivitySegment[];
  garminDeviceLaps: import('./source').SourceGarminDeviceLap[];
  wellness: import('./source').SourceWellnessContext | null;
  updatedAt: string | null;
}

export interface EditorBootstrap {
  recentRuns: RecentRunOption[];
  selectedSession: EditorSession | null;
  latestPublishedAt: string | null;
}

export interface SaveSessionInput {
  sourceActivityId: number;
  manual: Omit<SessionManualInput, 'sleepScore'> & { sleepScore?: number | null };
  files: SessionFilesInput;
  ai: SessionAIInput;
}

export interface SaveSessionOptions {
  publish: boolean;
  aiMetadata?: Partial<SessionAIMetadata>;
}

export interface SessionExportLatest {
  sessionId: number;
  sourceActivityId: number;
  sessionDate: string;
  startDateLocal: string | null;
  title: string;
  publicationSlug?: string | null;
  rawActivityName?: string | null;
  displayActivityName?: string | null;
  workoutCode?: string | null;
  sessionTypeSuggestion?: string | null;
  sport: string;
  distanceM: number | null;
  movingTimeS: number | null;
  elapsedTimeS: number | null;
  paceSecPerKm: number | null;
  hrAvg: number | null;
  hrMax: number | null;
  elevationM: number | null;
  weatherTempC: number | null;
  weatherCondition: string | null;
  weatherWindKmh: number | null;
  city: string | null;
  startLat: number | null;
  startLon: number | null;
  routeSvgPoints: string | null;
  manual: SessionManualInput;
  files: SessionFilesInput;
  ai: SessionAIInput;
  laps: SessionLapRecord[];
  updatedAt: string;
}

export interface SessionExportNextRun {
  fromSessionId: number;
  sessionDate: string;
  title: string;
  summary: string;
  type?: string | null;
  durationMin: number | null;
  durationMax: number | null;
  distanceKm: number | null;
  paceMinSecPerKm: number | null;
  paceMaxSecPerKm: number | null;
  workout?: SessionNextRunWorkout;
  updatedAt: string;
}

export interface WeeklyBar {
  date: string;
  label: string;
  distanceKm: number;
}

export interface WeeklySnapshotRecord {
  id: number;
  snapshotDate: string;
  windowStart: string;
  windowEnd: string;
  totalKm: number;
  totalRuns: number;
  totalTimeS: number;
  title: string | null;
  summary: string | null;
  bars: WeeklyBar[];
}

export interface SessionExportArchiveItem {
  sessionId: number;
  sessionDate: string;
  startDateLocal: string | null;
  title: string;
  sport: string;
  sessionType: string | null;
  distanceM: number | null;
  movingTimeS: number | null;
  paceSecPerKm: number | null;
  signalTitle: string | null;
  nextRunTitle: string | null;
  updatedAt: string;
}

export interface SessionExportArchiveList {
  count: number;
  sessions: SessionExportArchiveItem[];
}

export interface ActivityContextMetric {
  label: 'duration' | 'avgHr' | 'maxHr' | 'distance' | 'movingTime';
  value: number | null;
}

export interface ActivityContextItem {
  sourceActivityId: number | null;
  title: string;
  sport: string;
  startDateLocal: string;
  metrics: ActivityContextMetric[];
}

export interface ActivityContextExport {
  generatedAt: string;
  latestTraining: ActivityContextItem | null;
  latestRide: ActivityContextItem | null;
}

export interface ActivityLogItem {
  id: number | null;
  source: 'intervals';
  sourceActivityId?: number | null;
  originalActivityId?: string | null;
  rawActivityName?: string | null;
  displayActivityName?: string | null;
  workoutCode?: string | null;
  sessionTypeSuggestion?: string | null;
  title: string;
  type: string;
  sportType: string | null;
  startDate: string;
  startDateLocal: string | null;
  distanceM: number | null;
  movingTimeS: number | null;
  elapsedTimeS: number | null;
  averageHeartrate: number | null;
  maxHeartrate: number | null;
  calories: number | null;
  elevationGainM: number | null;
  paceSecPerKm: number | null;
  averageSpeedMps: number | null;
  averageCadence: number | null;
  trainingLoad: number | null;
  deviceName: string | null;
  routeSvgPoints: string | null;
  sourceActivityUrl: string | null;
}

export interface ActivityLogExport {
  generatedAt: string;
  count: number;
  activities: ActivityLogItem[];
}

export interface PublishArtifacts {
  latestSession: SessionExportLatest | null;
  publishedSessions: SessionExportLatest[];
  nextRun: SessionExportNextRun | null;
  weeklySummary: WeeklySnapshotRecord | null;
  archiveList: SessionExportArchiveList;
  activityContext: ActivityContextExport;
  activityLog: ActivityLogExport;
  generatedAt: string;
}

export interface PublishStatus {
  ok: boolean;
  snapshotsOk: boolean;
  buildOk: boolean;
  deployOk: boolean;
  verifyOk: boolean;
  originVerified: boolean;
  publicVerified: boolean;
  originInconclusive: boolean;
  timedOut: boolean;
  locked: boolean;
  exitCode: number | null;
  signal: string | null;
  logFile: string | null;
  deployTarget: string | null;
  expectedSessionPath: string | null;
  publicUrl: string | null;
  message: string;
  outputTail: string[];
}
