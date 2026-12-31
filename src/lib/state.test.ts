import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  app, hydrateState, normalizeIdleTimeout, normalizeUiState, IDLE_TIMEOUT_OPTIONS
} from './state.svelte';
import { createSampleState, createEmptyState } from './sample';
import { activeOccurrences, getOccurrences } from './timetable';
import { addDays, dateTimeMs } from './date';

const MONDAY_A = '2026-12-28';
const NEXT_MONDAY_A = '2027-01-04';
const TERM_START = '2026-12-14';

function occOn(date: string, slotId: string) {
  return getOccurrences(app.data, date).find((o) => o.slotId === slotId);
}

function fresh() {
  app.completeSetup(createSampleState(MONDAY_A));
  app.now = dateTimeMs(MONDAY_A, '07:00');
  app.timerConflict = null;
  app.scopePrompt = null;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 28, 7, 0, 0));
  fresh();
});

afterEach(() => {
  app.scopePrompt = null;
  app.timerConflict = null;
  vi.useRealTimers();
});

describe('scope choice: only this date / from this date on / every week', () => {
  it('changes a room for only this date and can undo and redo it', () => {
    const occ = occOn(MONDAY_A, 'slot-sample-2')!;
    expect(occ.room).toBe('A105');
    app.requestRoomChange(occ, 'B999');
    expect(app.scopePrompt?.title).toContain('Ngữ văn');
    app.scopePrompt!.apply('date');
    app.scopePrompt = null;

    expect(occOn(MONDAY_A, 'slot-sample-2')?.room).toBe('B999');
    expect(occOn(NEXT_MONDAY_A, 'slot-sample-2')?.room).toBe('A105');
    expect(app.data.changes).toHaveLength(1);
    expect(app.data.changes[0]).toMatchObject({ type: 'room', date: MONDAY_A, room: 'B999' });

    app.undo();
    expect(occOn(MONDAY_A, 'slot-sample-2')?.room).toBe('A105');
    expect(app.data.changes).toHaveLength(0);

    app.redo();
    expect(occOn(MONDAY_A, 'slot-sample-2')?.room).toBe('B999');
  });

  it('changes a room from this date on and keeps earlier weeks', () => {
    const occ = occOn(MONDAY_A, 'slot-sample-2')!;
    app.requestRoomChange(occ, 'C333');
    app.scopePrompt!.apply('from');
    app.scopePrompt = null;

    // Earlier Monday keeps the old room; this Monday and all later Mondays use the new one.
    const literatureOn = (date: string) => getOccurrences(app.data, date).find((o) => o.subjectId === 'subj-literature')?.room;
    expect(occOn('2026-12-21', 'slot-sample-2')?.room).toBe('A105');
    expect(literatureOn(MONDAY_A)).toBe('C333');
    expect(literatureOn(NEXT_MONDAY_A)).toBe('C333');
    // Other weekdays for the same subject are untouched.
    expect(getOccurrences(app.data, '2026-12-29').find((o) => o.subjectId === 'subj-literature')?.room).toBe('A105');
    expect(app.data.slots.filter((s) => s.subjectId === 'subj-literature' && s.day === 1)).toHaveLength(2);
  });

  it('changes a teacher every week, including earlier weeks', () => {
    const occ = occOn(MONDAY_A, 'slot-sample-2')!;
    app.requestTeacherChange(occ, 'Cô Hà');
    app.scopePrompt!.apply('all');
    app.scopePrompt = null;

    expect(occOn('2026-12-21', 'slot-sample-2')?.teacher).toBe('Cô Hà');
    expect(occOn(MONDAY_A, 'slot-sample-2')?.teacher).toBe('Cô Hà');
    expect(occOn(NEXT_MONDAY_A, 'slot-sample-2')?.teacher).toBe('Cô Hà');
    expect(app.data.slots.filter((s) => s.id === 'slot-sample-2')).toHaveLength(1);
    expect(app.data.slots.find((s) => s.id === 'slot-sample-2')?.teacherOverride).toBe('Cô Hà');
  });

  it('deletes only this date by adding a canceled marker', () => {
    const occ = occOn(MONDAY_A, 'slot-sample-2')!;
    app.requestDeleteOccurrences([occ]);
    app.scopePrompt!.apply('date');
    app.scopePrompt = null;

    expect(occOn(MONDAY_A, 'slot-sample-2')?.canceled).toBe(true);
    expect(occOn(NEXT_MONDAY_A, 'slot-sample-2')?.canceled).toBe(false);
    expect(app.data.slots.some((s) => s.id === 'slot-sample-2')).toBe(true);
  });

  it('deletes from this date on but keeps earlier weeks', () => {
    const occ = occOn(MONDAY_A, 'slot-sample-2')!;
    app.requestDeleteOccurrences([occ]);
    app.scopePrompt!.apply('from');
    app.scopePrompt = null;

    // Earlier Monday still has the class.
    expect(occOn('2026-12-21', 'slot-sample-2')?.canceled).toBe(false);
    // This date and later Mondays do not.
    expect(occOn(MONDAY_A, 'slot-sample-2')).toBeUndefined();
    expect(occOn(NEXT_MONDAY_A, 'slot-sample-2')).toBeUndefined();
    const slot = app.data.slots.find((s) => s.id === 'slot-sample-2');
    expect(slot?.endDate).toBe('2026-12-27');
    // Other classes on the same date remain.
    expect(activeOccurrences(getOccurrences(app.data, MONDAY_A)).length).toBe(5);
    // Undo brings the series back.
    app.undo();
    expect(occOn(NEXT_MONDAY_A, 'slot-sample-2')?.canceled).toBe(false);
  });

  it('removes the whole series when deleting from the first occurrence', () => {
    const first = occOn(TERM_START, 'slot-sample-2')!;
    expect(first).toBeDefined();
    app.requestDeleteOccurrences([first]);
    app.scopePrompt!.apply('from');
    app.scopePrompt = null;

    expect(app.data.slots.some((s) => s.id === 'slot-sample-2')).toBe(false);
    expect(occOn(MONDAY_A, 'slot-sample-2')).toBeUndefined();
    expect(occOn(NEXT_MONDAY_A, 'slot-sample-2')).toBeUndefined();
    // The next week's slot (starting later) is not affected by delete-from on a different slot.
    expect(occOn('2027-01-06', 'slot-sample-18')?.canceled).toBe(false);
  });

  it('deletes every week of the series', () => {
    const occ = occOn(MONDAY_A, 'slot-sample-2')!;
    app.requestDeleteOccurrences([occ]);
    app.scopePrompt!.apply('all');
    app.scopePrompt = null;

    expect(app.data.slots.some((s) => s.id === 'slot-sample-2')).toBe(false);
    expect(occOn('2026-12-21', 'slot-sample-2')).toBeUndefined();
    expect(occOn(MONDAY_A, 'slot-sample-2')).toBeUndefined();
  });

  it('extends a class for one date only, and copies from a date on', () => {
    const occ = occOn(MONDAY_A, 'slot-sample-4')!; // Physics, period 4, one period
    app.requestExtend(occ, 2);
    app.scopePrompt!.apply('date');
    app.scopePrompt = null;
    expect(occOn(MONDAY_A, 'slot-sample-4')?.span).toBe(2);
    expect(occOn(NEXT_MONDAY_A, 'slot-sample-4')?.span).toBe(1);

    // Copy the single-period class from this date on to the next day, period 8.
    const single = occOn(MONDAY_A, 'slot-sample-4')!;
    app.requestCopy(single, '2026-12-29', 8);
    app.scopePrompt!.apply('from');
    app.scopePrompt = null;
    const copiedTuesday = getOccurrences(app.data, '2026-12-29').filter((o) => o.subjectId === 'subj-physics' && o.slotId !== 'slot-sample-4');
    expect(copiedTuesday.some((o) => o.periodIndex === 8 && !o.canceled)).toBe(true);
    // It repeats on later Tuesdays in the same week type (this is a Week A term), but not earlier ones.
    const copiedNext = getOccurrences(app.data, '2027-01-12').filter((o) => o.subjectId === 'subj-physics' && o.source === 'base' && o.periodIndex === 8 && !o.canceled);
    expect(copiedNext.length).toBe(1);
    const copiedOtherWeek = getOccurrences(app.data, '2027-01-05').filter((o) => o.subjectId === 'subj-physics' && o.periodIndex === 8 && !o.canceled && o.source === 'base' && !o.slotId?.startsWith('slot-sample-'));
    expect(copiedOtherWeek.length).toBe(0);
    const earlier = getOccurrences(app.data, '2026-12-22').filter((o) => o.subjectId === 'subj-physics' && o.periodIndex === 8 && !o.canceled);
    expect(earlier.length).toBe(0);
  });
});

describe('adding, swapping and reverting classes', () => {
  it('adds weekly classes and extra single-date classes', () => {
    const tueBefore = getOccurrences(app.data, '2026-12-29').length;
    expect(app.addExtraAt('subj-music', '2026-12-30', 8, 1)).toBe(true);
    const extra = getOccurrences(app.data, '2026-12-30').find((o) => o.source === 'extra' && o.subjectId === 'subj-music');
    expect(extra).toBeDefined();
    expect(getOccurrences(app.data, '2027-01-06').some((o) => o.source === 'extra' && o.subjectId === 'subj-music')).toBe(false);

    expect(app.addClassAt('subj-music', '2026-12-29', 8, 1)).toBe(true);
    expect(getOccurrences(app.data, '2026-12-29').length).toBe(tueBefore + 1);
    expect(getOccurrences(app.data, '2026-12-29').some((o) => o.subjectId === 'subj-music' && o.source === 'base' && o.periodIndex === 8)).toBe(true);
    expect(getOccurrences(app.data, '2027-01-05').some((o) => o.subjectId === 'subj-music' && o.source === 'base' && o.periodIndex === 8)).toBe(true);
  });

  it('swaps two classes for those dates, then reverts the change', () => {
    const a = occOn(MONDAY_A, 'slot-sample-1')!;
    const b = occOn(MONDAY_A, 'slot-sample-3')!;
    app.swapOccurrences(a, b);
    expect(app.swapFor).toBeNull();
    const swapped = activeOccurrences(getOccurrences(app.data, MONDAY_A));
    expect(swapped.find((o) => o.changeType === 'swap' && o.periodIndex === 0)?.subjectId).toBe('subj-english');
    expect(swapped.find((o) => o.changeType === 'swap' && o.periodIndex === 3)?.subjectId).toBe('subj-math');

    const marker = getOccurrences(app.data, MONDAY_A).find((o) => o.changeType === 'swap' && o.periodIndex === 0)!;
    app.revertOccurrence(marker);
    expect(app.data.changes).toHaveLength(0);
    expect(activeOccurrences(getOccurrences(app.data, MONDAY_A)).find((o) => o.periodIndex === 0)?.subjectId).toBe('subj-math');
  });

  it('opens quick add target and adds a task from the store', () => {
    app.openQuickAdd('task');
    expect(app.quickAdd?.mode).toBe('task');
    expect(app.overlayOpen).toBe(true);
    app.closeQuickAdd();
    expect(app.overlayOpen).toBe(false);

    const id = app.addTask({ title: 'Revise limits', subjectId: 'subj-math', dueDate: '2026-12-29', dueTime: '18:00', estimateMinutes: 30 });
    const task = app.task(id);
    expect(task).toMatchObject({ title: 'Revise limits', done: false, priority: 'medium', scheduledDate: null });
    app.undo();
    expect(app.task(id)).toBeUndefined();
    app.redo();
    expect(app.task(id)?.title).toBe('Revise limits');
  });
});

describe('task scheduling and timer', () => {
  it('schedules a task into a free slot and refuses a clash with a class', () => {
    const task = app.data.tasks.find((t) => t.id === 'task-sample-essay')!;
    // Tuesday lunch gap 12:05-13:00
    const ok = app.scheduleTask(task.id, '2026-12-29', 12 * 60 + 5, 45);
    expect(ok.ok).toBe(true);
    const saved = app.task(task.id)!;
    expect(saved).toMatchObject({ scheduledDate: '2026-12-29', scheduledStart: '12:05', scheduledMinutes: 45 });

    const clash = app.scheduleTask('task-sample-words', '2026-12-29', 10 * 60 + 30, 20);
    expect(clash.ok).toBe(false);
    expect(clash.reason).toContain('overlaps');

    app.unscheduleTask(task.id);
    expect(app.task(task.id)?.scheduledDate).toBeNull();
  });

  it('tracks focus time on a linked task, auto-starts a break, and returns after the break', () => {
    app.setTimerPreset('preset-25');
    app.setTimerTask('task-sample-essay');
    const task = app.task('task-sample-essay')!;
    expect(task.spentMinutes).toBe(0);
    expect(app.data.timer).toMatchObject({ phase: 'focus', status: 'idle' });

    vi.setSystemTime(new Date(2026, 11, 28, 7, 0, 0));
    app.now = Date.now();
    app.requestStartTimer();
    expect(app.timerConflict).toBeNull();
    expect(app.data.timer.status).toBe('running');
    expect(app.timerRemaining(app.now)).toBe(25 * 60);

    // Ten minutes pass while the window is hidden.
    vi.setSystemTime(new Date(2026, 11, 28, 7, 10, 0));
    app.onTick();
    expect(app.timerRemaining(app.now)).toBe(15 * 60);
    expect(app.timerProgress(app.now)).toBeCloseTo(0.4, 2);

    app.pauseTimer();
    expect(app.data.timer.status).toBe('paused');
    vi.setSystemTime(new Date(2026, 11, 28, 7, 12, 0));
    app.onTick();
    expect(app.timerRemaining(app.now)).toBe(15 * 60);

    // Resume, then finish the focus phase.
    app.requestStartTimer();
    expect(app.data.timer.status).toBe('running');
    vi.setSystemTime(new Date(2026, 11, 28, 7, 27, 0));
    app.onTick();
    expect(app.data.timer).toMatchObject({ phase: 'break', status: 'running', round: 1 });
    // Whole 25 minutes are recorded on the task and as a session.
    expect(app.task('task-sample-essay')?.spentMinutes).toBe(25);
    expect(app.data.sessions).toHaveLength(1);
    expect(app.data.sessions[0]).toMatchObject({ taskId: 'task-sample-essay', minutes: 25, subjectId: 'subj-literature' });

    // Five minute break finishes on its own and returns to an idle focus phase.
    vi.setSystemTime(new Date(2026, 11, 28, 7, 32, 0));
    app.onTick();
    expect(app.data.timer).toMatchObject({ phase: 'focus', status: 'idle', round: 1, remainingSec: 25 * 60 });

    app.addFiveMinutes();
    expect(app.data.timer.remainingSec).toBe(30 * 60);
  });

  it('keeps the remaining time exact when pausing and resuming repeatedly', () => {
    app.setTimerPreset('preset-25');
    app.resetTimer();
    const t0 = new Date(2026, 11, 28, 7, 0, 0).getTime();
    vi.setSystemTime(t0);
    app.now = t0;
    app.startTimer();
    const expectedEnd = t0 + 25 * 60_000;
    expect(app.data.timer.endsAt).toBe(expectedEnd);

    // Run 150 ms, pause 100 ms, resume, twelve times. Only the real paused time
    // (100 ms per cycle) may move endsAt; rounding to whole seconds used to add a
    // full extra second on every resume (25:00 -> 25:01 -> 25:02 ...).
    let t = t0;
    let pausedMs = 0;
    for (let i = 0; i < 12; i++) {
      t += 150;
      vi.setSystemTime(t);
      app.now = t;
      app.pauseTimer();
      expect(app.data.timer.status).toBe('paused');
      // Paused time shows whole seconds, rounded up like the running clock.
      expect(app.timerRemaining(t)).toBe(Math.ceil((expectedEnd + pausedMs - t) / 1000));
      expect(app.data.timer.remainingSec).toBeCloseTo((expectedEnd + pausedMs - t) / 1000, 3);
      t += 100;
      pausedMs += 100;
      vi.setSystemTime(t);
      app.now = t;
      app.startTimer();
      expect(app.data.timer.status).toBe('running');
      expect(app.data.timer.endsAt).toBe(expectedEnd + pausedMs);
      expect(app.data.timer.remainingSec).toBeCloseTo((expectedEnd + pausedMs - t) / 1000, 3);
    }
    expect(app.data.timer.endsAt).toBe(expectedEnd + pausedMs);
    expect(pausedMs).toBe(1200);
  });

  it('after four focus rounds starts a long break and resets the round count', () => {
    app.setTimerPreset('preset-25');
    app.resetTimer();
    let now = new Date(2026, 11, 28, 7, 0, 0);
    vi.setSystemTime(now);
    // Run four complete focus + break rounds. Breaks are 5 min; the fourth is 15 min.
    for (let round = 1; round <= 4; round++) {
      app.startTimer();
      now = new Date(now.getTime() + 25 * 60_000);
      vi.setSystemTime(now);
      app.onTick();
      expect(app.data.timer.round).toBe(round);
      expect(app.data.timer.phase).toBe(round === 4 ? 'longBreak' : 'break');
      expect(app.data.timer.durationSec).toBe((round === 4 ? 15 : 5) * 60);
      now = new Date(now.getTime() + (round === 4 ? 15 : 5) * 60_000);
      vi.setSystemTime(now);
      app.onTick();
      expect(app.data.timer.phase).toBe('focus');
      expect(app.data.timer.status).toBe('idle');
    }
    expect(app.data.timer.round).toBe(0);
  });

  it('warns when a focus session would run into the next class and can shorten it', () => {
    app.setTimerPreset('preset-25');
    app.resetTimer();
    // Monday 07:45; the first class starts at 08:00.
    vi.setSystemTime(new Date(2026, 11, 28, 7, 45, 0));
    app.now = Date.now();
    app.requestStartTimer();
    expect(app.data.timer.status).toBe('idle');
    const conflict = app.timerConflict;
    expect(conflict).not.toBeNull();
    expect(conflict?.className).toBe('Toán học');
    expect(conflict?.room).toBe('A201');
    expect(conflict?.shortenSec).toBe(14 * 60 + 30); // ends 30 seconds before 08:00

    app.cancelTimerConflict();
    expect(app.timerConflict).toBeNull();
    expect(app.data.timer.status).toBe('idle');

    app.requestStartTimer();
    expect(app.timerConflict).not.toBeNull();
    app.shortenAndStartTimer();
    expect(app.timerConflict).toBeNull();
    expect(app.data.timer.status).toBe('running');
    expect(app.data.timer.durationSec).toBe(14 * 60 + 30);
    expect(app.timerRemaining(app.now)).toBe(14 * 60 + 30);
    // The shortened focus phase finishes before the class starts.
    vi.setSystemTime(new Date(2026, 11, 28, 7, 59, 30));
    app.now = Date.now();
    app.onTick();
    expect(app.data.timer.phase).toBe('break');
  });

  it('remembers a task link across a timer preset change', () => {
    app.setTimerTask('task-sample-chem');
    app.setTimerPreset('preset-50');
    expect(app.currentPreset().id).toBe('preset-50');
    expect(app.data.timer.taskId).toBe('task-sample-chem');
    expect(app.timerRemaining(app.now)).toBe(50 * 60);

    app.saveTimerPreset({ id: '', name: '15 / 3', focusMin: 15, breakMin: 3, longBreakMin: 10, longBreakEvery: 3 });
    const custom = app.data.timerPresets.find((p) => p.name === '15 / 3')!;
    expect(custom).toBeDefined();
    expect(app.data.timer.presetId).toBe(custom.id);
    expect(app.timerRemaining(app.now)).toBe(15 * 60);

    app.deleteTimerPreset(custom.id);
    expect(app.data.timerPresets.some((p) => p.id === custom.id)).toBe(false);
    expect(app.data.timer.presetId).not.toBe(custom.id);
  });

  it('supports adding a class from the store at a given date and period', () => {
    expect(app.addClassAt('subj-music', '2026-12-29', 7, 1)).toBe(true);
    const tue = activeOccurrences(getOccurrences(app.data, '2026-12-29'));
    expect(tue.some((o) => o.subjectId === 'subj-music' && o.periodIndex === 7 && o.source === 'base')).toBe(true);
    // Adding outside the term is refused.
    expect(app.addClassAt('subj-music', addDays('2026-12-29', 500), 0, 1)).toBe(false);
  });
});

describe('background & performance settings', () => {
  it('offers only 1, 2, 5, 10, 15 minutes and Never, defaulting to 5', () => {
    expect([...IDLE_TIMEOUT_OPTIONS]).toEqual([1, 2, 5, 10, 15, 0]);
    expect(createEmptyState().settings.webViewIdleTimeoutMin).toBe(5);
    expect(normalizeIdleTimeout(1)).toBe(1);
    expect(normalizeIdleTimeout(2)).toBe(2);
    expect(normalizeIdleTimeout(5)).toBe(5);
    expect(normalizeIdleTimeout(10)).toBe(10);
    expect(normalizeIdleTimeout(15)).toBe(15);
    expect(normalizeIdleTimeout(0)).toBe(0);
    expect(normalizeIdleTimeout('10')).toBe(10);
    expect(normalizeIdleTimeout(7)).toBe(5);
    expect(normalizeIdleTimeout(-1)).toBe(5);
    expect(normalizeIdleTimeout(null)).toBe(5);
    expect(normalizeIdleTimeout(undefined)).toBe(5);
    expect(normalizeIdleTimeout('never')).toBe(5);
  });

  it('updates the setting immediately and normalizes invalid values', () => {
    app.setWebViewIdleTimeout(15);
    expect(app.data.settings.webViewIdleTimeoutMin).toBe(15);
    app.setWebViewIdleTimeout(0);
    expect(app.data.settings.webViewIdleTimeoutMin).toBe(0);
    app.updateSettings({ webViewIdleTimeoutMin: 42 });
    expect(app.data.settings.webViewIdleTimeoutMin).toBe(5);
  });

  it('fills defaults for older saves without the idle timeout or UI state', () => {
    const saved = createSampleState('2026-12-28') as any;
    delete saved.settings.webViewIdleTimeoutMin;
    delete saved.ui;
    const restored = hydrateState(saved);
    expect(restored.settings.webViewIdleTimeoutMin).toBe(5);
    expect(restored.ui).toEqual({
      view: 'week',
      previousView: 'today',
      timetableView: restored.settings.defaultView,
      selectedDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      settingsTab: 'schedule',
      panel: null
    });
  });

  it('clamps invalid saved timeout and UI values instead of throwing', () => {
    const saved = createSampleState('2026-12-28') as any;
    saved.settings.webViewIdleTimeoutMin = 99;
    saved.ui = {
      view: 'bogus', previousView: 'nope', timetableView: 'year',
      selectedDate: 'not-a-date', settingsTab: 'wat', panel: { type: 'task', taskId: 5 }
    };
    const restored = hydrateState(saved);
    expect(restored.settings.webViewIdleTimeoutMin).toBe(5);
    expect(restored.ui.view).toBe('week');
    expect(restored.ui.previousView).toBe('today');
    expect(restored.ui.timetableView).toBe(restored.settings.defaultView);
    expect(restored.ui.settingsTab).toBe('schedule');
    expect(restored.ui.panel).toBeNull();
    expect(restored.ui.selectedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(normalizeUiState(null, 'day', '2026-12-28').timetableView).toBe('day');
  });
});

describe('UI state and timer state survive WebView destruction', () => {
  it('persists view, date, settings tab and open panel, and restores them', () => {
    fresh();
    app.ready = true;
    const taskId = app.data.tasks[0].id;
    app.go('tasks');
    app.openTask(taskId);
    app.selectDate('2026-12-29');
    const before = app.data.revision;
    app.persistUi();
    expect(app.data.ui.view).toBe('tasks');
    expect(app.data.ui.panel).toEqual({ type: 'task', taskId });
    expect(app.data.ui.selectedDate).toBe('2026-12-29');
    expect(app.data.revision).toBe(before + 1);

    // No change: saving again does not bump the revision (no autosave loop).
    app.persistUi();
    expect(app.data.revision).toBe(before + 1);

    app.go('focus');
    app.persistUi();
    expect(app.data.ui.previousView).toBe('tasks');
    app.go('week');
    app.setTimetableView('month');
    app.setSettingsTab('general');
    app.persistUi();
    expect(app.data.ui).toMatchObject({
      view: 'week', previousView: 'tasks', timetableView: 'month', settingsTab: 'general', panel: null
    });

    // Simulate Rust loading the saved JSON into a freshly recreated WebView.
    const restored = hydrateState(JSON.parse(JSON.stringify(app.data)));
    expect(restored.ui).toEqual(app.data.ui);
    expect(restored.ui.previousView).toBe('tasks');
    app.ready = false;
  });

  it('drops a restored panel whose task or subject no longer exists', () => {
    const saved = createSampleState('2026-12-28');
    saved.ui.panel = { type: 'task', taskId: 'missing-task' };
    const hydrated = hydrateState(saved);
    // hydrateState keeps the raw panel; the store validates it when applying UI.
    expect(hydrated.ui.panel).toEqual({ type: 'task', taskId: 'missing-task' });
    (app as any).data = hydrated;
    (app as any).applyUiFromData(hydrated.ui);
    expect(app.panel).toBeNull();
  });

  it('merges Rust-owned timer, sessions and spent minutes without overwriting local edits', () => {
    fresh();
    const timerTaskId = app.data.timer.taskId ?? app.data.tasks[0].id;
    app.data.timer.taskId = timerTaskId;
    const edited = app.data.tasks.find((t) => t.id === timerTaskId)!;
    edited.title = 'Unsaved local title';

    const backend = JSON.parse(JSON.stringify(app.data));
    backend.timer.phase = 'break';
    backend.timer.status = 'running';
    backend.timer.remainingSec = 240;
    backend.timer.endsAt = app.now + 240_000;
    backend.tasks.find((t: any) => t.id === timerTaskId).spentMinutes = 37.5;
    backend.tasks.find((t: any) => t.id === timerTaskId).title = 'Old backend title';
    backend.sessions.push({
      id: 'session_abc', date: '2026-12-28', minutes: 25, subjectId: 'subj-math', taskId: timerTaskId
    });

    app.mergeTimerFromBackend(backend);
    expect(app.data.timer.phase).toBe('break');
    expect(app.data.timer.remainingSec).toBe(240);
    expect(app.data.tasks.find((t) => t.id === timerTaskId)?.spentMinutes).toBe(37.5);
    expect(app.data.tasks.find((t) => t.id === timerTaskId)?.title).toBe('Unsaved local title');
    expect(app.data.sessions.some((s) => s.id === 'session_abc')).toBe(true);
  });

  it('defers a timer merge while a local timer action is still unsaved', () => {
    fresh();
    const taskId = app.data.tasks[0].id;
    // Link a task: this marks the timer as dirty until the next successful save.
    app.setTimerTask(taskId);
    const backend = JSON.parse(JSON.stringify(app.data));
    backend.timer.status = 'paused';
    backend.timer.remainingSec = 99;
    backend.timer.endsAt = null;

    app.mergeTimerFromBackend(backend);
    expect(app.data.timer.status).not.toBe('paused');
    expect((app as any).timerSyncPending).toBe(true);
    expect((app as any).timerDirty).toBe(true);
  });
});
