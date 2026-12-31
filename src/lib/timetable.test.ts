import { describe, expect, it } from 'vitest';
import { createSampleState } from './sample';
import {
  activeOccurrences, buildReminderPlan, getOccurrences, getPeriodsForDate, isTimeFree,
  isWithinQuietHours, nextExam, scheduleTaskAt, searchState, weekStats, weekTypeForDate
} from './timetable';
import { dateTimeMs, timeToMin } from './date';
import type { CalendarChange, Task } from './types';

// Monday. The sample term starts two weeks earlier, so this week is Week A.
const MONDAY_A = '2026-12-28';
const TUESDAY_A = '2026-12-29';
const WEDNESDAY_B = '2027-01-06';
const FRIDAY_A = '2027-01-01';

function withChanges(changes: CalendarChange[]) {
  const state = createSampleState(MONDAY_A);
  state.changes = changes;
  return state;
}

describe('sample timetable occurrences', () => {
  it('builds Week A Monday classes from the weekly slots', () => {
    const state = createSampleState(MONDAY_A);
    expect(weekTypeForDate(state, MONDAY_A)).toBe('A');
    const occs = getOccurrences(state, MONDAY_A);
    expect(occs).toHaveLength(6);
    expect(activeOccurrences(occs)).toHaveLength(6);
    const math = occs.find((o) => o.subjectId === 'subj-math');
    expect(math).toMatchObject({ periodIndex: 0, span: 2, source: 'base', canceled: false });
    expect(state.subjects.find((s) => s.id === math!.subjectId)?.name).toBe('Toán học');
    expect(math?.room).toBe('A201');
    expect(occs.map((o) => o.periodIndex)).toEqual([0, 2, 3, 4, 5, 6]);
  });

  it('alternates A and B weeks and hides week-only classes in the other week', () => {
    const state = createSampleState(MONDAY_A);
    expect(weekTypeForDate(state, WEDNESDAY_B)).toBe('B');
    // Week A Wednesday has no evening English class at period 9.
    const wedgeA = getOccurrences(state, '2026-12-30');
    expect(wedgeA.some((o) => o.periodIndex === 9)).toBe(false);
    // Week B Wednesday has the B-only English class at period 9.
    const wedgeB = getOccurrences(state, WEDNESDAY_B);
    expect(wedgeB.some((o) => o.subjectId === 'subj-english' && o.periodIndex === 9)).toBe(true);
  });

  it('uses the short-day bell schedule on Fridays', () => {
    const state = createSampleState(MONDAY_A);
    const periods = getPeriodsForDate(state, FRIDAY_A);
    expect(periods).toHaveLength(6);
    expect(getPeriodsForDate(state, MONDAY_A)).toHaveLength(10);
    const occs = getOccurrences(state, FRIDAY_A);
    expect(occs.every((o) => o.periodIndex < 6)).toBe(true);
    expect(occs.find((o) => o.subjectId === 'subj-math')?.periodIndex).toBe(0);
  });

  it('pauses classes and reminders on a day off', () => {
    const state = createSampleState(MONDAY_A);
    // The sample holiday is Monday + 9 days = Wednesday of Week B.
    const occs = getOccurrences(state, WEDNESDAY_B);
    expect(occs.length).toBeGreaterThan(0);
    expect(occs.every((o) => o.paused)).toBe(true);
    expect(activeOccurrences(occs)).toHaveLength(0);

    const now = dateTimeMs(WEDNESDAY_B, '07:00');
    const plan = buildReminderPlan(state, now);
    expect(plan.some((i) => i.key.startsWith(`class:${WEDNESDAY_B}:`))).toBe(false);
  });
});

describe('one-off changes', () => {
  it('cancels one date without touching other weeks', () => {
    const state = withChanges([
      { id: 'chg-cancel', type: 'cancel', date: MONDAY_A, slotId: 'slot-sample-1', createdAt: 1 }
    ]);
    const canceled = getOccurrences(state, MONDAY_A).find((o) => o.slotId === 'slot-sample-1');
    expect(canceled?.canceled).toBe(true);
    expect(canceled?.changeType).toBe('cancel');
    expect(activeOccurrences(getOccurrences(state, MONDAY_A))).toHaveLength(5);
    // The same slot is still active on the next Monday.
    const nextMonday = getOccurrences(state, '2027-01-04').find((o) => o.slotId === 'slot-sample-1');
    expect(nextMonday?.canceled).toBe(false);
  });

  it('overrides the room for a single date and keeps the series room elsewhere', () => {
    const state = withChanges([
      { id: 'chg-room', type: 'room', date: MONDAY_A, slotId: 'slot-sample-2', room: 'B999', createdAt: 1 }
    ]);
    const changed = getOccurrences(state, MONDAY_A).find((o) => o.slotId === 'slot-sample-2');
    expect(changed?.room).toBe('B999');
    expect(changed?.teacher).toBe('Thầy Minh');
    const nextMonday = getOccurrences(state, '2027-01-04').find((o) => o.slotId === 'slot-sample-2');
    expect(nextMonday?.room).toBe('A105');
  });

  it('moves a class to another date and leaves a moved marker behind', () => {
    const state = withChanges([
      {
        id: 'chg-move', type: 'move', date: MONDAY_A, slotId: 'slot-sample-3',
        toDate: TUESDAY_A, toPeriodIndex: 9, createdAt: 1
      }
    ]);
    const monday = getOccurrences(state, MONDAY_A);
    const origin = monday.find((o) => o.slotId === 'slot-sample-3');
    expect(origin?.canceled).toBe(true);
    expect(origin?.changeType).toBe('move');

    const tuesday = activeOccurrences(getOccurrences(state, TUESDAY_A));
    const moved = tuesday.find((o) => o.periodIndex === 9 && o.changeType === 'move');
    expect(moved).toMatchObject({ subjectId: 'subj-english', room: 'B302', source: 'override' });
    expect(moved?.relocatedFrom).toEqual({ date: MONDAY_A, periodIndex: 3 });
    expect(tuesday.some((o) => o.periodIndex === 9)).toBe(true);
  });

  it('adds an extra class for one date only', () => {
    const state = withChanges([
      { id: 'chg-extra', type: 'extra', date: TUESDAY_A, subjectId: 'subj-music', periodIndex: 8, createdAt: 1 }
    ]);
    const tuesday = activeOccurrences(getOccurrences(state, TUESDAY_A));
    const extra = tuesday.find((o) => o.subjectId === 'subj-music');
    expect(extra).toMatchObject({ periodIndex: 8, source: 'extra', span: 1 });
    // It does not appear on the next Tuesday.
    const nextTuesday = activeOccurrences(getOccurrences(state, '2027-01-05'));
    expect(nextTuesday.some((o) => o.subjectId === 'subj-music')).toBe(false);
  });

  it('swaps two classes on their own dates and marks both as changed', () => {
    const state = withChanges([
      {
        id: 'chg-swap', type: 'swap', date: MONDAY_A, slotId: 'slot-sample-1',
        swapDate: MONDAY_A, swapSlotId: 'slot-sample-3', createdAt: 1
      }
    ]);
    const all = getOccurrences(state, MONDAY_A);
    const monday = activeOccurrences(all);
    // The original slots become canceled markers.
    expect(all.filter((o) => o.canceled && o.changeType === 'swap')).toHaveLength(2);
    // Math (period 0) now runs at the English slot (period 3), and the reverse.
    expect(monday.find((o) => o.changeType === 'swap' && o.periodIndex === 0)).toMatchObject({ subjectId: 'subj-english', room: 'B302' });
    expect(monday.find((o) => o.changeType === 'swap' && o.periodIndex === 3)).toMatchObject({ subjectId: 'subj-math', room: 'A201' });
    // The rest of the week is not touched.
    expect(getOccurrences(state, '2027-01-04').some((o) => o.changeType === 'swap')).toBe(false);
  });
});

describe('reminder plan', () => {
  it('includes subject, room, start time and what to bring', () => {
    const state = createSampleState(MONDAY_A);
    const now = dateTimeMs(MONDAY_A, '07:00');
    const plan = buildReminderPlan(state, now, 1);
    const math = plan.find((i) => i.key.startsWith(`class:${MONDAY_A}:`) && i.title.startsWith('Toán học'));
    expect(math).toBeDefined();
    expect(math?.fireAt).toBe(dateTimeMs(MONDAY_A, '07:50'));
    expect(math?.title).toBe('Toán học in 10 min');
    expect(math?.body).toContain('Room A201');
    expect(math?.body).toContain('Starts 08:00');
    expect(math?.body).toContain('Calculator, Ruler, Notebook');
  });

  it('uses a per-subject lead time and turns off when it is negative', () => {
    const state = createSampleState(MONDAY_A);
    state.settings.reminderLeadMinutes = 10;
    const math = state.subjects.find((s) => s.id === 'subj-math')!;
    math.reminderMinutes = 0;
    const physics = state.subjects.find((s) => s.id === 'subj-physics')!;
    physics.reminderMinutes = -1;
    const now = dateTimeMs(MONDAY_A, '07:00');
    const plan = buildReminderPlan(state, now, 1);
    const mathItem = plan.find((i) => i.key.startsWith(`class:${MONDAY_A}:`) && i.title.startsWith('Toán học'));
    expect(mathItem?.fireAt).toBe(dateTimeMs(MONDAY_A, '08:00'));
    expect(mathItem?.title).toBe('Toán học starts now');
    expect(plan.some((i) => i.key.startsWith(`class:${MONDAY_A}:`) && i.title.startsWith('Vật lí'))).toBe(false);
    // The literature class still uses the global 10 minute lead.
    const lit = plan.find((i) => i.key.startsWith(`class:${MONDAY_A}:`) && i.title.startsWith('Ngữ văn'));
    expect(lit?.fireAt).toBe(dateTimeMs(MONDAY_A, '09:30'));
  });

  it('skips quiet hours, muted days and old reminders', () => {
    const state = createSampleState(MONDAY_A);
    state.settings.quietEnabled = true;
    state.settings.quietStart = '07:00';
    state.settings.quietEnd = '08:30';
    expect(isWithinQuietHours(state.settings, 7 * 60 + 50)).toBe(true);
    expect(isWithinQuietHours(state.settings, 9 * 60)).toBe(false);
    expect(isWithinQuietHours(state.settings, 6 * 60 + 29)).toBe(false);

    const now = dateTimeMs(MONDAY_A, '07:00');
    const plan = buildReminderPlan(state, now, 1);
    expect(plan.some((i) => i.key.startsWith(`class:${MONDAY_A}:`) && i.title.startsWith('Toán học'))).toBe(false);
    expect(plan.some((i) => i.key.startsWith(`class:${MONDAY_A}:`) && i.title.startsWith('Ngữ văn'))).toBe(true);

    // Quiet hours that cross midnight.
    state.settings.quietStart = '22:00';
    state.settings.quietEnd = '06:30';
    expect(isWithinQuietHours(state.settings, 23 * 60)).toBe(true);
    expect(isWithinQuietHours(state.settings, 5 * 60)).toBe(true);
    expect(isWithinQuietHours(state.settings, 12 * 60)).toBe(false);

    // Muting today removes all class reminders for that day.
    state.settings.quietEnabled = false;
    state.mutedDate = MONDAY_A;
    const mutedPlan = buildReminderPlan(state, now, 1);
    expect(mutedPlan.some((i) => i.key.startsWith(`class:${MONDAY_A}:`))).toBe(false);

    // Later in the day, a reminder that should have fired long ago is not queued.
    state.mutedDate = null;
    const later = dateTimeMs(MONDAY_A, '09:00');
    const latePlan = buildReminderPlan(state, later, 1);
    expect(latePlan.every((i) => i.fireAt >= later - 120_000)).toBe(true);
    expect(latePlan.some((i) => i.key.startsWith(`class:${MONDAY_A}:`) && i.title.startsWith('Toán học'))).toBe(false);
  });

  it('respects the global reminder switch', () => {
    const state = createSampleState(MONDAY_A);
    state.settings.remindersEnabled = false;
    expect(buildReminderPlan(state, dateTimeMs(MONDAY_A, '07:00'))).toEqual([]);
  });
});

describe('task planning around classes', () => {
  function essayTask(): Task {
    const state = createSampleState(MONDAY_A);
    return state.tasks.find((t) => t.id === 'task-sample-essay')!;
  }

  it('sees class time as busy and the lunch gap as free', () => {
    const state = createSampleState(MONDAY_A);
    // Tuesday period 3 is 10:30-11:15.
    expect(isTimeFree(state, TUESDAY_A, timeToMin('10:30'), timeToMin('10:50'))).toBe(false);
    // Tuesday lunch gap is 12:05-13:00.
    expect(isTimeFree(state, TUESDAY_A, timeToMin('12:05'), timeToMin('12:50'))).toBe(true);
  });

  it('schedules a task only into free time before its due time', () => {
    const state = createSampleState(MONDAY_A);
    const task = essayTask();
    const ok = scheduleTaskAt(state, task, TUESDAY_A, timeToMin('12:05'), 45);
    expect(ok).toEqual({ ok: true, endMin: timeToMin('12:50') });

    const clash = scheduleTaskAt(state, task, TUESDAY_A, timeToMin('10:30'), 30);
    expect(clash.ok).toBe(false);
    expect(clash.reason).toContain('overlaps');

    const tooLate = scheduleTaskAt(state, { ...task, dueDate: TUESDAY_A, dueTime: '12:30' }, TUESDAY_A, timeToMin('12:05'), 45);
    expect(tooLate.ok).toBe(false);
    expect(tooLate.reason).toContain('due time');

    const pastMidnight = scheduleTaskAt(state, task, TUESDAY_A, timeToMin('23:45'), 30);
    expect(pastMidnight.ok).toBe(false);
  });

  it('blocks time already taken by another scheduled task', () => {
    const state = createSampleState(MONDAY_A);
    const task = essayTask();
    const other = state.tasks.find((t) => t.id === 'task-sample-words')!;
    other.scheduledDate = TUESDAY_A;
    other.scheduledStart = '12:05';
    other.scheduledMinutes = 25;
    expect(isTimeFree(state, TUESDAY_A, timeToMin('12:15'), timeToMin('12:45'))).toBe(false);
    expect(scheduleTaskAt(state, task, TUESDAY_A, timeToMin('12:10'), 30).ok).toBe(false);
    expect(scheduleTaskAt(state, task, TUESDAY_A, timeToMin('12:30'), 30)).toEqual({ ok: true, endMin: timeToMin('13:00') });
    // A task never clashes with itself when moved.
    expect(scheduleTaskAt(state, other, TUESDAY_A, timeToMin('12:05'), 25).ok).toBe(true);
  });
});

describe('search, stats and exams', () => {
  it('finds classes, tasks and exams with Vietnamese text', () => {
    const state = createSampleState(MONDAY_A);
    const classes = searchState(state, 'Toán');
    expect(classes.some((r) => r.kind === 'class' && r.title === 'Toán học')).toBe(true);
    const byRoom = searchState(state, 'A201');
    expect(byRoom.some((r) => r.kind === 'class' && r.title === 'Toán học')).toBe(true);
    const notes = searchState(state, 'titration');
    expect(notes.some((r) => r.kind === 'task' && r.taskId === 'task-sample-chem')).toBe(true);
    const exam = searchState(state, 'test');
    expect(exam.some((r) => r.kind === 'exam')).toBe(true);
    expect(searchState(state, '   ')).toEqual([]);
  });

  it('returns the next exam with a day countdown', () => {
    const state = createSampleState(MONDAY_A);
    const next = nextExam(state, MONDAY_A);
    expect(next).not.toBeNull();
    expect(next!.daysLeft).toBeGreaterThanOrEqual(0);
    expect(state.exams.every((e) => e.date >= next!.exam.date)).toBe(true);
  });

  it('counts class time and breaks for the sample week', () => {
    const stats = weekStats(createSampleState(MONDAY_A), MONDAY_A);
    expect(stats.classMinutes).toBeGreaterThan(0);
    expect(stats.freeMinutes).toBeGreaterThanOrEqual(0);
    expect(stats.freePeriods).toBeGreaterThanOrEqual(0);
    expect(stats.bySubject.reduce((sum, s) => sum + s.minutes, 0)).toBe(stats.classMinutes);
    const math = stats.bySubject.find((s) => s.subjectId === 'subj-math');
    expect(math?.minutes).toBeGreaterThan(0);
  });
});
