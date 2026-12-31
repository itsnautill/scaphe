import { addDays, DAY_SHORT, uid, weekdayOf } from './date';
import { t } from './i18n';
import type { AppState, BellSchedule, ClassSlot, Period, Subject, Weekday } from './types';

export interface ImportedPeriod {
  sourceId: string;
  label: string;
  start: string;
  end: string;
  isBreak: boolean;
}

export interface ImportedSubject {
  sourceId: string;
  name: string;
  room: string;
  color: string;
}

export interface ImportedCell {
  day: string;
  periodId: string;
  subjectId: string;
}

/** Normalized, previewable timetable-only payload shared by all import sources. */
export interface TimetableImportDraft {
  sourceName: string;
  sourceVersion?: number;
  days: string[];
  dayLabels: Record<string, string>;
  periods: ImportedPeriod[];
  subjects: ImportedSubject[];
  cells: ImportedCell[];
  skippedCells: number;
  skippedBreakCells: number;
  warnings: string[];
}

const VALID_DAYS = new Set(DAY_SHORT);
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const HEX_RE = /^#(?:[\da-f]{3}|[\da-f]{6})$/i;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function requiredString(value: unknown, what: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${what} is missing or invalid.`);
  return value.trim();
}

function minutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

function oklchHex(lightness: number, chroma: number, hue: number): string {
  const angle = (((hue % 360) + 360) % 360) * Math.PI / 180;
  let C = Math.max(0, chroma);
  let rgb = [0, 0, 0];
  const linearToSrgb = (value: number) => value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
  for (let step = 0; step < 14; step++) {
    const a = C * Math.cos(angle);
    const b = C * Math.sin(angle);
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
    rgb = [
      linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
      linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
      linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
    ];
    if (rgb.every((channel) => channel >= -0.0005 && channel <= 1.0005)) break;
    C *= 0.92;
  }
  return `#${rgb.map((channel) => Math.round(Math.max(0, Math.min(1, channel)) * 255).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function hexRgb(value: string): [number, number, number] {
  const hex = normalizeHex(value).slice(1);
  return [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number];
}

function luminance(value: string): number {
  return hexRgb(value).map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
}

function contrast(one: string, two: string): number {
  const a = luminance(one);
  const b = luminance(two);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Match Flip's light-theme subject fill while keeping its stored OKLCH hue. */
function hueToHex(hue: number): string {
  let fill = oklchHex(0.93, 0.045, hue);
  let ink = contrast(fill, '#1B140E') >= contrast(fill, '#FFF9F1') ? '#1B140E' : '#FFF9F1';
  for (let pass = 0; pass < 20 && contrast(fill, ink) < 7; pass++) {
    fill = oklchHex(0.93 - pass * 0.01, 0.045, hue);
    ink = contrast(fill, '#1B140E') >= contrast(fill, '#FFF9F1') ? '#1B140E' : '#FFF9F1';
  }
  return fill;
}

function normalizeHex(value: string): string {
  if (!HEX_RE.test(value)) throw new Error('A subject has a colour that is not a valid hex colour.');
  const hex = value.slice(1);
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex}`.toUpperCase();
}

/** Parse Flip's v1/v2 board shape without ever mutating its source data. */
export function parseFlipBoard(raw: string, sourceName = 'board.json'): TimetableImportDraft {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new Error('This file is not valid JSON. Choose a valid Flip board.json file.'); }
  if (!record(parsed)) throw new Error('This file does not contain a Flip timetable.');

  const version = parsed.version === undefined ? 2 : Number(parsed.version);
  if (version !== 1 && version !== 2) throw new Error(`Flip board version ${String(parsed.version)} is not supported.`);
  if (!Array.isArray(parsed.days) || !Array.isArray(parsed.periods) || !Array.isArray(parsed.subjects) || !record(parsed.cells)) {
    throw new Error('This file is missing Flip timetable days, periods, subjects or cells.');
  }

  const warnings: string[] = [];
  const days: string[] = [];
  for (const value of parsed.days) {
    if (typeof value !== 'string' || !VALID_DAYS.has(value)) {
      warnings.push(`Ignored an invalid weekday (${String(value)}).`);
      continue;
    }
    if (days.includes(value)) {
      warnings.push(`The repeated ${value} column was counted once.`);
      continue;
    }
    days.push(value);
  }

  const periods: ImportedPeriod[] = [];
  const periodIds = new Set<string>();
  for (const [index, item] of parsed.periods.entries()) {
    if (!record(item)) throw new Error(`Period ${index + 1} is not a valid Flip period.`);
    const sourceId = requiredString(item.id, `Period ${index + 1} ID`);
    if (periodIds.has(sourceId)) throw new Error(`Flip has more than one period with ID “${sourceId}”.`);
    periodIds.add(sourceId);
    const start = requiredString(item.start, `Start time for period ${index + 1}`);
    const end = requiredString(item.end, `End time for period ${index + 1}`);
    if (!TIME_RE.test(start) || !TIME_RE.test(end) || minutes(end) <= minutes(start)) {
      throw new Error(`Period ${index + 1} needs valid 24-hour times, with the end after the start.`);
    }
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : `Period ${index + 1}`;
    periods.push({ sourceId, label, start, end, isBreak: item.break === true });
  }

  const subjects: ImportedSubject[] = [];
  const subjectIds = new Set<string>();
  for (const [index, item] of parsed.subjects.entries()) {
    if (!record(item)) throw new Error(`Subject ${index + 1} is not valid.`);
    const sourceId = requiredString(item.id, `Subject ${index + 1} ID`);
    if (subjectIds.has(sourceId)) throw new Error(`Flip has more than one subject with ID “${sourceId}”.`);
    subjectIds.add(sourceId);
    const name = requiredString(item.name, `Name for subject ${index + 1}`);
    let color: string;
    if (version === 1) {
      color = normalizeHex(requiredString(item.color, `Colour for ${name}`));
    } else if (typeof item.hue === 'number' && Number.isFinite(item.hue)) {
      color = hueToHex(item.hue);
    } else {
      throw new Error(`Subject “${name}” has no valid OKLCH hue.`);
    }
    subjects.push({
      sourceId,
      name,
      room: typeof item.room === 'string' ? item.room.trim() : '',
      color
    });
  }

  let skippedCells = 0;
  let skippedBreakCells = 0;
  const breakIds = new Set(periods.filter((period) => period.isBreak).map((period) => period.sourceId));
  const cells: ImportedCell[] = [];
  for (const [key, subjectId] of Object.entries(parsed.cells)) {
    const day = days.find((candidate) => key.startsWith(`${candidate}-`));
    const periodId = day ? key.slice(day.length + 1) : '';
    if (!day || !periodIds.has(periodId) || typeof subjectId !== 'string' || !subjectIds.has(subjectId)) {
      skippedCells++;
      continue;
    }
    if (breakIds.has(periodId)) {
      skippedBreakCells++;
      continue;
    }
    if (!cells.some((cell) => cell.day === day && cell.periodId === periodId)) {
      cells.push({ day, periodId, subjectId });
    } else {
      skippedCells++;
    }
  }
  if (skippedCells) warnings.push(`${skippedCells} lesson${skippedCells === 1 ? '' : 's'} pointing to a missing or repeated day, period or subject will be skipped.`);
  if (skippedBreakCells) warnings.push(`${skippedBreakCells} lesson${skippedBreakCells === 1 ? '' : 's'} placed in a row marked as a break will not be imported.`);

  const dayLabels: Record<string, string> = {};
  if (record(parsed.dayLabels)) {
    for (const [day, label] of Object.entries(parsed.dayLabels)) {
      if (VALID_DAYS.has(day) && days.includes(day) && typeof label === 'string' && label.trim()) dayLabels[day] = label.trim();
    }
  }
  if (Object.keys(dayLabels).length) {
    warnings.push('Scaphe uses its standard weekday names, so Flip’s custom day headings cannot be kept. The original headings are shown here for review.');
  }
  const canonicalDays = DAY_SHORT.filter((day) => days.includes(day));
  if (days.join('|') !== canonicalDays.join('|')) {
    warnings.push('Flip’s custom weekday column order cannot be kept; Scaphe displays weekdays Monday to Sunday. Lessons still go to the matching weekdays.');
  }
  const breaks = periods.filter((period) => period.isBreak).length;
  if (breaks) {
    warnings.push(`${breaks} marked break row${breaks === 1 ? '' : 's'} will be kept as empty timetable rows; Scaphe does not store a separate break marker.`);
  }

  return { sourceName, sourceVersion: version, days, dayLabels, periods, subjects, cells, skippedCells, skippedBreakCells, warnings };
}

function weekdayFor(day: string): Weekday {
  return (DAY_SHORT.indexOf(day as (typeof DAY_SHORT)[number]) + 1) as Weekday;
}

/** Replace the active term's recurring timetable while leaving all non-timetable fields alone. */
export function applyTimetableImport(state: AppState, draft: TimetableImportDraft): void {
  const scheduleId = uid('sched-flip');
  const emptyId = uid('sched-empty');
  const importedPeriods: Period[] = draft.periods.map((period) => ({
    id: uid('per-import'), start: period.start, end: period.end, label: period.label.trim() || 'Period'
  }));
  const periodIndex = new Map(draft.periods.map((period, index) => [period.sourceId, index]));
  const importedSubjects: Subject[] = draft.subjects.map((subject) => ({
    id: uid('subj-import'), name: subject.name.trim() || 'Subject',
    shortName: Array.from(subject.name.trim() || 'Subject').slice(0, 14).join(''),
    color: subject.color, icon: 'book', teacher: '', room: subject.room.trim(), notes: '',
    links: [], bring: [], reminderMinutes: null
  }));
  const subjectId = new Map(draft.subjects.map((subject, index) => [subject.sourceId, importedSubjects[index].id]));
  const importSchedule: BellSchedule = { id: scheduleId, name: t(state.settings.language, 'Imported timetable'), periods: importedPeriods };
  const emptySchedule: BellSchedule = { id: emptyId, name: t(state.settings.language, 'No timetable'), periods: [] };
  const dateAssignments = { ...state.scheduleAssignments.dates };
  const activeTerm = state.terms.find((term) => term.id === state.activeTermId);
  if (activeTerm) {
    for (let date = activeTerm.startDate; date <= activeTerm.endDate; date = addDays(date, 1)) {
      const day = DAY_SHORT[weekdayOf(date) - 1];
      dateAssignments[date] = draft.days.includes(day) ? scheduleId : emptyId;
    }
  }
  const importedSlots: ClassSlot[] = [];
  for (const cell of draft.cells) {
    const index = periodIndex.get(cell.periodId);
    const mappedSubjectId = subjectId.get(cell.subjectId);
    if (index === undefined || !mappedSubjectId || !draft.days.includes(cell.day)) continue;
    importedSlots.push({
      id: uid('slot-import'), termId: state.activeTermId, subjectId: mappedSubjectId,
      day: weekdayFor(cell.day), periodIndex: index, span: 1, weekType: 'all'
    });
  }

  state.bellSchedules.push(importSchedule, emptySchedule);
  state.scheduleAssignments = { ...state.scheduleAssignments, dates: dateAssignments };
  state.subjects.push(...importedSubjects);
  state.slots = state.slots.filter((slot) => slot.termId !== state.activeTermId).concat(importedSlots);
}

export function validateTimetableImportDraft(draft: TimetableImportDraft): string | null {
  if (!Array.isArray(draft.days) || draft.days.some((day) => !VALID_DAYS.has(day))) return 'The imported weekdays are not valid.';
  const periodIds = new Set<string>();
  for (const [index, period] of draft.periods.entries()) {
    if (!period.sourceId || periodIds.has(period.sourceId)) return `Period ${index + 1} has a duplicate or missing ID.`;
    periodIds.add(period.sourceId);
    if (!period.label.trim()) return `Add a name for period ${index + 1}.`;
    if (!TIME_RE.test(period.start) || !TIME_RE.test(period.end) || minutes(period.end) <= minutes(period.start)) {
      return `Period “${period.label}” needs valid times, with the end after the start.`;
    }
  }
  const subjectIds = new Set<string>();
  for (const [index, subject] of draft.subjects.entries()) {
    if (!subject.sourceId || subjectIds.has(subject.sourceId)) return `Subject ${index + 1} has a duplicate or missing ID.`;
    subjectIds.add(subject.sourceId);
    if (!subject.name.trim()) return `Add a name for subject ${index + 1}.`;
    if (!HEX_RE.test(subject.color)) return `Subject “${subject.name}” has an invalid colour.`;
  }
  for (const cell of draft.cells) {
    if (!draft.days.includes(cell.day) || !periodIds.has(cell.periodId) || !subjectIds.has(cell.subjectId)) {
      return 'A lesson points to a weekday, period or subject that is missing.';
    }
    if (draft.periods.find((period) => period.sourceId === cell.periodId)?.isBreak) {
      return 'A lesson is assigned to a row marked as a break. Remove it from the preview before importing.';
    }
  }
  return null;
}

export function importTimetableSummary(draft: TimetableImportDraft): { lessons: number; subjects: number; periods: number } {
  return { lessons: draft.cells.length, subjects: draft.subjects.length, periods: draft.periods.length };
}

