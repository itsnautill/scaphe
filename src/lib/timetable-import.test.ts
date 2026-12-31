import { describe, expect, it } from 'vitest';
import { addDays, DAY_SHORT } from './date';
import { createSampleState } from './sample';
import { getPeriodsForDate } from './timetable';
import { subjectColor } from './colors';
import {
  applyTimetableImport, parseFlipBoard, validateTimetableImportDraft,
  type TimetableImportDraft
} from './timetable-import';

const flipV2 = {
  version: 2,
  days: ['Mon', 'Wed'],
  dayLabels: { Mon: 'A day', Wed: 'Lab day' },
  periods: [
    { id: 'p1', label: 'Lesson 1', start: '08:00', end: '08:45', break: false },
    { id: 'break', label: 'Recess', start: '08:45', end: '09:00', break: true },
    { id: 'p2', label: 'Lesson 2', start: '09:00', end: '09:45', break: false }
  ],
  subjects: [
    { id: 'math', name: 'Math', hue: 51, room: 'A101' },
    { id: 'science', name: 'Science', hue: 205, room: 'Lab 2' }
  ],
  cells: {
    'Mon-p1': 'math',
    'Wed-p2': 'science',
    'Mon-gone': 'math',
    'Tue-p1': 'math',
    'Mon-p2': 'absent-subject',
    'Mon-break': 'math'
  }
};

function draft(): TimetableImportDraft {
  return parseFlipBoard(JSON.stringify(flipV2), 'board.json');
}

describe('Flip timetable import parsing', () => {
  it('keeps day membership, period order, times, break rows, rooms and hue-derived colour', () => {
    const parsed = draft();
    expect(parsed.days).toEqual(['Mon', 'Wed']);
    expect(parsed.periods.map(({ sourceId, start, end, isBreak }) => ({ sourceId, start, end, isBreak }))).toEqual([
      { sourceId: 'p1', start: '08:00', end: '08:45', isBreak: false },
      { sourceId: 'break', start: '08:45', end: '09:00', isBreak: true },
      { sourceId: 'p2', start: '09:00', end: '09:45', isBreak: false }
    ]);
    expect(parsed.subjects.map((s) => [s.name, s.room, s.color])).toEqual([
      ['Math', 'A101', '#FEE1D1'], ['Science', 'Lab 2', '#C6F1F6']
    ]);
    expect(parsed.cells).toEqual([
      { day: 'Mon', periodId: 'p1', subjectId: 'math' },
      { day: 'Wed', periodId: 'p2', subjectId: 'science' }
    ]);
    expect(parsed.skippedCells).toBe(3);
    expect(parsed.skippedBreakCells).toBe(1);
    expect(parsed.dayLabels).toEqual({ Mon: 'A day', Wed: 'Lab day' });
    expect(parsed.warnings.join(' ')).toContain('custom day headings cannot be kept');
    expect(parsed.warnings.join(' ')).toContain('marked break row');
    expect(validateTimetableImportDraft(parsed)).toBeNull();
  });

  it('reads version 1 hex colours without changing their values', () => {
    const parsed = parseFlipBoard(JSON.stringify({
      version: 1, days: ['Fri'],
      periods: [{ id: 'p', label: 'P1', start: '10:00', end: '10:45' }],
      subjects: [{ id: 's', name: 'Art', color: '#abc', room: '' }],
      cells: { 'Fri-p': 's' }
    }));
    expect(parsed.subjects[0].color).toBe('#AABBCC');
    expect(parsed.cells).toHaveLength(1);
  });

  it('rejects broken JSON, unsupported versions and invalid/reversed times with plain errors', () => {
    expect(() => parseFlipBoard('{oops')).toThrow('not valid JSON');
    expect(() => parseFlipBoard(JSON.stringify({ ...flipV2, version: 9 }))).toThrow('not supported');
    const bad = structuredClone(flipV2);
    bad.periods[0].end = '08:00';
    expect(() => parseFlipBoard(JSON.stringify(bad))).toThrow('end after the start');
  });

  it('validates edits made in the preview before the apply step', () => {
    const value = draft();
    value.subjects[0].name = '   ';
    expect(validateTimetableImportDraft(value)).toContain('Add a name');
    value.subjects[0].name = 'Math';
    value.periods[0].start = '12:99';
    expect(validateTimetableImportDraft(value)).toContain('valid times');
  });
});

describe('imported subject colors', () => {
  it('renders valid imported hex colours instead of replacing them with a palette token', () => {
    expect(subjectColor('#123456')).toBe('#123456');
    expect(subjectColor('#ABC')).toBe('#abc');
  });
});

describe('Flip timetable apply step', () => {
  it('replaces only the active term timetable and preserves non-timetable data', () => {
    const state = structuredClone(createSampleState('2026-12-28'));
    const active = state.terms.find((term) => term.id === state.activeTermId)!;
    const otherTerm = { ...active, id: 'term-older', startDate: '2025-01-06', endDate: '2025-12-28' };
    state.terms.push(otherTerm);
    state.slots.push({
      id: 'old-term-slot', termId: otherTerm.id, subjectId: state.subjects[0].id,
      day: 1, periodIndex: 0, span: 1, weekType: 'all'
    });
    state.scheduleAssignments.weekdays['1'] = state.bellSchedules[0].id;
    state.scheduleAssignments.dates['2025-01-06'] = state.bellSchedules[0].id;
    state.holidays.push({ id: 'holiday-keep', name: 'Keep', startDate: '2026-12-29', endDate: '2026-12-29', noReminders: false });
    state.tasks[0].spentMinutes = 13;
    state.timer.status = 'paused';
    state.sessions.push({ id: 'session-keep', date: '2026-12-20', minutes: 25, subjectId: state.subjects[0].id, taskId: state.tasks[0].id });
    state.exams.push({ id: 'exam-keep', title: 'Keep exam', subjectId: state.subjects[0].id, date: '2026-12-30', time: '10:00', room: 'A1', notes: '' });
    state.changes.push({ id: 'change-keep', type: 'room', date: '2026-12-28', slotId: 'slot-sample-1', room: 'B1', createdAt: 123 });
    const savedTasks = structuredClone(state.tasks);
    const savedTimer = structuredClone(state.timer);
    const savedSessions = structuredClone(state.sessions);
    const savedHolidays = structuredClone(state.holidays);
    const savedExams = structuredClone(state.exams);
    const savedChanges = structuredClone(state.changes);
    const savedSettings = structuredClone(state.settings);
    const savedWeekdays = structuredClone(state.scheduleAssignments.weekdays);
    const savedOldDateAssignment = state.scheduleAssignments.dates['2025-01-06'];
    const oldActiveSlots = state.slots.filter((slot) => slot.termId === state.activeTermId);
    const payload = draft();

    applyTimetableImport(state, payload);

    expect(state.slots.filter((slot) => slot.termId === state.activeTermId).map((slot) => [slot.day, slot.periodIndex])).toEqual([[1, 0], [3, 2]]);
    expect(state.slots.find((slot) => slot.id === 'old-term-slot')).toBeDefined();
    expect(state.slots.some((slot) => oldActiveSlots.some((old) => old.id === slot.id))).toBe(false);
    expect(state.subjects.map((subject) => subject.name)).toEqual(expect.arrayContaining(['Math', 'Science']));
    expect(state.tasks).toEqual(savedTasks);
    expect(state.timer).toEqual(savedTimer);
    expect(state.sessions).toEqual(savedSessions);
    expect(state.holidays).toEqual(savedHolidays);
    expect(state.exams).toEqual(savedExams);
    expect(state.changes).toEqual(savedChanges);
    expect(state.settings).toEqual(savedSettings);
    expect(state.scheduleAssignments.weekdays).toEqual(savedWeekdays);
    expect(state.scheduleAssignments.dates['2025-01-06']).toBe(savedOldDateAssignment);

    const monday = active.startDate;
    const tue = addDays(monday, 1);
    expect(getPeriodsForDate(state, monday)).toHaveLength(3);
    expect(getPeriodsForDate(state, tue)).toHaveLength(0);
    const last = active.endDate;
    expect(state.scheduleAssignments.dates[last]).toBeDefined();
  });

  it('preserves active-term assignments outside the imported term window', () => {
    const state = structuredClone(createSampleState('2026-12-28'));
    const start = state.terms.find((term) => term.id === state.activeTermId)!.startDate;
    const before = addDays(start, -1);
    const beforeAssignment = state.bellSchedules[0].id;
    state.scheduleAssignments.dates[before] = beforeAssignment;
    const payload = draft();
    applyTimetableImport(state, payload);
    expect(state.scheduleAssignments.dates[before]).toBe(beforeAssignment);
    expect(DAY_SHORT).toHaveLength(7);
  });
});
