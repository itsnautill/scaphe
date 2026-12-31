import { DAY_SHORT } from './date';
import { SUBJECT_COLORS } from './sample';
import type { ImportedCell, ImportedPeriod, ImportedSubject, TimetableImportDraft } from './timetable-import';

const UNREADABLE = 'The AI reply was not readable. It did not contain a timetable in the expected form. Nothing was changed.';

const DAY_ALIASES: Record<string, string> = {
  mon: 'Mon', monday: 'Mon',
  tue: 'Tue', tues: 'Tue', tuesday: 'Tue',
  wed: 'Wed', weds: 'Wed', wednesday: 'Wed',
  thu: 'Thu', thur: 'Thu', thurs: 'Thu', thursday: 'Thu',
  fri: 'Fri', friday: 'Fri',
  sat: 'Sat', saturday: 'Sat',
  sun: 'Sun', sunday: 'Sun'
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeDay(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/\.$/, '');
  return DAY_ALIASES[key] ?? null;
}

function normalizeTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d{1,2})[:.](\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  if (hours > 23 || mins > 59) return null;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

function minutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

function extractJson(raw: string): string {
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error(UNREADABLE);
  return text.slice(start, end + 1);
}

/** Turn the AI provider's reply into the same editable draft used by other timetable imports. */
export function parseAiTimetableReply(raw: string): TimetableImportDraft {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJson(raw));
  } catch (err) {
    if (err instanceof Error && err.message === UNREADABLE) throw err;
    throw new Error(UNREADABLE);
  }
  if (!record(parsed)) throw new Error(UNREADABLE);

  const days = new Set<string>();
  if (Array.isArray(parsed.days)) {
    for (const value of parsed.days) {
      const day = normalizeDay(value);
      if (day) days.add(day);
    }
  }

  if (!Array.isArray(parsed.periods)) {
    throw new Error('The AI reply had no periods. Nothing was changed.');
  }
  const rawPeriods: { label: string; start: string; end: string; isBreak: boolean; index: number }[] = [];
  for (const item of parsed.periods) {
    if (!record(item)) throw new Error(UNREADABLE);
    const start = normalizeTime(item.start);
    const end = normalizeTime(item.end);
    if (!start || !end || minutes(end) <= minutes(start)) {
      throw new Error('The AI reply had a period with a missing or invalid time. Nothing was changed.');
    }
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : `Period ${rawPeriods.length + 1}`;
    rawPeriods.push({ label, start, end, isBreak: item.break === true, index: rawPeriods.length });
  }
  if (!rawPeriods.length) throw new Error('The AI reply had no periods. Nothing was changed.');

  // Keep periods in time order and remap cell references to the sorted order.
  const sorted = rawPeriods.slice().sort((a, b) => minutes(a.start) - minutes(b.start) || a.index - b.index);
  const remap = new Map<number, number>();
  const periods: ImportedPeriod[] = sorted.map((period, index) => {
    remap.set(period.index, index);
    return {
      sourceId: `ai-p${index + 1}`,
      label: period.label,
      start: period.start,
      end: period.end,
      isBreak: period.isBreak
    };
  });
  const breakIds = new Set(periods.filter((period) => period.isBreak).map((period) => period.sourceId));

  const subjects: ImportedSubject[] = [];
  const subjectByName = new Map<string, ImportedSubject>();
  if (Array.isArray(parsed.subjects)) {
    for (const item of parsed.subjects) {
      if (!record(item) || typeof item.name !== 'string') continue;
      const name = item.name.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (subjectByName.has(key)) continue;
      const subject: ImportedSubject = {
        sourceId: `ai-s${subjects.length + 1}`,
        name,
        room: typeof item.room === 'string' ? item.room.trim() : '',
        color: SUBJECT_COLORS[subjects.length % SUBJECT_COLORS.length].hex
      };
      subjects.push(subject);
      subjectByName.set(key, subject);
    }
  }

  if (!Array.isArray(parsed.cells)) {
    throw new Error('The AI reply had no lessons list. Nothing was changed.');
  }
  let skippedCells = 0;
  let skippedBreakCells = 0;
  const cells: ImportedCell[] = [];
  const seen = new Set<string>();
  for (const item of parsed.cells) {
    if (!record(item)) { skippedCells++; continue; }
    const day = normalizeDay(item.day);
    const rawPeriod = typeof item.period === 'string' && item.period.trim() !== '' ? Number(item.period) : item.period;
    const mappedIndex = Number.isInteger(rawPeriod) ? remap.get(Number(rawPeriod)) : undefined;
    const subject = typeof item.subject === 'string' ? subjectByName.get(item.subject.trim().toLowerCase()) : undefined;
    if (!day || mappedIndex === undefined || !subject) { skippedCells++; continue; }
    const period = periods[mappedIndex];
    if (breakIds.has(period.sourceId)) { skippedBreakCells++; continue; }
    const key = `${day}|${period.sourceId}`;
    if (seen.has(key)) { skippedCells++; continue; }
    seen.add(key);
    days.add(day);
    cells.push({ day, periodId: period.sourceId, subjectId: subject.sourceId });
  }

  const orderedDays = DAY_SHORT.filter((day) => days.has(day));
  if (!orderedDays.length) {
    throw new Error('The AI reply had no lessons or weekdays. Nothing was changed.');
  }
  if (cells.length === 0 && subjects.length > 0) {
    // Keep subjects even when no lesson was clearly visible.
  }

  const warnings: string[] = [];
  if (skippedCells) warnings.push(`${skippedCells} lesson${skippedCells === 1 ? '' : 's'} pointing to a missing or repeated day, period or subject will be skipped.`);
  if (skippedBreakCells) warnings.push(`${skippedBreakCells} lesson${skippedBreakCells === 1 ? '' : 's'} placed in a row marked as a break will not be imported.`);
  const breaks = periods.filter((period) => period.isBreak).length;
  if (breaks) warnings.push(`${breaks} marked break row${breaks === 1 ? '' : 's'} will be kept as empty timetable rows; Scaphe does not store a separate break marker.`);

  return {
    sourceName: 'AI import',
    days: orderedDays,
    dayLabels: {},
    periods,
    subjects,
    cells,
    skippedCells,
    skippedBreakCells,
    warnings
  };
}

/** Plain message for any error that comes back from the Rust AI commands. */
export function aiErrorMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message.trim();
  }
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === 'string' && err.trim()) return err.trim();
  return 'Something went wrong. Nothing was changed.';
}

export const AI_DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/';
export const AI_DEFAULT_MODEL = 'gemini-helium';
