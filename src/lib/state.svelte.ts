import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  DAY_NAMES, addDays, addMonths, clamp, dateTimeMs, diffDays, fmtDuration, fmtShortDate, isoFromMs,
  minToTime, parseISO, startOfWeek, timeToMin, todayISO, uid, weekDates, weekdayOf
} from './date';
import { isTauri } from './platform';
import { t } from './i18n';
import { applyTimetableImport, type TimetableImportDraft } from './timetable-import';
import {
  SUBJECT_COLORS, createEmptyState, createSampleState, defaultBellSchedules, defaultMotivation, defaultSettings,
  defaultTimerPresets, finalizeSampleState, isTemplateState, makePeriods
} from './sample';
import {
  activeOccurrences, activeTerm, getOccurrences, getPeriodsForDate,
  getScheduleForDate, nextClassDateForSubject, nextClassStartAfter, scheduleTaskAt,
  suggestFreeSlots, termWeekStart, weekTypeForDate
} from './timetable';
import type {
  AppState, BellSchedule, CalendarChange, CellRef, ClassSlot, ContextMenuState, Exam, Holiday,
  Lang, LessonNote, Motivation, MotivationLine, Occurrence, PanelState, Period,
  ScheduleAssignments, SearchResult, Selection, Settings, SettingsTab, StartView, Subject, Task, Term,
  TimerPhase, TimerPreset, TimerRuntime, TimetableView, UiState, ViewName, Weekday
} from './types';

export type { SettingsTab } from './types';

export type Scope = 'date' | 'from' | 'all';
export type SavedState = 'loading' | 'saving' | 'saved' | 'error';
export type ModalKind = 'backup' | 'motivation' | 'import' | 'aiImport' | 'shortcuts' | 'pack' | null;

export const IDLE_TIMEOUT_OPTIONS = [1, 2, 5, 10, 15, 0] as const;

/** Only the options offered in Settings are valid; 0 means Never. */
export function normalizeIdleTimeout(value: unknown): number {
  const n = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return n === 0 || n === 1 || n === 2 || n === 5 || n === 10 || n === 15 ? n : 5;
}

const VIEW_NAMES: ViewName[] = ['today', 'week', 'tasks', 'focus', 'settings'];
const START_VIEWS: StartView[] = ['week', 'today', 'tasks', 'focus'];
const TIMETABLE_VIEWS: TimetableView[] = ['week', 'day', 'twoweek', 'month'];
const SETTINGS_TABS: SettingsTab[] = ['schedule', 'subjects', 'planner', 'appearance', 'reminders', 'focus', 'general', 'performance', 'aiImport', 'data'];

function normalizePanel(raw: any): PanelState {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.type === 'class' && typeof raw.occurrenceKey === 'string') return { type: 'class', occurrenceKey: raw.occurrenceKey };
  if (raw.type === 'task' && typeof raw.taskId === 'string') return { type: 'task', taskId: raw.taskId };
  if (raw.type === 'subject' && (raw.subjectId === undefined || typeof raw.subjectId === 'string')) {
    return raw.subjectId ? { type: 'subject', subjectId: raw.subjectId } : { type: 'subject' };
  }
  return null;
}

export function normalizeUiState(raw: unknown, defaultTimetable: TimetableView, today = todayISO()): UiState {
  const source = raw && typeof raw === 'object' ? raw as Record<string, any> : {};
  const view = VIEW_NAMES.includes(source.view) ? source.view as ViewName : 'week';
  const previousView = VIEW_NAMES.includes(source.previousView) ? source.previousView as ViewName : 'today';
  const timetableView = TIMETABLE_VIEWS.includes(source.timetableView)
    ? source.timetableView as TimetableView
    : (TIMETABLE_VIEWS.includes(defaultTimetable) ? defaultTimetable : 'week');
  const selectedDate = typeof source.selectedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(source.selectedDate)
    ? source.selectedDate
    : today;
  const requestedSettingsTab = source.settingsTab === 'preferences' ? 'general' : source.settingsTab;
  const settingsTab = SETTINGS_TABS.includes(requestedSettingsTab) ? requestedSettingsTab as SettingsTab : 'schedule';
  return { view, previousView, timetableView, selectedDate, settingsTab, panel: normalizePanel(source.panel) };
}

export interface ScopeRequest {
  title: string;
  detail: string;
  apply: (scope: Scope) => void;
}

export interface TimerConflict {
  className: string;
  room: string;
  startAt: number;
  endAt: number;
  shortenSec: number;
}

export interface ToastState {
  id: number;
  text: string;
  actionLabel?: string;
  action?: () => void;
}

export interface SystemPreferences {
  dark: boolean;
  transparency: boolean;
  reduceMotion: boolean;
  windows11: boolean;
  build: string;
}

export interface BackupInfo {
  id: number;
  createdAt: string;
  day: string;
  kind: string;
  size: number;
}

interface LocalBackup extends BackupInfo {
  json: string;
}

export interface ClipboardEntry {
  dayOffset: number;
  periodOffset: number;
  span: number;
  subjectId: string;
  room: string;
  teacher: string;
}

export interface QuickAddState {
  mode: 'task' | 'class' | 'extra';
  date?: string;
  periodIndex?: number;
  span?: number;
}

const LOCAL_KEY = 'scaphe.state.v1';
const BACKUP_KEY = 'scaphe.backups.v1';
const MAX_HISTORY = 60;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function nextRepeatDate(date: string, repeat: Task['repeat']): string {
  if (repeat === 'daily') return addDays(date, 1);
  if (repeat === 'weekly') return addDays(date, 7);
  if (repeat === 'weekdays') {
    let d = addDays(date, 1);
    while (weekdayOf(d) > 5) d = addDays(d, 1);
    return d;
  }
  if (repeat === 'monthly') {
    const d = parseISO(date);
    const day = d.getDate();
    const next = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    const last = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
    next.setDate(Math.min(day, last));
    return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
  }
  return date;
}

/** Fill in fields that may be missing from an older or imported save file. */
export function hydrateState(input: unknown): AppState {
  const base = createEmptyState();
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, any>;
  const state: AppState = { ...base, ...raw } as AppState;
  state.version = 1;
  state.setupComplete = raw.setupComplete === true;
  state.settings = { ...base.settings, ...(raw.settings && typeof raw.settings === 'object' ? raw.settings : {}) };
  state.settings.language = state.settings.language === 'vi' ? 'vi' : 'en';
  if (!START_VIEWS.includes(state.settings.startView)) state.settings.startView = 'week';
  {
    const hue = Number(state.settings.accentHue);
    state.settings.accentHue = Number.isFinite(hue) ? ((Math.round(hue) % 360) + 360) % 360 : 305;
  }
  state.scheduleAssignments = {
    weekdays: { ...(raw.scheduleAssignments?.weekdays ?? {}) },
    dates: { ...(raw.scheduleAssignments?.dates ?? {}) }
  };
  state.terms = Array.isArray(raw.terms) && raw.terms.length
    ? raw.terms.map((t: any) => ({
        id: String(t.id ?? uid('term')), name: String(t.name ?? 'Term'),
        startDate: t.startDate ?? base.terms[0].startDate, endDate: t.endDate ?? base.terms[0].endDate,
        weekMode: t.weekMode === 'ab' ? 'ab' : 'every', abStart: t.abStart === 'B' ? 'B' : 'A',
        archived: t.archived === true
      }))
    : base.terms;

  state.bellSchedules = Array.isArray(raw.bellSchedules) && raw.bellSchedules.length
    ? raw.bellSchedules.map((sc: any, i: number) => ({
        id: String(sc.id ?? `sched-${i}`), name: String(sc.name ?? `Schedule ${i + 1}`),
        periods: Array.isArray(sc.periods) ? sc.periods.map((p: any, pi: number) => ({
          id: String(p.id ?? `per-${i}-${pi}`), start: p.start ?? '08:00', end: p.end ?? '08:45', label: p.label ?? `P${pi + 1}`
        })) : []
      }))
    : defaultBellSchedules();

  state.subjects = (Array.isArray(raw.subjects) ? raw.subjects : []).map((s: any, i: number) => ({
    id: String(s.id ?? uid('subj')), name: String(s.name ?? 'Subject'), shortName: String(s.shortName ?? s.name ?? 'Subject'),
    color: s.color ?? SUBJECT_COLORS[i % SUBJECT_COLORS.length].hex, icon: s.icon ?? 'book',
    teacher: String(s.teacher ?? ''), room: String(s.room ?? ''), notes: String(s.notes ?? ''),
    links: Array.isArray(s.links) ? s.links.map((l: any) => ({ id: String(l.id ?? uid('link')), label: String(l.label ?? ''), url: String(l.url ?? '') })) : [],
    bring: Array.isArray(s.bring) ? s.bring.map(String) : [],
    reminderMinutes: typeof s.reminderMinutes === 'number' && Number.isFinite(s.reminderMinutes) ? s.reminderMinutes : null
  }));

  if (!state.terms.some((t) => t.id === state.activeTermId)) state.activeTermId = state.terms[0].id;
  const termIds = new Set(state.terms.map((t) => t.id));
  state.slots = (Array.isArray(raw.slots) ? raw.slots : []).filter((sl: any) => termIds.has(sl.termId)).map((sl: any) => ({
    id: String(sl.id ?? uid('slot')), termId: sl.termId, subjectId: String(sl.subjectId ?? ''),
    day: clamp(Number(sl.day) || 1, 1, 7) as Weekday, periodIndex: Math.max(0, Number(sl.periodIndex) || 0),
    span: clamp(Number(sl.span) || 1, 1, 6), weekType: sl.weekType === 'A' || sl.weekType === 'B' ? sl.weekType : 'all',
    ...(sl.startDate ? { startDate: sl.startDate } : {}), ...(sl.endDate ? { endDate: sl.endDate } : {}),
    ...(sl.roomOverride ? { roomOverride: String(sl.roomOverride) } : {}),
    ...(sl.teacherOverride ? { teacherOverride: String(sl.teacherOverride) } : {})
  }));
  state.changes = Array.isArray(raw.changes) ? raw.changes : [];
  state.holidays = Array.isArray(raw.holidays) ? raw.holidays : [];
  state.exams = Array.isArray(raw.exams) ? raw.exams : [];
  state.lessonNotes = Array.isArray(raw.lessonNotes) ? raw.lessonNotes : [];
  state.sessions = Array.isArray(raw.sessions) ? raw.sessions : [];
  state.tasks = (Array.isArray(raw.tasks) ? raw.tasks : []).map((t: any) => ({
    id: String(t.id ?? uid('task')), title: String(t.title ?? 'Untitled task'), subjectId: String(t.subjectId ?? ''),
    dueDate: t.dueDate ?? todayISO(), dueTime: t.dueTime ?? '17:00',
    priority: t.priority === 'high' || t.priority === 'low' ? t.priority : 'medium',
    estimateMinutes: clamp(Number(t.estimateMinutes) || 25, 5, 600),
    subtasks: Array.isArray(t.subtasks) ? t.subtasks.map((st: any) => ({ id: String(st.id ?? uid('sub')), title: String(st.title ?? ''), done: st.done === true })) : [],
    done: t.done === true, ...(t.completedAt ? { completedAt: t.completedAt } : {}),
    repeat: ['daily', 'weekdays', 'weekly', 'monthly'].includes(t.repeat) ? t.repeat : 'none',
    remindMinutes: typeof t.remindMinutes === 'number' && Number.isFinite(t.remindMinutes) ? t.remindMinutes : null,
    scheduledDate: t.scheduledDate ?? null, scheduledStart: t.scheduledStart ?? null,
    scheduledMinutes: typeof t.scheduledMinutes === 'number' ? t.scheduledMinutes : null,
    spentMinutes: Number(t.spentMinutes) || 0, notes: String(t.notes ?? ''), createdAt: Number(t.createdAt) || Date.now()
  }));
  state.timerPresets = Array.isArray(raw.timerPresets) && raw.timerPresets.length
    ? raw.timerPresets.map((p: any, i: number) => ({
        id: String(p.id ?? uid('preset')), name: String(p.name ?? `Preset ${i + 1}`),
        focusMin: clamp(Number(p.focusMin) || 25, 5, 180), breakMin: clamp(Number(p.breakMin) || 5, 1, 60),
        longBreakMin: clamp(Number(p.longBreakMin) || 15, 5, 90), longBreakEvery: clamp(Number(p.longBreakEvery) || 4, 2, 8)
      }))
    : defaultTimerPresets();
  const firstPreset = state.timerPresets[0];
  const activePreset = state.timerPresets.find((p) => p.id === raw.timer?.presetId) ?? firstPreset;
  const fallbackTimer = idleTimerForPreset(activePreset);
  state.timer = { ...fallbackTimer, ...(raw.timer && typeof raw.timer === 'object' ? raw.timer : {}) };
  state.timer.presetId = state.timerPresets.some((p) => p.id === state.timer.presetId) ? state.timer.presetId : firstPreset.id;
  if (!['focus', 'break', 'longBreak'].includes(state.timer.phase)) state.timer.phase = 'focus';
  if (!['idle', 'running', 'paused'].includes(state.timer.status)) state.timer.status = 'idle';
  if (state.timer.status === 'running' && (typeof state.timer.endsAt !== 'number' || !Number.isFinite(state.timer.endsAt))) {
    state.timer.status = 'paused'; state.timer.endsAt = null;
  }
  // Keep sub-second precision: pause/resume must not add time on each cycle.
  const rawRemaining = Number(state.timer.remainingSec);
  state.timer.remainingSec = Number.isFinite(rawRemaining) && rawRemaining >= 0
    ? Math.round(rawRemaining * 1000) / 1000
    : fallbackTimer.remainingSec;
  state.timer.durationSec = Math.max(1, Math.round(Number(state.timer.durationSec) || fallbackTimer.durationSec));
  state.timer.round = Math.max(0, Math.round(Number(state.timer.round) || 0));
  state.timer.taskId = typeof state.timer.taskId === 'string' ? state.timer.taskId : null;

  const rawMot = raw.motivation && typeof raw.motivation === 'object' ? raw.motivation : {};
  const baseMot = defaultMotivation();
  const normalizeLines = (arr: any, fallback: MotivationLine[]): MotivationLine[] =>
    Array.isArray(arr)
      ? arr.map((l: any) => ({ id: String(l.id ?? uid('mot')), text: String(l.text ?? ''), enabled: l.enabled !== false })).filter((l: MotivationLine) => l.text.trim())
      : fallback;
  state.motivation = {
    focus: normalizeLines(rawMot.focus, baseMot.focus),
    break: normalizeLines(rawMot.break, baseMot.break),
    finished: normalizeLines(rawMot.finished, baseMot.finished)
  };

  if (!state.bellSchedules.some((b) => b.id === state.settings.defaultScheduleId)) {
    state.settings.defaultScheduleId = state.bellSchedules[0].id;
  }
  state.settings.reminderLeadMinutes = clamp(Number(state.settings.reminderLeadMinutes) || 0, 0, 240);
  state.settings.zoom = clamp(Number(state.settings.zoom) || 1, 0.8, 1.3);
  state.settings.motivationIntervalMinutes = clamp(Number(state.settings.motivationIntervalMinutes) || 3, 1, 30);
  state.settings.webViewIdleTimeoutMin = normalizeIdleTimeout(state.settings.webViewIdleTimeoutMin);
  if (typeof state.settings.aiBaseUrl !== 'string' || !state.settings.aiBaseUrl.trim()) state.settings.aiBaseUrl = 'https://generativelanguage.googleapis.com/v1beta/openai/';
  if (typeof state.settings.aiModel !== 'string' || !state.settings.aiModel.trim()) state.settings.aiModel = 'gemini-helium';
  state.mutedDate = typeof raw.mutedDate === 'string' ? raw.mutedDate : null;
  state.ui = normalizeUiState(raw.ui, state.settings.defaultView);
  state.revision = 0;
  return state;
}

function idleTimerForPreset(preset: TimerPreset, taskId: string | null = null): TimerRuntime {
  const sec = Math.max(1, preset.focusMin * 60);
  return {
    presetId: preset.id, phase: 'focus', status: 'idle', durationSec: sec, remainingSec: sec,
    endsAt: null, round: 0, taskId, lastFinishedAt: null
  };
}

function splitSlotAt(s: AppState, slotId: string, date: string): ClassSlot | null {
  const slot = s.slots.find((x) => x.id === slotId);
  if (!slot) return null;
  if (slot.startDate && date <= slot.startDate) return slot;
  const copy = clone($state.snapshot(slot)) as ClassSlot;
  copy.id = uid('slot');
  copy.startDate = date;
  slot.endDate = addDays(date, -1);
  s.slots.push(copy);
  return s.slots[s.slots.length - 1];
}

function removeSlotAndChanges(s: AppState, slotId: string) {
  s.slots = s.slots.filter((sl) => sl.id !== slotId);
  s.changes = s.changes.filter((c) => c.slotId !== slotId && c.swapSlotId !== slotId);
}

function remapPeriodIndexes(s: AppState, mapping: number[]) {
  for (const sl of s.slots) {
    if (mapping[sl.periodIndex] !== undefined) sl.periodIndex = mapping[sl.periodIndex];
  }
  for (const c of s.changes) {
    if (typeof c.periodIndex === 'number' && mapping[c.periodIndex] !== undefined) c.periodIndex = mapping[c.periodIndex];
    if (typeof c.toPeriodIndex === 'number' && mapping[c.toPeriodIndex] !== undefined) c.toPeriodIndex = mapping[c.toPeriodIndex];
  }
}

export class StudyStore {
  data = $state<AppState>(createEmptyState());
  ready = $state(false);
  saved = $state<SavedState>('loading');
  lastSavedAt = $state<number | null>(null);
  storageMode = $state<'sqlite' | 'browser'>('browser');

  // Navigation and view state.
  view = $state<ViewName>('week');
  previousView = $state<ViewName>('today');
  timetableView = $state<TimetableView>('week');
  settingsTab = $state<SettingsTab>('schedule');
  selectedDate = $state(todayISO());
  weekCursor = $state(startOfWeek(todayISO()));
  monthCursor = $state({ year: new Date().getFullYear(), monthIndex: new Date().getMonth() });

  // Overlay and panel state.
  panel = $state<PanelState>(null);
  contextMenu = $state<ContextMenuState | null>(null);
  scopePrompt = $state<ScopeRequest | null>(null);
  swapFor = $state<Occurrence | null>(null);
  quickAdd = $state<QuickAddState | null>(null);
  modal = $state<ModalKind>(null);
  timerConflict = $state<TimerConflict | null>(null);
  backups = $state<BackupInfo[]>([]);
  backupsLoading = $state(false);
  toast = $state<ToastState | null>(null);

  // Editing state.
  selection = $state<Selection | null>(null);
  activeCell = $state<CellRef | null>(null);
  paintMode = $state(false);
  paintSubjectId = $state<string | null>(null);
  clipboard = $state<ClipboardEntry[] | null>(null);
  clipboardAnchor = $state<{ day: Weekday; periodIndex: number } | null>(null);

  // Live state.
  now = $state(Date.now());
  systemPrefs = $state<SystemPreferences>({ dark: false, transparency: true, reduceMotion: false, windows11: false, build: '' });
  theme = $state<'light' | 'dark'>('light');
  micaApplied = $state(false);
  transparencyReduced = $state(false);
  motionReduced = $state(false);
  searchQuery = $state('');
  searchOpen = $state(false);
  subjectEditorRequest = $state<{ subjectId?: string } | null>(null);
  undoCount = $state(0);
  redoCount = $state(0);

  private initialized = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private toastSeq = 0;
  private lastSavedRevision = -1;
  private saving = false;
  private savePromise: Promise<void> | null = null;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private tauriListenersAttached = false;
  private closingToTray = false;
  /** True while a timer action has not been written to SQLite yet. */
  private timerDirty = false;
  private timerSyncInFlight = false;
  private timerSyncAgain = false;
  private timerSyncPending = false;

  get overlayOpen(): boolean {
    return !this.data.setupComplete || this.contextMenu !== null || this.scopePrompt !== null ||
      this.quickAdd !== null || this.modal !== null || this.timerConflict !== null || this.swapFor !== null || this.searchOpen;
  }

  get activeTerm(): Term {
    return activeTerm(this.data);
  }

  get nowMinutes(): number {
    const d = new Date(this.now);
    return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
  }

  get today(): string {
    return isoFromMs(this.now);
  }

  get lang(): Lang {
    return this.data.settings.language === 'vi' ? 'vi' : 'en';
  }

  subject(id: string | null | undefined): Subject | undefined {
    return this.data.subjects.find((s) => s.id === id);
  }

  occurrenceByKey(key: string): Occurrence | undefined {
    const date = key.split('|')[0];
    return getOccurrences(this.data, date).find((o) => o.key === key);
  }

  // ---------------------------------------------------------------------------
  // Startup
  // ---------------------------------------------------------------------------

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    // System preferences load in parallel with the saved state; neither waits
    // for the other, and the shell can render as soon as the state arrives.
    const prefsPromise = this.refreshSystemPrefs();
    let loaded: string | null = null;
    if (isTauri()) {
      this.storageMode = 'sqlite';
      try {
        loaded = await invoke<string | null>('load_state');
      } catch (err) {
        console.error('Could not read the local database:', err);
      }
    }
    if (loaded === null) {
      try { loaded = localStorage.getItem(LOCAL_KEY); } catch { loaded = null; }
      if (!isTauri()) this.storageMode = 'browser';
    }
    let state: AppState;
    if (loaded) {
      try { state = hydrateState(JSON.parse(loaded)); }
      catch { state = createEmptyState(); }
    } else {
      state = createEmptyState();
    }
    await prefsPromise;
    this.data = state;
    this.undoStack = [];
    this.redoStack = [];
    this.undoCount = 0;
    this.redoCount = 0;
    this.lastSavedRevision = state.revision;
    this.timerDirty = false;
    this.timerSyncPending = false;
    // Cold start always opens the selected start page (or Timetable), never Settings.
    this.applyUiFromData(state.ui, true);
    this.ready = true;
    this.saved = 'saved';
    await this.attachListeners();
    this.startTicker();
    if (isTauri()) {
      invoke('set_keep_in_tray', { keep: state.settings.keepInTray }).catch(() => undefined);
      // Tell the tray the page is ready for events, and open quick add if the
      // tray, hotkey or second launch asked for it while this window was loading.
      try {
        const pending = await invoke<boolean>('take_pending_quick_add');
        if (pending) this.openQuickAdd('task');
      } catch { /* ignore */ }
    }
  }

  /** Copy the saved UI state (view, date, panel, settings tab) into the live store. */
  private applyUiFromData(ui: UiState | undefined, startup = false): void {
    const current = normalizeUiState(ui, this.data.settings.defaultView);
    const requestedStart = this.data.settings.startView as ViewName;
    const startView: ViewName = START_VIEWS.includes(requestedStart as StartView) ? requestedStart : 'week';
    this.view = startup ? startView : current.view;
    this.previousView = startup ? 'week' : current.previousView;
    this.timetableView = current.timetableView;
    this.settingsTab = current.settingsTab;
    this.setDateInternal(current.selectedDate);
    let panel = current.panel;
    if (panel && panel.type === 'task') {
      const taskId = panel.taskId;
      if (!this.data.tasks.some((t) => t.id === taskId)) panel = null;
    } else if (panel && panel.type === 'subject' && panel.subjectId) {
      const subjectId = panel.subjectId;
      if (!this.data.subjects.some((s) => s.id === subjectId)) panel = null;
    }
    this.panel = panel;
  }

  /**
   * Save the current navigation/selection state inside the app state. Called
   * from a reactive effect so direct view and panel assignments are covered.
   * Navigation bumps the revision without touching undo history.
   */
  persistUi(): void {
    if (!this.ready) return;
    const ui = this.data.ui;
    const panel = this.panel ? normalizePanel($state.snapshot(this.panel)) : null;
    if (
      ui.view === this.view && ui.previousView === this.previousView &&
      ui.timetableView === this.timetableView && ui.selectedDate === this.selectedDate &&
      ui.settingsTab === this.settingsTab && JSON.stringify(ui.panel) === JSON.stringify(panel)
    ) return;
    ui.view = this.view;
    ui.previousView = this.previousView;
    ui.timetableView = this.timetableView;
    ui.selectedDate = this.selectedDate;
    ui.settingsTab = this.settingsTab;
    ui.panel = panel;
    this.data.revision = this.data.revision + 1;
  }

  private async attachListeners(): Promise<void> {
    if (typeof window === 'undefined') return;
    window.addEventListener('focus', () => {
      void this.refreshSystemPrefs();
      if (this.ready) void this.syncTimerFromBackend();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.onTick();
        void this.refreshSystemPrefs();
        if (this.ready) void this.syncTimerFromBackend();
      }
    });
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    media?.addEventListener?.('change', () => { void this.refreshSystemPrefs(); });
    if (isTauri() && !this.tauriListenersAttached) {
      this.tauriListenersAttached = true;
      await Promise.all([
        listen('tray-quick-add', () => this.openQuickAdd('task')),
        listen<boolean>('tray-muted', (event) => this.applyTrayMute(event.payload === true)),
        listen('close-to-tray-request', () => { void this.handleCloseToTrayRequest(); }),
        listen('timer-sync', () => { void this.syncTimerFromBackend(); }),
        listen('window-restored', () => {
          this.onTick();
          void this.syncTimerFromBackend();
        })
      ]);
    }
  }

  /** The window asks to be hidden; flush pending edits first, then let Rust hide it. */
  private async handleCloseToTrayRequest(): Promise<void> {
    if (this.closingToTray) return;
    this.closingToTray = true;
    try {
      await this.flushSave();
    } finally {
      try { await invoke('hide_to_tray'); } catch { /* the window may already be gone */ }
      this.closingToTray = false;
    }
  }

  /** The tray toggled "mute reminders for today" in Rust; mirror it here. */
  private applyTrayMute(muted: boolean): void {
    const today = todayISO();
    const next = muted ? today : null;
    if (this.data.mutedDate === next) return;
    this.mutate('Mute reminders', (s) => { s.mutedDate = next; }, { history: false });
  }

  private browserPrefs(): SystemPreferences {
    const dark = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const noMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    return { dark: !!dark, transparency: true, reduceMotion: !!noMotion, windows11: false, build: '' };
  }

  async refreshSystemPrefs(): Promise<void> {
    let prefs: SystemPreferences;
    if (isTauri()) {
      try { prefs = await invoke<SystemPreferences>('get_system_preferences'); }
      catch { prefs = this.browserPrefs(); }
    } else {
      prefs = this.browserPrefs();
    }
    this.systemPrefs = prefs;
    if (this.ready) await this.applyTheme();
  }

  async applyTheme(): Promise<void> {
    const s = this.data.settings;
    const dark = s.theme === 'system' ? this.systemPrefs.dark : s.theme === 'dark';
    const reduceT = s.reduceTransparency === 'system' ? !this.systemPrefs.transparency : s.reduceTransparency === 'on';
    const reduceM = s.reduceMotion === 'system' ? this.systemPrefs.reduceMotion : s.reduceMotion === 'on';
    this.theme = dark ? 'dark' : 'light';
    this.transparencyReduced = reduceT;
    this.motionReduced = reduceM;
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.dataset.theme = this.theme;
    root.style.setProperty('--accent-h', String(this.data.settings.accentHue));
    root.dataset.reduceTransparency = reduceT ? 'true' : 'false';
    root.dataset.reduceMotion = reduceM ? 'true' : 'false';
    let effect = 'solid';
    if (isTauri()) {
      try { effect = await invoke<string>('set_window_theme', { dark, reduceTransparency: reduceT }); }
      catch { effect = 'solid'; }
    }
    this.micaApplied = effect === 'mica';
    root.dataset.windowEffect = effect;
  }

  /** Preview an accent hue without saving. */
  previewAccent(hue: number): void {
    if (typeof document === 'undefined') return;
    document.documentElement.style.setProperty('--accent-h', String(hue));
  }

  /** Save the accent hue and keep it across restarts. */
  applyAccent(hue: number): void {
    const clean = ((Math.round(hue) % 360) + 360) % 360;
    this.previewAccent(clean);
    this.updateSettings({ accentHue: clean });
  }

  resetAccent(): void {
    this.applyAccent(305);
  }

  // ---------------------------------------------------------------------------
  // Autosave
  // ---------------------------------------------------------------------------

  scheduleSave(): void {
    if (!this.ready) return;
    if (this.data.revision === this.lastSavedRevision && this.saved !== 'error') return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saved = 'saving';
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.saveNow();
    }, 450);
  }

  private async runSave(): Promise<void> {
    if (!this.ready) return;
    const task = (async () => {
      const rev = this.data.revision;
      const json = JSON.stringify($state.snapshot(this.data));
      this.saving = true;
      this.saved = 'saving';
      try {
        if (isTauri()) {
          await invoke('save_state', { json });
        } else {
          this.saveLocal(json);
        }
        this.lastSavedRevision = rev;
        this.lastSavedAt = Date.now();
        this.saved = this.data.revision === rev ? 'saved' : 'saving';
        if (this.data.revision === rev) {
          this.timerDirty = false;
          if (this.timerSyncPending) {
            this.timerSyncPending = false;
            void this.syncTimerFromBackend();
          }
        } else {
          this.scheduleSave();
        }
      } catch (err) {
        console.error('Save failed:', err);
        this.saved = 'error';
      } finally {
        this.saving = false;
      }
    })();
    this.savePromise = task;
    try {
      await task;
    } finally {
      if (this.savePromise === task) this.savePromise = null;
    }
  }

  async saveNow(): Promise<void> {
    if (!this.ready) return;
    if (this.savePromise) return this.savePromise;
    if (this.data.revision === this.lastSavedRevision && this.saved !== 'error') return;
    return this.runSave();
  }

  /** Write the latest revision now and wait for it (used before the window is destroyed). */
  async flushSave(): Promise<void> {
    if (!this.ready) return;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    for (let attempt = 0; attempt < 10; attempt++) {
      if (this.savePromise) {
        await this.savePromise;
        continue;
      }
      if (this.data.revision === this.lastSavedRevision && this.saved !== 'error') return;
      await this.runSave();
      if (this.saved === 'error') return;
    }
  }

  private localBackups(): LocalBackup[] {
    try { return JSON.parse(localStorage.getItem(BACKUP_KEY) ?? '[]') as LocalBackup[]; }
    catch { return []; }
  }

  private saveLocal(json: string): void {
    const day = todayISO();
    let list = this.localBackups();
    const old = localStorage.getItem(LOCAL_KEY);
    if (old && !list.some((b) => b.kind === 'auto' && b.day === day)) {
      list.unshift({ id: Date.now(), createdAt: new Date().toISOString(), day, kind: 'auto', size: old.length, json: old });
      let autoCount = 0;
      list = list.filter((b) => {
        if (b.kind !== 'auto') return true;
        autoCount++;
        return autoCount <= 21;
      });
    }
    localStorage.setItem(LOCAL_KEY, json);
    localStorage.setItem(BACKUP_KEY, JSON.stringify(list.slice(0, 80)));
  }

  // ---------------------------------------------------------------------------
  // Undo, history and notifications
  // ---------------------------------------------------------------------------

  private snapshot(): string {
    return JSON.stringify($state.snapshot(this.data));
  }

  mutate(label: string, fn: (s: AppState) => void, opts: { history?: boolean } = {}): void {
    const before = (opts.history ?? true) ? this.snapshot() : null;
    const baseRev = this.data.revision;
    fn(this.data);
    this.data.revision = baseRev + 1;
    if (before !== null) {
      this.undoStack.push(before);
      if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
      this.redoStack = [];
      this.undoCount = this.undoStack.length;
      this.redoCount = 0;
    }
  }

  undo(): void {
    if (!this.undoStack.length) return;
    const snap = this.undoStack.pop()!;
    this.redoStack.push(this.snapshot());
    this.undoCount = this.undoStack.length;
    this.redoCount = this.redoStack.length;
    const next = hydrateState(JSON.parse(snap));
    next.revision = this.data.revision + 1;
    this.data = next;
    this.timerDirty = false;
    this.closeTransientUi();
    this.persistUi();
    this.notify('Undid the last change');
  }

  redo(): void {
    if (!this.redoStack.length) return;
    const snap = this.redoStack.pop()!;
    this.undoStack.push(this.snapshot());
    this.undoCount = this.undoStack.length;
    this.redoCount = this.redoStack.length;
    const next = hydrateState(JSON.parse(snap));
    next.revision = this.data.revision + 1;
    this.data = next;
    this.timerDirty = false;
    this.closeTransientUi();
    this.persistUi();
    this.notify('Redid the change');
  }

  private closeTransientUi() {
    this.panel = null;
    this.contextMenu = null;
    this.scopePrompt = null;
    this.swapFor = null;
    this.selection = null;
    this.activeCell = null;
  }

  notify(text: string, opts: { actionLabel?: string; action?: () => void } = {}): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    const id = ++this.toastSeq;
    this.toast = { id, text: t(this.lang, text), ...opts, actionLabel: opts.actionLabel ? t(this.lang, opts.actionLabel) : undefined };
    this.toastTimer = setTimeout(() => {
      if (this.toast?.id === id) this.toast = null;
    }, opts.action ? 7000 : 3600);
  }

  dismissToast(): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toast = null;
  }

  // ---------------------------------------------------------------------------
  // Reminders
  // ---------------------------------------------------------------------------
  // Reminder planning and firing live in Rust (`src-tauri/src/reminders.rs`), so
  // they keep working while the window is closed to the tray. The page only
  // saves state; Rust reloads it whenever the saved revision changes.

  muteRemindersToday(): void {
    const today = todayISO();
    this.mutate('Mute reminders', (s) => { s.mutedDate = today; }, { history: false });
    this.notify('Reminders are muted for today. Turn them back on in Settings.');
  }

  unmuteReminders(): void {
    this.mutate('Unmute reminders', (s) => { s.mutedDate = null; }, { history: false });
    this.notify('Reminders are on again.');
  }

  async testNotification(): Promise<void> {
    if (isTauri()) {
      try { await invoke('test_notification'); this.notify('Test notification sent.'); }
      catch (err) { this.notify('Could not send a notification: ' + String(err)); }
    } else {
      this.notify('Notifications work in the Windows app.');
    }
  }

  // ---------------------------------------------------------------------------
  // Global hotkey (registered in Rust) and start on login
  // ---------------------------------------------------------------------------

  async setStartOnLogin(enabled: boolean): Promise<void> {
    if (isTauri()) {
      try {
        const mod = await import('@tauri-apps/plugin-autostart');
        if (enabled) await mod.enable(); else await mod.disable();
      } catch (err) {
        this.notify('Could not change the login setting: ' + String(err));
        return;
      }
    }
    this.mutate('Update start on login', (s) => { s.settings.startOnLogin = enabled; });
    this.notify(enabled ? 'Scaphe will start when you sign in.' : 'Scaphe will not start on login.');
  }

  // ---------------------------------------------------------------------------
  // Clock and navigation
  // ---------------------------------------------------------------------------

  startTicker(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.onTick();
    this.ticker = setInterval(() => this.onTick(), 1000);
  }

  /** Runs once per second. Visual updates stop while the window is hidden. */
  onTick(): void {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const current = Date.now();
    this.now = current;
    if (isTauri()) {
      // Rust owns timer transitions. If its event was missed (for example
      // right after sleep/wake), ask it to advance and merge the result.
      const t = this.data.timer;
      if (this.ready && t.status === 'running' && t.endsAt !== null && current >= t.endsAt) {
        void this.syncTimerFromBackend();
      }
    } else {
      this.advanceTimer(current);
    }
  }

  /**
   * Rust keeps the focus timer authoritative in SQLite even while the WebView
   * is hidden or destroyed. Ask it to advance up to now, then merge only the
   * timer-owned fields so unsaved edits in the page are never overwritten.
   */
  async syncTimerFromBackend(): Promise<void> {
    if (!isTauri() || !this.ready) return;
    if (this.timerSyncInFlight) {
      this.timerSyncAgain = true;
      return;
    }
    this.timerSyncInFlight = true;
    try {
      // A pending local timer action (start, pause, skip...) must reach Rust
      // before it advances the timer, otherwise the older state could win.
      if (this.timerDirty) await this.flushSave();
      const json = await invoke<string | null>('sync_timer');
      if (json) this.mergeTimerFromBackend(JSON.parse(json));
    } catch (err) {
      console.error('Could not sync the focus timer:', err);
    } finally {
      this.timerSyncInFlight = false;
      if (this.timerSyncAgain) {
        this.timerSyncAgain = false;
        void this.syncTimerFromBackend();
      }
    }
  }

  /** Merge Rust-owned timer fields (timer, sessions, task spent minutes) into local state. */
  mergeTimerFromBackend(raw: unknown): void {
    if (this.timerDirty) {
      this.timerSyncPending = true;
      return;
    }
    this.timerSyncPending = false;
    const incoming = hydrateState(raw);
    const local = this.data;
    local.timer = incoming.timer;
    local.sessions = incoming.sessions;
    const spent = new Map(incoming.tasks.map((task) => [task.id, task.spentMinutes]));
    for (const task of local.tasks) {
      const minutes = spent.get(task.id);
      if (minutes !== undefined) task.spentMinutes = minutes;
    }
  }

  private setDateInternal(date: string) {
    this.selectedDate = date;
    this.weekCursor = startOfWeek(date);
    const d = parseISO(date);
    this.monthCursor = { year: d.getFullYear(), monthIndex: d.getMonth() };
  }

  selectDate(date: string, openDay = false): void {
    this.setDateInternal(date);
    if (openDay) { this.view = 'week'; this.timetableView = 'day'; }
    this.selection = null;
    this.activeCell = null;
  }

  goToday(): void {
    this.setDateInternal(todayISO());
  }

  go(view: ViewName): void {
    if (view === 'focus' && this.view !== 'focus') this.previousView = this.view;
    this.view = view;
    this.panel = null;
    this.contextMenu = null;
    this.scopePrompt = null;
  }

  setTimetableView(view: TimetableView): void {
    this.view = 'week';
    this.timetableView = view;
    this.panel = null;
    this.contextMenu = null;
    this.selection = null;
    this.activeCell = null;
    if (view === 'month') {
      const d = parseISO(this.selectedDate);
      this.monthCursor = { year: d.getFullYear(), monthIndex: d.getMonth() };
    } else {
      this.weekCursor = startOfWeek(this.selectedDate);
    }
  }

  shiftRange(dir: -1 | 1): void {
    if (this.view === 'today' || (this.view === 'week' && this.timetableView === 'day')) {
      this.selectDate(addDays(this.selectedDate, dir));
    } else if (this.view === 'week' && this.timetableView === 'month') {
      const next = addMonths(this.monthCursor.year, this.monthCursor.monthIndex, dir);
      this.monthCursor = next;
      this.selectedDate = `${next.year}-${String(next.monthIndex + 1).padStart(2, '0')}-01`;
      this.weekCursor = startOfWeek(this.selectedDate);
    } else {
      this.selectDate(addDays(this.selectedDate, 7 * dir));
    }
  }

  jumpToDate(date: string): void {
    if (!date) return;
    this.setDateInternal(date);
    this.selection = null;
    this.activeCell = null;
  }

  openQuickAdd(mode: QuickAddState['mode'], opts: Partial<QuickAddState> = {}): void {
    if (mode !== 'task' && !this.data.subjects.length) {
      this.notify('Add a subject in Settings first.');
      return;
    }
    this.contextMenu = null;
    this.quickAdd = { mode, ...opts };
  }

  closeQuickAdd(): void {
    this.quickAdd = null;
  }

  openModal(kind: ModalKind): void {
    this.modal = kind;
    if (kind === 'backup') void this.loadBackups();
  }

  closeModal(): void {
    this.modal = null;
  }

  // ---------------------------------------------------------------------------
  // Settings, subjects and bell schedules
  // ---------------------------------------------------------------------------

  updateSettings(patch: Partial<Settings>): void {
    const clean: Partial<Settings> = { ...patch };
    if ('webViewIdleTimeoutMin' in clean) clean.webViewIdleTimeoutMin = normalizeIdleTimeout(clean.webViewIdleTimeoutMin);
    this.mutate('Update settings', (s) => { Object.assign(s.settings, clean); }, { history: false });
    if ('keepInTray' in clean && isTauri()) void invoke('set_keep_in_tray', { keep: !!clean.keepInTray }).catch(() => undefined);
    if ('webViewIdleTimeoutMin' in clean && isTauri()) {
      void invoke('set_webview_idle_timeout', { minutes: clean.webViewIdleTimeoutMin }).catch(() => undefined);
    }
  }

  setWebViewIdleTimeout(minutes: number): void {
    this.updateSettings({ webViewIdleTimeoutMin: normalizeIdleTimeout(minutes) });
  }

  setSettingsTab(tab: SettingsTab): void {
    this.settingsTab = tab;
    this.panel = null;
  }

  saveSubject(input: Omit<Subject, 'id'> & { id?: string }): string {
    const id = input.id || uid('subj');
    const clean: Subject = {
      ...clone($state.snapshot(input)), id,
      name: input.name.trim() || 'Subject', shortName: (input.shortName.trim() || input.name.trim().slice(0, 12) || 'Subject'),
      links: (input.links ?? []).map((l) => ({ id: l.id || uid('link'), label: l.label.trim(), url: l.url.trim() })).filter((l) => l.url),
      bring: (input.bring ?? []).map((b) => b.trim()).filter(Boolean)
    };
    this.mutate(input.id ? 'Update subject' : 'Add subject', (s) => {
      const idx = s.subjects.findIndex((x) => x.id === id);
      if (idx >= 0) s.subjects[idx] = clean; else s.subjects.push(clean);
    });
    this.panel = { type: 'subject', subjectId: id };
    this.notify(input.id ? 'Subject updated. Its classes changed too.' : 'Subject added.');
    return id;
  }

  deleteSubject(id: string): void {
    const subject = this.subject(id);
    if (!subject) return;
    this.mutate('Delete subject', (s) => {
      const removedSlots = new Set(s.slots.filter((sl) => sl.subjectId === id).map((sl) => sl.id));
      s.subjects = s.subjects.filter((x) => x.id !== id);
      s.slots = s.slots.filter((sl) => sl.subjectId !== id);
      s.changes = s.changes.filter((c) => !(c.slotId && removedSlots.has(c.slotId)) && !(c.swapSlotId && removedSlots.has(c.swapSlotId)) && !(c.type === 'extra' && c.subjectId === id));
      s.lessonNotes = s.lessonNotes.filter((n) => n.subjectId !== id);
      for (const t of s.tasks) if (t.subjectId === id) t.subjectId = '';
      for (const e of s.exams) if (e.subjectId === id) e.subjectId = '';
    });
    if (this.panel?.type === 'subject' && this.panel.subjectId === id) this.panel = null;
    this.notify(`Deleted ${subject.name} and its classes.`, { actionLabel: 'Undo', action: () => this.undo() });
  }

  addBellSchedule(): string {
    const id = uid('sched');
    const source = this.data.bellSchedules.find((b) => b.id === this.data.settings.defaultScheduleId) ?? this.data.bellSchedules[0];
    this.mutate('Add bell schedule', (s) => {
      s.bellSchedules.push({ id, name: 'New bell schedule', periods: clone(source?.periods ?? []).map((p) => ({ ...p, id: uid('per') })) });
    });
    return id;
  }

  renameBellSchedule(id: string, name: string): void {
    this.mutate('Rename bell schedule', (s) => {
      const sc = s.bellSchedules.find((b) => b.id === id);
      if (sc) sc.name = name.trim() || 'Bell schedule';
    }, { history: false });
  }

  deleteBellSchedule(id: string): void {
    if (this.data.bellSchedules.length <= 1) { this.notify('Keep at least one bell schedule.'); return; }
    const name = this.data.bellSchedules.find((b) => b.id === id)?.name ?? 'Bell schedule';
    this.mutate('Delete bell schedule', (s) => {
      s.bellSchedules = s.bellSchedules.filter((b) => b.id !== id);
      const fallback = s.bellSchedules[0].id;
      for (const key of Object.keys(s.scheduleAssignments.weekdays)) if (s.scheduleAssignments.weekdays[key] === id) delete s.scheduleAssignments.weekdays[key];
      for (const key of Object.keys(s.scheduleAssignments.dates)) if (s.scheduleAssignments.dates[key] === id) delete s.scheduleAssignments.dates[key];
      if (s.settings.defaultScheduleId === id) s.settings.defaultScheduleId = fallback;
    });
    this.notify(`Deleted the ${name} schedule.`, { actionLabel: 'Undo', action: () => this.undo() });
  }

  addPeriod(scheduleId: string): void {
    this.mutate('Add period', (s) => {
      const sc = s.bellSchedules.find((b) => b.id === scheduleId);
      if (!sc) return;
      const last = sc.periods[sc.periods.length - 1];
      const startMin = last ? timeToMin(last.end) + 5 : 8 * 60;
      const endMin = Math.min(23 * 60 + 55, startMin + 45);
      sc.periods.push({ id: uid('per'), start: minToTime(startMin), end: minToTime(endMin), label: `P${sc.periods.length + 1}` });
    });
  }

  updatePeriod(scheduleId: string, periodId: string, patch: Partial<Period>): void {
    this.mutate('Update period', (s) => {
      const sc = s.bellSchedules.find((b) => b.id === scheduleId);
      const p = sc?.periods.find((x) => x.id === periodId);
      if (p) Object.assign(p, patch);
    });
  }

  generatePeriods(scheduleId: string, opts: { start: string; classMin: number; shortBreak: number; longAfter: number; longBreak: number; count: number }): void {
    this.mutate('Generate periods', (s) => {
      const sc = s.bellSchedules.find((b) => b.id === scheduleId);
      if (!sc) return;
      sc.periods = makePeriods(
        opts.start, clamp(Math.round(opts.classMin), 10, 240), clamp(Math.round(opts.shortBreak), 0, 120),
        clamp(Math.round(opts.longAfter), 0, 12), clamp(Math.round(opts.longBreak), 0, 180), clamp(Math.round(opts.count), 1, 16)
      );
    });
    this.notify('Periods generated. Check that your classes still line up.');
  }

  reorderPeriod(scheduleId: string, from: number, to: number): void {
    if (from === to) return;
    this.mutate('Reorder periods', (s) => {
      const sc = s.bellSchedules.find((b) => b.id === scheduleId);
      if (!sc || from < 0 || to < 0 || from >= sc.periods.length || to >= sc.periods.length) return;
      const order = sc.periods.map((_, i) => i);
      const [moved] = order.splice(from, 1);
      order.splice(to, 0, moved);
      const [period] = sc.periods.splice(from, 1);
      sc.periods.splice(to, 0, period);
      const mapping: number[] = [];
      order.forEach((oldIndex, newIndex) => { mapping[oldIndex] = newIndex; });
      remapPeriodIndexes(s, mapping);
    });
  }

  deletePeriod(scheduleId: string, index: number): void {
    this.mutate('Delete period', (s) => {
      const sc = s.bellSchedules.find((b) => b.id === scheduleId);
      if (!sc || index < 0 || index >= sc.periods.length) return;
      sc.periods.splice(index, 1);
      s.slots = s.slots.filter((sl) => sl.periodIndex !== index);
      for (const sl of s.slots) if (sl.periodIndex > index) sl.periodIndex--;
      s.changes = s.changes.filter((c) => c.periodIndex !== index && c.toPeriodIndex !== index);
      for (const c of s.changes) {
        if (typeof c.periodIndex === 'number' && c.periodIndex > index) c.periodIndex--;
        if (typeof c.toPeriodIndex === 'number' && c.toPeriodIndex > index) c.toPeriodIndex--;
      }
    });
    this.notify('Period deleted. Classes in that row were removed.', { actionLabel: 'Undo', action: () => this.undo() });
  }

  setWeekdaySchedule(weekday: Weekday, scheduleId: string | null): void {
    this.mutate('Assign bell schedule', (s) => {
      if (scheduleId) s.scheduleAssignments.weekdays[String(weekday)] = scheduleId;
      else delete s.scheduleAssignments.weekdays[String(weekday)];
    });
  }

  setDateSchedule(date: string, scheduleId: string | null): void {
    this.mutate('Assign bell schedule to date', (s) => {
      if (scheduleId) s.scheduleAssignments.dates[date] = scheduleId;
      else delete s.scheduleAssignments.dates[date];
    });
  }

  // ---------------------------------------------------------------------------
  // Terms, holidays, exams and lesson notes
  // ---------------------------------------------------------------------------

  private resetForTerm(term: Term) {
    const today = todayISO();
    this.setDateInternal(today >= term.startDate && today <= term.endDate ? today : term.startDate);
    this.panel = null;
    this.contextMenu = null;
    this.scopePrompt = null;
    this.selection = null;
    this.activeCell = null;
  }

  addTerm(input: { name: string; startDate: string; endDate: string; weekMode: 'every' | 'ab'; abStart: 'A' | 'B' }): void {
    const term: Term = { ...input, id: uid('term'), archived: false };
    this.mutate('Add term', (s) => { s.terms.push(term); s.activeTermId = term.id; });
    this.resetForTerm(term);
    this.notify(`${term.name} added. It has its own timetable.`);
  }

  updateTerm(id: string, patch: Partial<Omit<Term, 'id'>>): void {
    this.mutate('Update term', (s) => {
      const term = s.terms.find((t) => t.id === id);
      if (term) Object.assign(term, patch);
    });
    const term = this.data.terms.find((t) => t.id === id);
    if (term && term.id === this.data.activeTermId && (this.selectedDate < term.startDate || this.selectedDate > term.endDate)) {
      this.setDateInternal(this.selectedDate < term.startDate ? term.startDate : term.endDate);
    }
  }

  archiveTerm(id: string, archived: boolean): void {
    let switched = false;
    let switchedTo: Term | null = null;
    this.mutate(archived ? 'Archive term' : 'Restore term', (s) => {
      const term = s.terms.find((t) => t.id === id);
      if (!term) return;
      term.archived = archived;
      if (archived && s.activeTermId === id) {
        const alt = s.terms.find((t) => !t.archived && t.id !== id);
        if (alt) { s.activeTermId = alt.id; switched = true; switchedTo = alt; }
      }
    });
    if (switched && switchedTo) this.resetForTerm(switchedTo);
    this.notify(archived ? 'Term archived. You can still open it from the term list.' : 'Term restored.');
  }

  setActiveTerm(id: string): void {
    const term = this.data.terms.find((t) => t.id === id);
    if (!term) return;
    if (this.data.activeTermId !== id) {
      this.mutate('Switch term', (s) => { s.activeTermId = id; }, { history: false });
      this.resetForTerm(term);
    }
    if (term.archived) this.notify(`Viewing ${term.name} (archived).`);
  }

  saveHoliday(input: Holiday): void {
    const item = clone($state.snapshot(input));
    if (item.endDate < item.startDate) [item.startDate, item.endDate] = [item.endDate, item.startDate];
    this.mutate(input.id ? 'Update day off' : 'Add day off', (s) => {
      const idx = s.holidays.findIndex((h) => h.id === item.id);
      if (idx >= 0) s.holidays[idx] = item; else s.holidays.push(item);
    });
    this.notify('Day off saved. Classes and reminders pause on that date.');
  }

  deleteHoliday(id: string): void {
    this.mutate('Delete day off', (s) => { s.holidays = s.holidays.filter((h) => h.id !== id); });
    this.notify('Day off deleted.', { actionLabel: 'Undo', action: () => this.undo() });
  }

  saveExam(input: Exam): void {
    const item = clone($state.snapshot(input));
    this.mutate(input.id ? 'Update exam' : 'Add exam', (s) => {
      const idx = s.exams.findIndex((e) => e.id === item.id);
      if (idx >= 0) s.exams[idx] = item; else s.exams.push(item);
    });
    this.notify('Exam saved.');
  }

  deleteExam(id: string): void {
    this.mutate('Delete exam', (s) => { s.exams = s.exams.filter((e) => e.id !== id); });
    this.notify('Exam deleted.', { actionLabel: 'Undo', action: () => this.undo() });
  }

  saveLessonNote(date: string, slotId: string | undefined, subjectId: string, text: string): void {
    const clean = text.trim();
    this.mutate('Update lesson note', (s) => {
      const idx = s.lessonNotes.findIndex((n) => n.date === date && n.subjectId === subjectId && (slotId ? n.slotId === slotId : !n.slotId));
      if (!clean) { if (idx >= 0) s.lessonNotes.splice(idx, 1); return; }
      if (idx >= 0) s.lessonNotes[idx].text = clean;
      else s.lessonNotes.push({ id: uid('note'), date, slotId, subjectId, text: clean });
    });
  }

  // ---------------------------------------------------------------------------
  // Fast editing and scoped changes
  // ---------------------------------------------------------------------------

  private timeLabel(occ: Occurrence): string {
    const periods = getPeriodsForDate(this.data, occ.date);
    const start = periods[occ.periodIndex]?.start ?? '';
    const end = periods[Math.min(periods.length - 1, occ.periodIndex + occ.span - 1)]?.end ?? '';
    return `${start}–${end}`;
  }

  addClassAt(subjectId: string, date: string, periodIndex: number, span = 1): boolean {
    const term = activeTerm(this.data);
    if (!term || date < term.startDate || date > term.endDate) { this.notify('That date is outside the active term.'); return false; }
    const periods = getPeriodsForDate(this.data, date);
    if (periodIndex < 0 || periodIndex >= periods.length) return false;
    if (!this.subject(subjectId)) return false;
    this.mutate('Add class', (s) => {
      s.slots.push({
        id: uid('slot'), termId: s.activeTermId, subjectId, day: weekdayOf(date), periodIndex,
        span: clamp(span, 1, periods.length - periodIndex), weekType: 'all'
      });
    });
    return true;
  }

  addExtraAt(subjectId: string, date: string, periodIndex: number, span = 1): boolean {
    const term = activeTerm(this.data);
    const subject = this.subject(subjectId);
    if (!term || !subject || date < term.startDate || date > term.endDate) return false;
    const periods = getPeriodsForDate(this.data, date);
    if (periodIndex < 0 || periodIndex >= periods.length) return false;
    this.mutate('Add extra class', (s) => {
      s.changes.push({
        id: uid('chg'), type: 'extra', date, subjectId, periodIndex,
        span: clamp(span, 1, periods.length - periodIndex), room: subject.room, teacher: subject.teacher,
        note: 'Extra class', createdAt: Date.now()
      });
    });
    return true;
  }

  requestMove(occ: Occurrence, toDate: string, toPeriodIndex: number): void {
    if (toDate === occ.date && toPeriodIndex === occ.periodIndex) return;
    if (occ.source !== 'base' || !occ.slotId) { this.notify('Revert the one-off change first. Then you can move the class.'); return; }
    const term = activeTerm(this.data);
    if (!term || toDate < term.startDate || toDate > term.endDate) { this.notify('You cannot move a class outside the active term.'); return; }
    const periods = getPeriodsForDate(this.data, toDate);
    if (toPeriodIndex < 0 || toPeriodIndex >= periods.length) return;
    const name = this.subject(occ.subjectId)?.name ?? 'Class';
    this.scopePrompt = {
      title: `Move ${name}?`, detail: `To ${fmtShortDate(toDate)} · ${periods[toPeriodIndex].label} (${periods[toPeriodIndex].start})`,
      apply: (scope) => this.doMove(occ, toDate, toPeriodIndex, scope)
    };
  }

  private doMove(occ: Occurrence, toDate: string, toPeriodIndex: number, scope: Scope): void {
    this.mutate(scope === 'date' ? 'Move class for one date' : scope === 'from' ? 'Move class from this date' : 'Move class every week', (s) => {
      const slot = s.slots.find((x) => x.id === occ.slotId);
      if (!slot) return;
      const periods = getPeriodsForDate(s, toDate);
      if (toPeriodIndex < 0 || toPeriodIndex >= periods.length) return;
      if (scope === 'date') {
        s.changes.push({ id: uid('chg'), type: 'move', date: occ.date, slotId: occ.slotId, toDate, toPeriodIndex, createdAt: Date.now() });
        return;
      }
      const target = scope === 'from' ? splitSlotAt(s, slot.id, occ.date) : slot;
      if (!target) return;
      target.day = weekdayOf(toDate);
      target.periodIndex = toPeriodIndex;
      target.span = clamp(occ.span, 1, periods.length - toPeriodIndex);
      const term = activeTerm(s);
      if (term.weekMode === 'ab' && target.weekType !== 'all') target.weekType = weekTypeForDate(s, toDate, term);
    });
    this.selection = null;
    this.activeCell = null;
    this.notify('Class moved.');
  }

  requestCopy(occ: Occurrence, toDate: string, toPeriodIndex: number): void {
    if (toDate === occ.date && toPeriodIndex === occ.periodIndex) return;
    const term = activeTerm(this.data);
    if (!term || toDate < term.startDate || toDate > term.endDate) { this.notify('You cannot copy a class outside the active term.'); return; }
    const periods = getPeriodsForDate(this.data, toDate);
    if (toPeriodIndex < 0 || toPeriodIndex >= periods.length) return;
    const name = this.subject(occ.subjectId)?.name ?? 'Class';
    this.scopePrompt = {
      title: `Copy ${name}?`, detail: `To ${fmtShortDate(toDate)} · ${periods[toPeriodIndex].label} (${periods[toPeriodIndex].start})`,
      apply: (scope) => this.doCopy(occ, toDate, toPeriodIndex, scope)
    };
  }

  private doCopy(occ: Occurrence, toDate: string, toPeriodIndex: number, scope: Scope): void {
    this.mutate(scope === 'date' ? 'Copy class for one date' : scope === 'from' ? 'Copy class from this date' : 'Copy class every week', (s) => {
      const periods = getPeriodsForDate(s, toDate);
      if (toPeriodIndex < 0 || toPeriodIndex >= periods.length) return;
      const subject = s.subjects.find((x) => x.id === occ.subjectId);
      if (!subject) return;
      const span = clamp(occ.span, 1, periods.length - toPeriodIndex);
      if (scope === 'date') {
        s.changes.push({
          id: uid('chg'), type: 'extra', date: toDate, subjectId: occ.subjectId, periodIndex: toPeriodIndex, span,
          room: occ.room, teacher: occ.teacher, note: `Copied from ${occ.date}`, createdAt: Date.now()
        });
        return;
      }
      const term = activeTerm(s);
      const sourceSlot = occ.slotId ? s.slots.find((x) => x.id === occ.slotId) : undefined;
      const newSlot: ClassSlot = {
        id: uid('slot'), termId: term.id, subjectId: occ.subjectId, day: weekdayOf(toDate), periodIndex: toPeriodIndex, span,
        weekType: term.weekMode === 'ab' ? weekTypeForDate(s, toDate, term) : 'all'
      };
      if (occ.room && occ.room !== subject.room) newSlot.roomOverride = occ.room;
      if (occ.teacher && occ.teacher !== subject.teacher) newSlot.teacherOverride = occ.teacher;
      if (scope === 'from') {
        newSlot.startDate = toDate;
        if (sourceSlot?.endDate) newSlot.endDate = sourceSlot.endDate;
      }
      s.slots.push(newSlot);
    });
    this.selection = null;
    this.activeCell = null;
    this.notify('Class copied.');
  }

  requestExtend(occ: Occurrence, newSpan: number): void {
    const maxSpan = getPeriodsForDate(this.data, occ.date).length - occ.periodIndex;
    const span = clamp(newSpan, 1, Math.max(1, maxSpan));
    if (span === occ.span) return;
    if (occ.source !== 'base' || !occ.slotId) { this.notify('Revert the one-off change first. Then you can change its length.'); return; }
    const name = this.subject(occ.subjectId)?.name ?? 'Class';
    this.scopePrompt = {
      title: `Change ${name} to ${span} period${span === 1 ? '' : 's'}?`, detail: `${fmtShortDate(occ.date)} · ${occ.span} → ${span} period${span === 1 ? '' : 's'}`,
      apply: (scope) => this.doExtend(occ, span, scope)
    };
  }

  private doExtend(occ: Occurrence, span: number, scope: Scope): void {
    this.mutate('Change class length', (s) => {
      const slot = s.slots.find((x) => x.id === occ.slotId);
      if (!slot) return;
      if (scope === 'date') {
        s.changes.push({ id: uid('chg'), type: 'extend', date: occ.date, slotId: occ.slotId, span, createdAt: Date.now() });
        return;
      }
      const target = scope === 'from' ? splitSlotAt(s, slot.id, occ.date) : slot;
      if (target) target.span = span;
    });
    this.selection = null;
    this.activeCell = null;
    this.notify('Class length changed.');
  }

  cancelOccurrence(occ: Occurrence): void {
    if (occ.source !== 'base' || !occ.slotId) { this.notify('Use Revert to undo this one-off change.'); return; }
    const exists = this.data.changes.some((c) => c.type === 'cancel' && c.date === occ.date && c.slotId === occ.slotId);
    if (exists) return;
    this.mutate('Cancel class for this date', (s) => {
      s.changes.push({ id: uid('chg'), type: 'cancel', date: occ.date, slotId: occ.slotId, createdAt: Date.now() });
    });
    this.notify('Class canceled for this date.');
  }

  requestDeleteOccurrences(occs: Occurrence[]): void {
    const unique = occs.filter((o, i, arr) => arr.findIndex((x) => x.key === o.key) === i && !o.canceled && !o.paused);
    if (!unique.length) { this.notify('There are no classes to delete in the selection.'); return; }
    if (unique.length === 1 && unique[0].source !== 'base') { this.revertOccurrence(unique[0]); return; }
    const title = unique.length === 1 ? `Delete ${this.subject(unique[0].subjectId)?.name ?? 'class'}?` : `Delete ${unique.length} classes?`;
    const detail = unique.length === 1 ? `${fmtShortDate(unique[0].date)} · ${this.timeLabel(unique[0])}` : 'Only the classes you selected will change.';
    this.scopePrompt = { title, detail, apply: (scope) => this.doDeleteMany(unique, scope) };
  }

  private doDeleteMany(occs: Occurrence[], scope: Scope): void {
    this.mutate(occs.length > 1 ? 'Delete classes' : 'Delete class', (s) => {
      for (const occ of occs) {
        if (occ.source !== 'base') {
          if (occ.changeId) s.changes = s.changes.filter((c) => c.id !== occ.changeId);
          continue;
        }
        const slot = s.slots.find((x) => x.id === occ.slotId);
        if (!slot) continue;
        if (scope === 'date') {
          const exists = s.changes.some((c) => c.type === 'cancel' && c.date === occ.date && c.slotId === slot.id);
          if (!exists) s.changes.push({ id: uid('chg'), type: 'cancel', date: occ.date, slotId: slot.id, createdAt: Date.now() });
        } else if (scope === 'from') {
          // Remove the whole series only when this date is its first occurrence.
          // Otherwise keep earlier weeks and end the series the day before this date.
          const term = activeTerm(s);
          let firstDate = slot.startDate && term && slot.startDate > term.startDate ? slot.startDate : (term?.startDate ?? occ.date);
          let guard = 0;
          while (slot.day && weekdayOf(firstDate) !== slot.day && guard < 8) { firstDate = addDays(firstDate, 1); guard++; }
          if (firstDate >= occ.date) removeSlotAndChanges(s, slot.id);
          else slot.endDate = addDays(occ.date, -1);
        } else {
          removeSlotAndChanges(s, slot.id);
        }
      }
    });
    this.selection = null;
    this.activeCell = null;
    this.panel = null;
    this.notify(occs.length > 1 ? 'Classes deleted.' : 'Class deleted.');
  }

  requestRoomChange(occ: Occurrence, room: string): void {
    if (occ.source !== 'base' || !occ.slotId) { this.notify('Revert the one-off change first. Then you can change the room.'); return; }
    const name = this.subject(occ.subjectId)?.name ?? 'Class';
    const clean = room.trim();
    this.scopePrompt = {
      title: `Change room for ${name}?`, detail: clean ? `New room: ${clean}` : 'Use the room saved on the subject.',
      apply: (scope) => this.doRoomChange(occ, clean, scope)
    };
  }

  private doRoomChange(occ: Occurrence, room: string, scope: Scope): void {
    this.mutate('Change room', (s) => {
      const slot = s.slots.find((x) => x.id === occ.slotId);
      const subject = s.subjects.find((x) => x.id === occ.subjectId);
      if (!slot || !subject) return;
      const override = room && room !== subject.room ? room : undefined;
      if (scope === 'date') {
        s.changes.push({ id: uid('chg'), type: 'room', date: occ.date, slotId: slot.id, room, createdAt: Date.now() });
      } else if (scope === 'from') {
        const target = splitSlotAt(s, slot.id, occ.date);
        if (target) target.roomOverride = override;
      } else {
        slot.roomOverride = override;
      }
    });
    this.notify('Room changed.');
  }

  requestTeacherChange(occ: Occurrence, teacher: string): void {
    if (occ.source !== 'base' || !occ.slotId) { this.notify('Revert the one-off change first. Then you can change the teacher.'); return; }
    const name = this.subject(occ.subjectId)?.name ?? 'Class';
    const clean = teacher.trim();
    this.scopePrompt = {
      title: `Change teacher for ${name}?`, detail: clean ? `New teacher: ${clean}` : 'Use the teacher saved on the subject.',
      apply: (scope) => this.doTeacherChange(occ, clean, scope)
    };
  }

  private doTeacherChange(occ: Occurrence, teacher: string, scope: Scope): void {
    this.mutate('Change teacher', (s) => {
      const slot = s.slots.find((x) => x.id === occ.slotId);
      const subject = s.subjects.find((x) => x.id === occ.subjectId);
      if (!slot || !subject) return;
      const override = teacher && teacher !== subject.teacher ? teacher : undefined;
      if (scope === 'date') {
        s.changes.push({ id: uid('chg'), type: 'substitute', date: occ.date, slotId: slot.id, teacher, createdAt: Date.now() });
      } else if (scope === 'from') {
        const target = splitSlotAt(s, slot.id, occ.date);
        if (target) target.teacherOverride = override;
      } else {
        slot.teacherOverride = override;
      }
    });
    this.notify('Teacher changed.');
  }

  openSwap(occ: Occurrence): void {
    this.contextMenu = null;
    if (occ.source !== 'base' || !occ.slotId) { this.notify('Revert the one-off change first. Then you can swap the class.'); return; }
    this.swapFor = occ;
  }

  swapOccurrences(occA: Occurrence, occB: Occurrence): void {
    if (!occA.slotId || !occB.slotId || occA.key === occB.key || occA.slotId === occB.slotId) return;
    if (occA.source !== 'base' || occB.source !== 'base') { this.notify('Only regular classes can swap. Revert one-off changes first.'); return; }
    this.mutate('Swap classes', (s) => {
      s.changes.push({
        id: uid('chg'), type: 'swap', date: occA.date, slotId: occA.slotId,
        swapDate: occB.date, swapSlotId: occB.slotId, createdAt: Date.now()
      });
    });
    this.swapFor = null;
    this.panel = null;
    this.notify('Classes swapped for those dates.');
  }

  revertOccurrence(occ: Occurrence): void {
    if (occ.changeId) this.revertChange(occ.changeId);
    else this.notify('This class has no one-off change to revert. Use Undo for series edits.');
  }

  revertChange(changeId: string): void {
    this.mutate('Revert change', (s) => { s.changes = s.changes.filter((c) => c.id !== changeId); });
    this.panel = null;
    this.notify('Change reverted.');
  }

  changeSubjectForOccurrences(occs: Occurrence[], subjectId: string): void {
    const subject = this.subject(subjectId);
    if (!subject) return;
    this.mutate('Change subject', (s) => {
      for (const occ of occs) {
        if (occ.source === 'base' || occ.source === 'override') {
          const slot = s.slots.find((x) => x.id === occ.slotId);
          if (slot) { slot.subjectId = subjectId; delete slot.roomOverride; delete slot.teacherOverride; }
        }
        if (occ.source === 'extra' && occ.changeId) {
          const change = s.changes.find((c) => c.id === occ.changeId);
          if (change) { change.subjectId = subjectId; change.room = subject.room; change.teacher = subject.teacher; }
        }
      }
      for (const c of s.changes) {
        if (c.type === 'room' && c.slotId && occs.some((o) => o.slotId === c.slotId && o.source === 'base')) delete c.room;
      }
    });
    this.notify(`Changed to ${subject.name}.`);
  }

  setSlotWeekType(slotId: string, weekType: 'all' | 'A' | 'B'): void {
    this.mutate('Change class weeks', (s) => {
      const slot = s.slots.find((x) => x.id === slotId);
      if (slot) slot.weekType = weekType;
    });
  }

  addHomeworkForOccurrence(occ: Occurrence): void {
    const subject = this.subject(occ.subjectId);
    if (!subject) return;
    const next = nextClassDateForSubject(this.data, occ.subjectId, occ.date);
    const taskId = this.addTask({
      title: `Homework: ${subject.name}`,
      subjectId: occ.subjectId,
      dueDate: next?.date ?? occ.date,
      dueTime: next?.start ?? '17:00',
      priority: 'medium',
      estimateMinutes: 30,
      notes: next ? `Due at the next ${subject.name} class.` : `There is no later ${subject.name} class this term, so this is due on the same day.`
    }, { silent: true });
    this.panel = { type: 'task', taskId };
    this.notify(next ? `Homework added. Due at the next class: ${fmtShortDate(next.date)}, ${next.start}.` : 'Homework added for the same day.');
  }

  // ---------------------------------------------------------------------------
  // Selection, copy, paste and duplicate
  // ---------------------------------------------------------------------------

  private selectionRect(): { anchorDate: string; focusDate: string; anchorPeriod: number; focusPeriod: number } | null {
    const sel = this.selection;
    if (!sel) return null;
    return {
      anchorDate: sel.anchor.date, focusDate: sel.focus.date,
      anchorPeriod: sel.anchor.periodIndex, focusPeriod: sel.focus.periodIndex
    };
  }

  selectionOccurrences(): Occurrence[] {
    const rect = this.selectionRect();
    if (!rect) return [];
    const start = rect.anchorDate <= rect.focusDate ? rect.anchorDate : rect.focusDate;
    const end = rect.anchorDate <= rect.focusDate ? rect.focusDate : rect.anchorDate;
    const p1 = Math.min(rect.anchorPeriod, rect.focusPeriod);
    const p2 = Math.max(rect.anchorPeriod, rect.focusPeriod);
    const out: Occurrence[] = [];
    let d = start;
    let guard = 0;
    while (d <= end && guard < 40) {
      for (const occ of activeOccurrences(getOccurrences(this.data, d))) {
        if (occ.periodIndex >= p1 && occ.periodIndex <= p2) out.push(occ);
      }
      d = addDays(d, 1);
      guard++;
    }
    return out;
  }

  selectDay(date: string, maxRows: number): void {
    const day = weekdayOf(date);
    this.selection = {
      anchor: { date, day, periodIndex: 0 },
      focus: { date, day, periodIndex: Math.max(0, maxRows - 1) }
    };
    this.activeCell = { date, day, periodIndex: 0 };
  }

  selectWeek(dates: string[], maxRows: number): void {
    if (!dates.length) return;
    const first = dates[0];
    const last = dates[dates.length - 1];
    this.selection = {
      anchor: { date: first, day: weekdayOf(first), periodIndex: 0 },
      focus: { date: last, day: weekdayOf(last), periodIndex: Math.max(0, maxRows - 1) }
    };
    this.activeCell = { date: first, day: weekdayOf(first), periodIndex: 0 };
  }

  private entriesFromOccurrences(occs: Occurrence[], anchorDate: string, anchorPeriod: number): ClipboardEntry[] {
    return occs.map((occ) => ({
      dayOffset: diffDays(occ.date, anchorDate), periodOffset: occ.periodIndex - anchorPeriod,
      span: occ.span, subjectId: occ.subjectId, room: occ.room, teacher: occ.teacher
    }));
  }

  copySelection(): void {
    const rect = this.selectionRect();
    if (!rect) { this.notify('Select a class or cells first.'); return; }
    const occs = this.selectionOccurrences();
    if (!occs.length) { this.notify('No classes in the selection to copy.'); return; }
    this.clipboard = this.entriesFromOccurrences(occs, rect.anchorDate, rect.anchorPeriod);
    this.clipboardAnchor = { day: weekdayOf(rect.anchorDate), periodIndex: rect.anchorPeriod };
    this.notify(`Copied ${occs.length} class${occs.length === 1 ? '' : 'es'}. Click a target cell and press Ctrl+V.`);
  }

  pasteClipboardAt(cell?: CellRef | null): void {
    if (!this.clipboard || !this.clipboard.length) { this.notify('Nothing to paste. Copy a class or cells first.'); return; }
    const target = cell ?? this.activeCell ?? { date: this.selectedDate, day: weekdayOf(this.selectedDate), periodIndex: 0 };
    this.pasteEntriesAt(this.clipboard, target.date, target.periodIndex, 0, 'Paste classes');
  }

  duplicateSelection(): void {
    const rect = this.selectionRect();
    if (!rect) { this.notify('Select a class, a day or the whole week first.'); return; }
    const occs = this.selectionOccurrences();
    if (!occs.length) { this.notify('No classes in the selection to duplicate.'); return; }
    const anchorDate = rect.anchorDate <= rect.focusDate ? rect.anchorDate : rect.focusDate;
    const anchorPeriod = Math.min(rect.anchorPeriod, rect.focusPeriod);
    this.pasteEntriesAt(this.entriesFromOccurrences(occs, anchorDate, anchorPeriod), anchorDate, anchorPeriod, 7, 'Duplicate classes');
  }

  private pasteEntriesAt(entries: ClipboardEntry[], baseDate: string, basePeriod: number, dayShift: number, label: string): void {
    let added = 0;
    let skipped = 0;
    this.mutate(label, (s) => {
      const term = activeTerm(s);
      if (!term) return;
      for (const e of entries) {
        const subject = s.subjects.find((x) => x.id === e.subjectId);
        if (!subject) { skipped++; continue; }
        const date = addDays(baseDate, dayShift + e.dayOffset);
        if (date < term.startDate || date > term.endDate) { skipped++; continue; }
        const periods = getPeriodsForDate(s, date);
        const pi = basePeriod + e.periodOffset;
        if (pi < 0 || pi >= periods.length) { skipped++; continue; }
        const span = clamp(e.span, 1, periods.length - pi);
        const occupied = activeOccurrences(getOccurrences(s, date)).some((o) => pi < o.periodIndex + o.span && pi + span > o.periodIndex);
        if (occupied) { skipped++; continue; }
        const slot: ClassSlot = {
          id: uid('slot'), termId: term.id, subjectId: subject.id, day: weekdayOf(date), periodIndex: pi, span,
          weekType: term.weekMode === 'ab' ? weekTypeForDate(s, date, term) : 'all'
        };
        if (e.room && e.room !== subject.room) slot.roomOverride = e.room;
        if (e.teacher && e.teacher !== subject.teacher) slot.teacherOverride = e.teacher;
        s.slots.push(slot);
        added++;
      }
    });
    this.selection = null;
    this.activeCell = null;
    if (added === 0) this.notify('No classes were pasted. The target cells are occupied or outside the term.');
    else this.notify(`${label === 'Paste classes' ? 'Pasted' : 'Duplicated'} ${added} class${added === 1 ? '' : 'es'}${skipped ? `, skipped ${skipped} occupied` : ''}.`);
  }

  deleteSelection(): void {
    const occs = this.selectionOccurrences();
    if (!occs.length) { this.notify('There are no classes in the selection to delete.'); return; }
    this.requestDeleteOccurrences(occs);
  }

  // ---------------------------------------------------------------------------
  // Tasks
  // ---------------------------------------------------------------------------

  task(id: string | null | undefined): Task | undefined {
    return this.data.tasks.find((t) => t.id === id);
  }

  addTask(input: Partial<Task> & { title: string }, opts: { silent?: boolean } = {}): string {
    const id = uid('task');
    const task: Task = {
      id, title: input.title.trim() || 'Untitled task', subjectId: input.subjectId ?? '',
      dueDate: input.dueDate || todayISO(), dueTime: input.dueTime || '17:00',
      priority: input.priority ?? 'medium', estimateMinutes: clamp(Math.round(input.estimateMinutes ?? 25), 5, 600),
      subtasks: (input.subtasks ?? []).map((st) => ({ id: st.id || uid('sub'), title: st.title, done: !!st.done })),
      done: false, repeat: input.repeat ?? 'none', remindMinutes: input.remindMinutes ?? null,
      scheduledDate: input.scheduledDate ?? null, scheduledStart: input.scheduledStart ?? null,
      scheduledMinutes: input.scheduledMinutes ?? null, spentMinutes: input.spentMinutes ?? 0,
      notes: input.notes ?? '', createdAt: Date.now()
    };
    this.mutate('Add task', (s) => { s.tasks.push(task); });
    if (!opts.silent) this.notify('Task added.');
    return id;
  }

  updateTask(taskId: string, patch: Partial<Task>): void {
    const clean = clone($state.snapshot(patch));
    this.mutate('Update task', (s) => {
      const task = s.tasks.find((t) => t.id === taskId);
      if (!task) return;
      Object.assign(task, clean);
      if (!task.title.trim()) task.title = 'Untitled task';
      task.estimateMinutes = clamp(Math.round(task.estimateMinutes) || 25, 5, 600);
    });
  }

  toggleTaskDone(taskId: string): void {
    const original = this.task(taskId);
    if (!original) return;
    const wasDone = original.done;
    let nextId: string | null = null;
    this.mutate(wasDone ? 'Reopen task' : 'Complete task', (s) => {
      const task = s.tasks.find((t) => t.id === taskId);
      if (!task) return;
      if (!task.done) {
        task.done = true;
        task.completedAt = new Date().toISOString();
        if (task.repeat !== 'none') {
          const copy = clone($state.snapshot(task)) as Task;
          copy.id = uid('task');
          copy.dueDate = nextRepeatDate(task.dueDate, task.repeat);
          copy.done = false;
          delete copy.completedAt;
          copy.subtasks = task.subtasks.map((st) => ({ id: uid('sub'), title: st.title, done: false }));
          copy.scheduledDate = null;
          copy.scheduledStart = null;
          copy.scheduledMinutes = null;
          copy.spentMinutes = 0;
          copy.createdAt = Date.now();
          s.tasks.push(copy);
          nextId = copy.id;
        }
      } else {
        task.done = false;
        delete task.completedAt;
      }
    });
    if (wasDone) this.notify('Task reopened.');
    else if (nextId) this.notify('Task done. The next repeat is on your list.');
    else this.notify('Task done.');
  }

  deleteTask(taskId: string): void {
    const task = this.task(taskId);
    if (!task) return;
    this.mutate('Delete task', (s) => {
      s.tasks = s.tasks.filter((t) => t.id !== taskId);
      if (s.timer.taskId === taskId) s.timer.taskId = null;
    });
    if (this.panel?.type === 'task' && this.panel.taskId === taskId) this.panel = null;
    this.notify(`Deleted “${task.title}”.`, { actionLabel: 'Undo', action: () => this.undo() });
  }

  scheduleTask(taskId: string, date: string, startMin: number, minutes?: number): { ok: boolean; reason?: string } {
    const task = this.task(taskId);
    if (!task) return { ok: false, reason: 'Task not found.' };
    const dur = clamp(Math.round(minutes ?? task.estimateMinutes ?? 25), 5, 600);
    const check = scheduleTaskAt(this.data, task, date, startMin, dur);
    if (!check.ok) return check;
    this.mutate('Schedule task', (s) => {
      const t = s.tasks.find((x) => x.id === taskId);
      if (!t) return;
      t.scheduledDate = date;
      t.scheduledStart = minToTime(startMin);
      t.scheduledMinutes = dur;
    });
    this.notify(`“${task.title}” planned for ${fmtShortDate(date)} at ${minToTime(startMin)}.`);
    return { ok: true };
  }

  scheduleTaskFromSuggestion(taskId: string, slot: { date: string; start: string; minutes: number }): void {
    this.scheduleTask(taskId, slot.date, timeToMin(slot.start), slot.minutes);
  }

  unscheduleTask(taskId: string): void {
    this.mutate('Unschedule task', (s) => {
      const t = s.tasks.find((x) => x.id === taskId);
      if (!t) return;
      t.scheduledDate = null; t.scheduledStart = null; t.scheduledMinutes = null;
    });
    this.notify('Task taken off the timetable.');
  }

  suggestionsForTask(taskId: string) {
    const task = this.task(taskId);
    return task ? suggestFreeSlots(this.data, task, this.data.tasks, 3) : [];
  }

  // ---------------------------------------------------------------------------
  // Focus timer
  // ---------------------------------------------------------------------------

  currentPreset(): TimerPreset {
    return this.data.timerPresets.find((p) => p.id === this.data.timer.presetId) ?? this.data.timerPresets[0];
  }

  private phaseSeconds(preset: TimerPreset, phase: TimerPhase): number {
    if (phase === 'focus') return preset.focusMin * 60;
    if (phase === 'break') return preset.breakMin * 60;
    return preset.longBreakMin * 60;
  }

  timerRemaining(now = this.now): number {
    const t = this.data.timer;
    if (t.status === 'running' && t.endsAt) return Math.max(0, Math.ceil((t.endsAt - now) / 1000));
    if (t.status === 'paused') return Math.max(0, Math.ceil(t.remainingSec));
    return Math.max(0, t.phase === 'focus' ? this.phaseSeconds(this.currentPreset(), 'focus') : Math.ceil(t.remainingSec));
  }

  timerProgress(now = this.now): number {
    const t = this.data.timer;
    const total = Math.max(1, t.phase === 'focus' && t.status === 'idle' ? this.phaseSeconds(this.currentPreset(), 'focus') : t.durationSec);
    return clamp(1 - this.timerRemaining(now) / total, 0, 1);
  }

  setTimerPreset(presetId: string): void {
    if (this.data.timer.status !== 'idle') { this.notify('Finish or reset the current timer first.'); return; }
    if (!this.data.timerPresets.some((p) => p.id === presetId)) return;
    this.mutate('Change timer preset', (s) => {
      s.timer = idleTimerForPreset(s.timerPresets.find((p) => p.id === presetId) ?? s.timerPresets[0], s.timer.taskId);
    }, { history: false });
    this.timerDirty = true;
  }

  saveTimerPreset(preset: TimerPreset): void {
    const clean: TimerPreset = {
      ...clone($state.snapshot(preset)), name: preset.name.trim() || 'Custom',
      focusMin: clamp(Math.round(preset.focusMin), 5, 180), breakMin: clamp(Math.round(preset.breakMin), 1, 60),
      longBreakMin: clamp(Math.round(preset.longBreakMin), 5, 90), longBreakEvery: clamp(Math.round(preset.longBreakEvery), 2, 8)
    };
    const wasEmpty = !clean.id;
    if (wasEmpty) clean.id = uid('preset');
    this.mutate('Save timer preset', (s) => {
      const idx = s.timerPresets.findIndex((p) => p.id === clean.id);
      if (idx >= 0) s.timerPresets[idx] = clean; else s.timerPresets.push(clean);
    });
    if (wasEmpty && this.data.timer.status === 'idle') this.setTimerPreset(clean.id);
    this.notify('Timer preset saved.');
  }

  deleteTimerPreset(presetId: string): void {
    if (this.data.timerPresets.length <= 1) { this.notify('Keep at least one timer preset.'); return; }
    const fallback = this.data.timerPresets.find((p) => p.id !== presetId)!;
    this.mutate('Delete timer preset', (s) => {
      s.timerPresets = s.timerPresets.filter((p) => p.id !== presetId);
      if (s.timer.presetId === presetId) s.timer = idleTimerForPreset(s.timerPresets.find((p) => p.id === fallback.id) ?? s.timerPresets[0], s.timer.taskId);
    });
    this.timerDirty = true;
    this.notify('Timer preset deleted.');
  }

  setTimerTask(taskId: string | null): void {
    this.mutate('Link timer task', (s) => { s.timer.taskId = taskId; }, { history: false });
    this.timerDirty = true;
  }

  requestStartTimer(): void {
    const t = this.data.timer;
    if (t.status === 'running') return;
    const now = Date.now();
    const remaining = t.status === 'paused' ? t.remainingSec : t.phase === 'focus' ? this.phaseSeconds(this.currentPreset(), 'focus') : t.remainingSec;
    if (t.phase === 'focus' && remaining > 55) {
      const next = nextClassStartAfter(this.data, now);
      const endAt = now + Math.round(remaining * 1000);
      if (next && endAt > next.startMs + 5000) {
        const untilSec = Math.floor((next.startMs - now) / 1000);
        if (untilSec > 30) {
          this.timerConflict = {
            className: this.subject(next.occ.subjectId)?.name ?? 'Class', room: next.occ.room, startAt: next.startMs, endAt,
            shortenSec: Math.max(30, Math.min(remaining - 1, untilSec - 30))
          };
          return;
        }
      }
    }
    this.startTimer();
  }

  startTimer(): void {
    const now = Date.now();
    this.timerConflict = null;
    this.mutate('Start timer', (s) => {
      const t = s.timer;
      if (t.status === 'running') return;
      const preset = s.timerPresets.find((p) => p.id === t.presetId) ?? s.timerPresets[0];
      let rem = t.status === 'paused' ? t.remainingSec : t.phase === 'focus' ? preset.focusMin * 60 : t.remainingSec;
      if (rem <= 0) rem = t.phase === 'focus' ? preset.focusMin * 60 : t.phase === 'break' ? preset.breakMin * 60 : preset.longBreakMin * 60;
      if (t.status !== 'paused') t.durationSec = rem;
      t.remainingSec = rem;
      // Keep millisecond precision so pausing and resuming never adds a second.
      t.endsAt = now + Math.max(1, Math.round(rem * 1000));
      t.status = 'running';
    }, { history: false });
    this.timerDirty = true;
  }

  shortenAndStartTimer(): void {
    const conflict = this.timerConflict;
    if (!conflict) return;
    const now = Date.now();
    const sec = conflict.shortenSec;
    this.timerConflict = null;
    this.mutate('Shorten timer', (s) => {
      const t = s.timer;
      t.phase = 'focus';
      t.durationSec = sec;
      t.remainingSec = sec;
      t.endsAt = now + sec * 1000;
      t.status = 'running';
    }, { history: false });
    this.timerDirty = true;
  }

  keepTimerAndStart(): void {
    this.timerConflict = null;
    this.startTimer();
  }

  cancelTimerConflict(): void {
    this.timerConflict = null;
  }

  pauseTimer(): void {
    const t = this.data.timer;
    if (t.status !== 'running' || !t.endsAt) return;
    const now = Date.now();
    // Store the exact remaining time (to the millisecond) instead of rounding to
    // whole seconds, so pause/resume keeps the same end time.
    const remaining = Math.max(0.001, Math.round(t.endsAt - now) / 1000);
    this.mutate('Pause timer', (s) => {
      s.timer.remainingSec = remaining;
      s.timer.endsAt = null;
      s.timer.status = 'paused';
    }, { history: false });
    this.timerDirty = true;
  }

  addFiveMinutes(): void {
    this.mutate('Add five minutes', (s) => {
      const t = s.timer;
      if (t.status === 'idle' && t.phase === 'focus') {
        t.durationSec = this.phaseSeconds(s.timerPresets.find((p) => p.id === t.presetId) ?? s.timerPresets[0], 'focus');
        t.remainingSec = t.durationSec;
      }
      t.durationSec += 300;
      t.remainingSec += 300;
      if (t.status === 'running' && t.endsAt) t.endsAt += 300_000;
    }, { history: false });
    this.timerDirty = true;
    this.notify('Five minutes added.');
  }

  /** End the focus phase and start the right break. */
  private finishFocus(s: AppState, atMs: number, remainingAtEnd: number): void {
    const t = s.timer;
    const preset = s.timerPresets.find((p) => p.id === t.presetId) ?? s.timerPresets[0];
    const elapsed = clamp(Math.round(t.durationSec - remainingAtEnd), 0, t.durationSec);
    // Same deterministic id Rust uses for a phase ending at `atMs`, so a focus
    // session is only ever credited once even if both sides race at the deadline.
    const sessionId = `session_${Math.round(atMs).toString(16)}`;
    const alreadyAccounted = s.sessions.some((x) => x.id === sessionId);
    if (elapsed > 0 && !alreadyAccounted) {
      const task = s.tasks.find((x) => x.id === t.taskId);
      if (task) {
        const mins = Math.round((elapsed / 60) * 10) / 10;
        task.spentMinutes = Math.round((task.spentMinutes + mins) * 10) / 10;
        s.sessions.push({ id: sessionId, date: isoFromMs(atMs), minutes: mins, subjectId: task.subjectId, taskId: task.id });
        if (s.sessions.length > 600) s.sessions.splice(0, s.sessions.length - 600);
      }
    }
    t.round = Math.min(99, t.round + 1);
    t.lastFinishedAt = atMs;
    const long = t.round >= preset.longBreakEvery;
    t.phase = long ? 'longBreak' : 'break';
    const sec = (long ? preset.longBreakMin : preset.breakMin) * 60;
    t.durationSec = sec;
    t.remainingSec = sec;
    t.status = 'running';
    t.endsAt = atMs + sec * 1000;
  }

  private endBreak(s: AppState, longBreak: boolean): void {
    const t = s.timer;
    const preset = s.timerPresets.find((p) => p.id === t.presetId) ?? s.timerPresets[0];
    if (longBreak) t.round = 0;
    t.phase = 'focus';
    t.durationSec = preset.focusMin * 60;
    t.remainingSec = t.durationSec;
    t.status = 'idle';
    t.endsAt = null;
  }

  skipTimer(): void {
    const now = Date.now();
    if (this.data.timer.status === 'idle') return;
    this.mutate('Skip timer phase', (s) => {
      const t = s.timer;
      if (t.phase === 'focus') {
        const rem = t.status === 'running' && t.endsAt ? Math.max(0, Math.ceil((t.endsAt - now) / 1000)) : t.remainingSec;
        this.finishFocus(s, now, rem);
      } else {
        this.endBreak(s, t.phase === 'longBreak');
      }
    }, { history: false });
    this.timerDirty = true;
    this.notify(this.data.timer.phase === 'focus' ? 'Break skipped. Ready for the next focus session.' : 'Focus skipped. Break started.');
  }

  resetTimer(): void {
    this.mutate('Reset timer', (s) => {
      s.timer = idleTimerForPreset(s.timerPresets.find((p) => p.id === s.timer.presetId) ?? s.timerPresets[0], s.timer.taskId);
    }, { history: false });
    this.timerDirty = true;
    this.notify('Timer reset.');
  }

  /** Move through timer phases using absolute end times, so sleep and lag stay accurate. */
  private advanceTimer(now: number): void {
    const t = this.data.timer;
    if (t.status !== 'running' || !t.endsAt || now < t.endsAt) return;
    this.mutate('Timer phase finished', (s) => {
      let guard = 0;
      while (s.timer.status === 'running' && s.timer.endsAt !== null && now >= s.timer.endsAt && guard < 6) {
        const at = s.timer.endsAt;
        if (s.timer.phase === 'focus') {
          this.finishFocus(s, at, 0);
        } else {
          this.endBreak(s, s.timer.phase === 'longBreak');
        }
        guard++;
      }
    }, { history: false });
  }

  // ---------------------------------------------------------------------------
  // Local data, backups, import and setup
  // ---------------------------------------------------------------------------

  async loadBackups(): Promise<void> {
    this.backupsLoading = true;
    try {
      if (isTauri()) {
        this.backups = await invoke<BackupInfo[]>('list_backups');
      } else {
        this.backups = this.localBackups().map(({ json: _json, ...info }) => info);
      }
    } catch (err) {
      console.error('Could not list backups:', err);
      this.backups = [];
    } finally {
      this.backupsLoading = false;
    }
  }

  async createBackup(): Promise<void> {
    try {
      if (isTauri()) {
        await invoke('create_backup', { kind: 'manual' });
      } else {
        const json = JSON.stringify($state.snapshot(this.data));
        const list = this.localBackups();
        list.unshift({ id: Date.now(), createdAt: new Date().toISOString(), day: todayISO(), kind: 'manual', size: json.length, json });
        localStorage.setItem(BACKUP_KEY, JSON.stringify(list.slice(0, 80)));
      }
      await this.loadBackups();
      this.notify('Backup created.');
    } catch (err) {
      this.notify('Could not create a backup: ' + String(err));
    }
  }

  async restoreBackup(id: number): Promise<void> {
    try {
      let json: string;
      if (isTauri()) {
        json = await invoke<string>('restore_backup', { id });
      } else {
        const list = this.localBackups();
        const found = list.find((b) => b.id === id);
        if (!found) throw new Error('That backup no longer exists.');
        const current = JSON.stringify($state.snapshot(this.data));
        list.unshift({ id: Date.now(), createdAt: new Date().toISOString(), day: todayISO(), kind: 'before-restore', size: current.length, json: current });
        localStorage.setItem(BACKUP_KEY, JSON.stringify(list.slice(0, 80)));
        localStorage.setItem(LOCAL_KEY, found.json);
        json = found.json;
      }
      this.replaceStateFromJson(json, 'Restore backup');
      await this.loadBackups();
      this.notify('Backup restored. The previous data was saved as a backup too.');
    } catch (err) {
      this.notify('Could not restore the backup: ' + String(err));
    }
  }

  /** Make a recoverable copy before a timetable-only replacement; failure aborts the import. */
  /** Reset all current data and settings to first-run state. A backup of the old data is kept first. */
  async resetEverything(): Promise<void> {
    try {
      await this.flushSave();
      const before = this.snapshot();
      if (isTauri()) {
        await invoke('create_backup', { kind: 'before-reset' });
      } else {
        const list = this.localBackups();
        list.unshift({ id: Date.now(), createdAt: new Date().toISOString(), day: todayISO(), kind: 'before-reset', size: before.length, json: before });
        localStorage.setItem(BACKUP_KEY, JSON.stringify(list.slice(0, 80)));
      }
      const wasStartOnLogin = this.data.settings.startOnLogin;
      const fresh = createEmptyState(todayISO(), this.lang);
      fresh.revision = this.data.revision + 1;
      this.data = fresh;
      this.timerDirty = false;
      this.timerSyncPending = false;
      this.undoStack = [];
      this.redoStack = [];
      this.undoCount = 0;
      this.redoCount = 0;
      this.closeTransientUi();
      this.applyUiFromData(fresh.ui);
      if (isTauri()) {
        void invoke('set_keep_in_tray', { keep: fresh.settings.keepInTray }).catch(() => undefined);
        void invoke('set_webview_idle_timeout', { minutes: fresh.settings.webViewIdleTimeoutMin }).catch(() => undefined);
        await invoke('ai_clear_key').catch(() => undefined);
        if (wasStartOnLogin) {
          try {
            const mod = await import('@tauri-apps/plugin-autostart');
            await mod.disable();
          } catch { /* ignore */ }
        }
      }
      await this.saveNow();
      await this.loadBackups();
      this.notify('Everything was reset. A backup of the old data was kept.');
    } catch (err) {
      this.notify('Could not reset: ' + String(err));
    }
  }

  /** Make a recoverable copy before a timetable-only replacement; failure aborts the import. */
  async createTimetableImportBackup(): Promise<void> {
    await this.flushSave();
    if (this.saved === 'error' || this.data.revision !== this.lastSavedRevision) {
      throw new Error('Scaphe could not save the current data, so no import was made. Try again after saving succeeds.');
    }
    if (isTauri()) {
      await invoke<BackupInfo>('create_backup', { kind: 'manual' });
    } else {
      const json = JSON.stringify($state.snapshot(this.data));
      const list = this.localBackups();
      list.unshift({ id: Date.now(), createdAt: new Date().toISOString(), day: todayISO(), kind: 'manual', size: json.length, json });
      localStorage.setItem(BACKUP_KEY, JSON.stringify(list.slice(0, 80)));
    }
    await this.loadBackups();
  }

  replaceStateFromJson(json: string, label = 'Import data', after?: () => void): void {
    let parsed: unknown;
    try { parsed = JSON.parse(json); } catch { this.notify('That file is not valid JSON.'); return; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { this.notify('That file does not contain Scaphe data.'); return; }
    const before = this.snapshot();
    const restored = hydrateState(parsed);
    restored.setupComplete = true;
    restored.revision = this.data.revision + 1;
    this.undoStack.push(before);
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this.undoCount = this.undoStack.length;
    this.redoCount = 0;
    this.data = restored;
    this.timerDirty = false;
    this.closeTransientUi();
    this.setDateInternal(todayISO());
    this.view = 'week';
    this.previousView = 'today';
    this.timetableView = 'week';
    this.persistUi();
    if (after) after();
    this.notify(label + ' complete.');
  }

  completeSetup(state: AppState): void {
    const next = hydrateState(clone($state.snapshot(state)));
    next.setupComplete = true;
    next.revision = this.data.revision + 1;
    this.data = next;
    this.timerDirty = false;
    this.undoStack = [];
    this.redoStack = [];
    this.undoCount = 0;
    this.redoCount = 0;
    this.view = 'week';
    this.previousView = 'today';
    this.timetableView = 'week';
    this.setDateInternal(todayISO());
    this.closeTransientUi();
    this.persistUi();
  }

  async loadSample(): Promise<void> {
    const state = await finalizeSampleState(createSampleState(todayISO(), this.lang));
    this.completeSetup(state);
    this.notify(t(this.lang, 'Sample timetable loaded. Everything can be edited.'));
  }

  /** Switch between English and Vietnamese. Template data swaps to the matching sample; custom data stays. */
  async setLanguage(lang: Lang): Promise<void> {
    if (this.lang === lang) return;
    if (isTemplateState(this.data)) {
      const keep = clone($state.snapshot(this.data.settings));
      const state = await finalizeSampleState(createSampleState(todayISO(), lang));
      state.settings = {
        ...state.settings,
        ...keep,
        language: lang,
        defaultScheduleId: state.bellSchedules.some((b) => b.id === keep.defaultScheduleId)
          ? keep.defaultScheduleId
          : state.settings.defaultScheduleId
      };
      this.completeSetup(state);
      this.notify(t(lang, lang === 'vi' ? 'Switched to Vietnamese and loaded the Vietnamese sample timetable.' : 'Switched to English and loaded the English sample timetable.'));
    } else {
      this.updateSettings({ language: lang });
      this.notify(t(lang, lang === 'vi' ? 'Switched to Vietnamese. Your timetable is unchanged.' : 'Switched to English. Your timetable is unchanged.'));
    }
  }

  applyTimetableImport(draft: TimetableImportDraft): void {
    this.mutate('Import timetable', (state) => applyTimetableImport(state, draft));
    this.notify('Timetable imported. Other data was kept.', {
      actionLabel: t(this.lang, 'Undo'),
      action: () => this.undo()
    });
  }

  applyImport(payload: { subjects?: Subject[]; slots?: ClassSlot[]; exams?: Exam[]; changes?: CalendarChange[] }): void {
    const cleanSubjects = clone($state.snapshot(payload.subjects ?? []));
    const cleanSlots = clone($state.snapshot(payload.slots ?? []));
    const cleanExams = clone($state.snapshot(payload.exams ?? []));
    const cleanChanges = clone($state.snapshot(payload.changes ?? []));
    this.mutate('Import data', (s) => {
      const existingSubIds = new Set(s.subjects.map((x) => x.id));
      const existingNames = new Set(s.subjects.map((x) => x.name.toLowerCase()));
      for (const sub of cleanSubjects) {
        if (!existingSubIds.has(sub.id) && !existingNames.has(sub.name.toLowerCase())) {
          s.subjects.push(sub); existingSubIds.add(sub.id); existingNames.add(sub.name.toLowerCase());
        }
      }
      const existingSlotKeys = new Set(s.slots.map((sl) => `${sl.termId}|${sl.subjectId}|${sl.day}|${sl.periodIndex}|${sl.weekType}`));
      for (const slot of cleanSlots) {
        const key = `${slot.termId}|${slot.subjectId}|${slot.day}|${slot.periodIndex}|${slot.weekType}`;
        if (!existingSlotKeys.has(key)) { s.slots.push(slot); existingSlotKeys.add(key); }
      }
      for (const exam of cleanExams) if (!s.exams.some((e) => e.id === exam.id)) s.exams.push(exam);
      for (const change of cleanChanges) if (!s.changes.some((c) => c.id === change.id)) s.changes.push(change);
    });
  }

  // ---------------------------------------------------------------------------
  // Motivation lines, search and panels
  // ---------------------------------------------------------------------------

  addMotivationLine(set: keyof Motivation, text: string): void {
    const clean = text.trim();
    if (!clean) return;
    this.mutate('Add motivation line', (s) => {
      s.motivation[set].push({ id: uid('mot'), text: clean, enabled: true });
    });
  }

  updateMotivationLine(set: keyof Motivation, id: string, patch: Partial<MotivationLine>): void {
    this.mutate('Update motivation line', (s) => {
      const line = s.motivation[set].find((l) => l.id === id);
      if (!line) return;
      if (patch.text !== undefined) {
        const clean = patch.text.trim();
        if (!clean) { s.motivation[set] = s.motivation[set].filter((l) => l.id !== id); return; }
        line.text = clean;
      }
      if (patch.enabled !== undefined) line.enabled = patch.enabled;
    });
  }

  deleteMotivationLine(set: keyof Motivation, id: string): void {
    this.mutate('Delete motivation line', (s) => {
      s.motivation[set] = s.motivation[set].filter((l) => l.id !== id);
    });
  }

  openOccurrence(occ: Occurrence): void {
    this.contextMenu = null;
    this.panel = { type: 'class', occurrenceKey: occ.key };
  }

  openTask(taskId: string): void {
    this.contextMenu = null;
    this.panel = { type: 'task', taskId };
  }

  openSubjectEditor(subjectId?: string): void {
    this.setSettingsTab('subjects');
    this.view = 'settings';
    this.subjectEditorRequest = { subjectId };
  }

  openSearch(): void {
    this.panel = null;
    this.contextMenu = null;
    this.searchOpen = true;
  }

  closeSearch(): void {
    this.searchOpen = false;
    this.searchQuery = '';
  }

  toggleTheme(): void {
    this.updateSettings({ theme: this.theme === 'dark' ? 'light' : 'dark' });
  }

  closePanel(): void {
    this.panel = null;
  }

  openSearchResult(result: SearchResult): void {
    this.searchQuery = '';
    if (result.kind === 'class' && result.date) {
      const key = result.id.startsWith('class:') ? result.id.slice(6) : '';
      const occ = this.occurrenceByKey(key);
      this.selectDate(result.date);
      this.view = 'week';
      this.timetableView = 'week';
      if (occ) this.panel = { type: 'class', occurrenceKey: occ.key };
    } else if (result.kind === 'task' && result.taskId) {
      this.view = 'tasks';
      this.panel = { type: 'task', taskId: result.taskId };
    } else if (result.kind === 'exam') {
      this.view = 'settings';
      this.setSettingsTab('planner');
    }
  }
}

export const app = new StudyStore();
