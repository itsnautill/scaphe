export type ViewName = 'today' | 'week' | 'tasks' | 'focus' | 'settings';
/** Views that Scaphe can open at cold start. Settings is never one of them. */
export type StartView = 'week' | 'today' | 'tasks' | 'focus';
export type TimetableView = 'week' | 'day' | 'twoweek' | 'month';
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type Section = 'morning' | 'afternoon' | 'evening';
export type WeekType = 'all' | 'A' | 'B';
export type ThemeMode = 'system' | 'light' | 'dark';
export type Lang = 'en' | 'vi';
export type ToggleMode = 'system' | 'on' | 'off';
export type Priority = 'low' | 'medium' | 'high';
export type RepeatMode = 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
export type ChangeType = 'cancel' | 'room' | 'substitute' | 'move' | 'swap' | 'extra' | 'extend';
export type TimerPhase = 'focus' | 'break' | 'longBreak';
export type TimerStatus = 'idle' | 'running' | 'paused';
export type SettingsTab = 'schedule' | 'subjects' | 'planner' | 'appearance' | 'reminders' | 'focus' | 'general' | 'performance' | 'aiImport' | 'data';

export interface Period {
  id: string;
  start: string;
  end: string;
  label: string;
}

export interface BellSchedule {
  id: string;
  name: string;
  periods: Period[];
}

export interface Term {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  weekMode: 'every' | 'ab';
  abStart: 'A' | 'B';
  archived: boolean;
}

export interface SubjectLink {
  id: string;
  label: string;
  url: string;
}

export interface Subject {
  id: string;
  name: string;
  shortName: string;
  color: string;
  icon: string;
  teacher: string;
  room: string;
  notes: string;
  links: SubjectLink[];
  bring: string[];
  reminderMinutes: number | null;
}

export interface ClassSlot {
  id: string;
  termId: string;
  subjectId: string;
  day: Weekday;
  periodIndex: number;
  span: number;
  weekType: WeekType;
  startDate?: string;
  endDate?: string;
  roomOverride?: string;
  teacherOverride?: string;
}

export interface CalendarChange {
  id: string;
  type: ChangeType;
  date: string;
  slotId?: string;
  subjectId?: string;
  periodIndex?: number;
  span?: number;
  toDate?: string;
  toPeriodIndex?: number;
  swapDate?: string;
  swapSlotId?: string;
  room?: string;
  teacher?: string;
  note?: string;
  createdAt: number;
}

export interface Holiday {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  noReminders: boolean;
}

export interface Exam {
  id: string;
  title: string;
  subjectId: string;
  date: string;
  time: string;
  room: string;
  notes: string;
}

export interface LessonNote {
  id: string;
  date: string;
  slotId?: string;
  subjectId: string;
  text: string;
}

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

export interface Task {
  id: string;
  title: string;
  subjectId: string;
  dueDate: string;
  dueTime: string;
  priority: Priority;
  estimateMinutes: number;
  subtasks: Subtask[];
  done: boolean;
  completedAt?: string;
  repeat: RepeatMode;
  remindMinutes: number | null;
  scheduledDate: string | null;
  scheduledStart: string | null;
  scheduledMinutes: number | null;
  spentMinutes: number;
  notes: string;
  createdAt: number;
}

export interface TimerPreset {
  id: string;
  name: string;
  focusMin: number;
  breakMin: number;
  longBreakMin: number;
  longBreakEvery: number;
}

export interface TimerRuntime {
  presetId: string;
  phase: TimerPhase;
  status: TimerStatus;
  durationSec: number;
  remainingSec: number;
  endsAt: number | null;
  round: number;
  taskId: string | null;
  lastFinishedAt: number | null;
}

export interface MotivationLine {
  id: string;
  text: string;
  enabled: boolean;
}

export interface Motivation {
  focus: MotivationLine[];
  break: MotivationLine[];
  finished: MotivationLine[];
}

export interface StudySession {
  id: string;
  date: string;
  minutes: number;
  subjectId: string;
  taskId: string | null;
}

export interface Settings {
  language: Lang;
  accentHue: number;
  theme: ThemeMode;
  reduceTransparency: ToggleMode;
  reduceMotion: ToggleMode;
  density: 'comfortable' | 'compact';
  zoom: number;
  showWeekends: boolean;
  hideEmptyPeriods: boolean;
  defaultScheduleId: string;
  remindersEnabled: boolean;
  reminderLeadMinutes: number;
  quietEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  keepInTray: boolean;
  startOnLogin: boolean;
  quickAddHotkey: string;
  motivationIntervalMinutes: number;
  defaultView: TimetableView;
  /** Page that opens on cold start. Never Settings. */
  startView: StartView;
  /** Minutes minimized to the tray before the WebView is destroyed. 0 means never. */
  webViewIdleTimeoutMin: number;
  /** OpenAI-compatible base URL used only for AI timetable import. */
  aiBaseUrl: string;
  /** Model name used only for AI timetable import. */
  aiModel: string;
}

/** UI state that survives WebView destruction and app restarts. */
export interface UiState {
  view: ViewName;
  previousView: ViewName;
  timetableView: TimetableView;
  selectedDate: string;
  settingsTab: SettingsTab;
  panel: PanelState;
}

export interface ScheduleAssignments {
  weekdays: Record<string, string>;
  dates: Record<string, string>;
}

export interface AppState {
  version: 1;
  setupComplete: boolean;
  activeTermId: string;
  terms: Term[];
  bellSchedules: BellSchedule[];
  scheduleAssignments: ScheduleAssignments;
  subjects: Subject[];
  slots: ClassSlot[];
  changes: CalendarChange[];
  holidays: Holiday[];
  exams: Exam[];
  lessonNotes: LessonNote[];
  tasks: Task[];
  timerPresets: TimerPreset[];
  timer: TimerRuntime;
  motivation: Motivation;
  sessions: StudySession[];
  settings: Settings;
  mutedDate: string | null;
  ui: UiState;
  revision: number;
}

/** A class as it actually happens on one date, after changes and holidays. */
export interface Occurrence {
  key: string;
  date: string;
  day: Weekday;
  periodIndex: number;
  span: number;
  subjectId: string;
  room: string;
  teacher: string;
  slotId?: string;
  changeId?: string;
  changeType?: ChangeType;
  /** All one-off changes that touched this class. */
  changes: CalendarChange[];
  source: 'base' | 'extra' | 'override';
  canceled: boolean;
  paused: boolean;
  relocatedFrom?: { date: string; periodIndex: number };
  originKey?: string;
}

export interface PeriodSlotRef {
  date: string;
  periodIndex: number;
}

export interface CellRef extends PeriodSlotRef {
  day: Weekday;
}

export interface Selection {
  anchor: CellRef;
  focus: CellRef;
}

export type PanelState =
  | { type: 'class'; occurrenceKey: string }
  | { type: 'task'; taskId: string }
  | { type: 'subject'; subjectId?: string }
  | null;

export type OverlayKind = 'dialog' | 'menu' | null;

export interface ContextMenuState {
  x: number;
  y: number;
  cell: CellRef;
  occurrenceKey?: string;
}

export interface FreeSlot {
  date: string;
  start: string;
  end: string;
  minutes: number;
}

export interface SearchResult {
  id: string;
  kind: 'class' | 'task' | 'exam';
  title: string;
  detail: string;
  date?: string;
  periodIndex?: number;
  taskId?: string;
  subjectId?: string;
}
