import {
  DAY_SHORT, addDays, clamp, dateTimeMs, diffDays, fmtDuration, isoFromMs, minToTime,
  minutesOfDay, msToMinutesOfDay, startOfWeek, timeToMin, todayISO, weekdayOf, weekDates
} from './date';
import type {
  AppState, BellSchedule, CalendarChange, ClassSlot, Exam, FreeSlot, Lang, Occurrence, Period,
  SearchResult, Section, Settings, Subject, Task, Term, Weekday, WeekType
} from './types';

export const SECTION_LABELS: Record<Section, string> = {
  morning: 'Morning',
  afternoon: 'Afternoon',
  evening: 'Evening'
};
export const SECTION_ORDER: Section[] = ['morning', 'afternoon', 'evening'];

export function periodSection(period: Period): Section {
  const m = timeToMin(period.start);
  if (m < 12 * 60 + 30) return 'morning';
  if (m < 17 * 60) return 'afternoon';
  return 'evening';
}

export function activeTerm(state: AppState): Term {
  return state.terms.find((t) => t.id === state.activeTermId) ?? state.terms[0];
}

export function termWeekStart(term: Term): string {
  return startOfWeek(term.startDate);
}

export function totalTermWeeks(term: Term): number {
  return Math.max(1, Math.floor(diffDays(term.endDate, termWeekStart(term)) / 7) + 1);
}

export function weekTypeForDate(state: AppState, date: string, term = activeTerm(state)): WeekType {
  if (term.weekMode !== 'ab') return 'all';
  const idx = Math.floor(diffDays(startOfWeek(date), termWeekStart(term)) / 7);
  const parity = ((idx % 2) + 2) % 2;
  const aIsEven = term.abStart === 'A';
  return (parity === 0) === aIsEven ? 'A' : 'B';
}

export function weekLabel(state: AppState, mondayISO: string, term = activeTerm(state), lang: Lang = 'en'): string {
  const idx = Math.floor(diffDays(mondayISO, termWeekStart(term)) / 7) + 1;
  const vi = lang === 'vi';
  if (term.weekMode === 'ab') {
    const type = weekTypeForDate(state, mondayISO, term);
    return vi ? `Tuần ${type}` : `Week ${type}`;
  }
  if (idx < 1) return vi ? 'Trước học kì' : 'Before term';
  if (idx > totalTermWeeks(term)) return vi ? 'Sau học kì' : 'After term';
  return vi ? `Tuần ${idx}` : `Week ${idx}`;
}

export function getScheduleIdForDate(state: AppState, date: string): string {
  const dated = state.scheduleAssignments.dates[date];
  if (dated && state.bellSchedules.some((s) => s.id === dated)) return dated;
  const weekday = state.scheduleAssignments.weekdays[String(weekdayOf(date))];
  if (weekday && state.bellSchedules.some((s) => s.id === weekday)) return weekday;
  if (state.bellSchedules.some((s) => s.id === state.settings.defaultScheduleId)) {
    return state.settings.defaultScheduleId;
  }
  return state.bellSchedules[0]?.id ?? '';
}

export function getScheduleForDate(state: AppState, date: string): BellSchedule | undefined {
  const id = getScheduleIdForDate(state, date);
  return state.bellSchedules.find((s) => s.id === id) ?? state.bellSchedules[0];
}

export function getPeriodsForDate(state: AppState, date: string): Period[] {
  return getScheduleForDate(state, date)?.periods ?? [];
}

export function getPeriod(state: AppState, date: string, index: number): Period | undefined {
  return getPeriodsForDate(state, date)[index];
}

export function isHolidayOn(state: AppState, date: string) {
  return state.holidays.find((h) => date >= h.startDate && date <= h.endDate);
}

export function isDateInTerm(term: Term, date: string): boolean {
  return date >= term.startDate && date <= term.endDate;
}

export function subjectMap(state: AppState): Map<string, Subject> {
  return new Map(state.subjects.map((s) => [s.id, s]));
}

export function slotData(
  state: AppState, slot: ClassSlot | undefined, change?: CalendarChange
): { subjectId: string; room: string; teacher: string; termId: string } | null {
  if (!slot) return null;
  const subject = state.subjects.find((s) => s.id === slot.subjectId);
  if (!subject) return null;
  return {
    subjectId: slot.subjectId,
    room: slot.roomOverride || subject.room,
    teacher: slot.teacherOverride || subject.teacher,
    termId: slot.termId
  };
}

/** Generate every class that takes place on one date. */
export function getOccurrences(state: AppState, date: string): Occurrence[] {
  const term = activeTerm(state);
  if (!term || !isDateInTerm(term, date)) return [];
  const day = weekdayOf(date);
  const weekType = weekTypeForDate(state, date, term);
  const periods = getPeriodsForDate(state, date);
  const holiday = isHolidayOn(state, date);
  const subjects = subjectMap(state);
  const bySlot = new Map<string, Occurrence>();
  const result = new Map<string, Occurrence>();

  const makeOcc = (
    partial: Pick<Occurrence, 'key' | 'periodIndex' | 'subjectId' | 'room' | 'teacher'> &
      Partial<Occurrence>
  ): Occurrence => ({
    date, day, span: 1, changes: [], source: 'base', canceled: false, paused: !!holiday, ...partial
  });

  for (const slot of state.slots) {
    if (slot.termId !== term.id || slot.day !== day) continue;
    if (slot.startDate && date < slot.startDate) continue;
    if (slot.endDate && date > slot.endDate) continue;
    if (slot.weekType !== 'all' && slot.weekType !== weekType) continue;
    const subject = subjects.get(slot.subjectId);
    if (!subject) continue;
    if (slot.periodIndex < 0 || slot.periodIndex >= periods.length) continue;
    const span = clamp(slot.span || 1, 1, periods.length - slot.periodIndex);
    if (span < 1) continue;
    bySlot.set(slot.id, makeOcc({
      key: `${date}|slot:${slot.id}`,
      periodIndex: slot.periodIndex,
      span,
      subjectId: slot.subjectId,
      room: slot.roomOverride || subject.room,
      teacher: slot.teacherOverride || subject.teacher,
      slotId: slot.id,
      originKey: `${date}|slot:${slot.id}`
    }));
  }

  const dayChanges = state.changes
    .filter((c) => c.date === date || c.toDate === date || (c.swapDate ?? c.date) === date)
    .slice()
    .sort((a, b) => a.createdAt - b.createdAt);

  // 1. Per-class adjustments on this date.
  for (const change of dayChanges) {
    if (change.date !== date || !change.slotId) continue;
    if (change.type !== 'room' && change.type !== 'substitute' && change.type !== 'cancel' && change.type !== 'extend') continue;
    const occ = bySlot.get(change.slotId);
    if (!occ) continue;
    occ.changes.push(change);
    occ.changeId = change.id;
    occ.changeType = change.type;
    if (change.type === 'extend') {
      occ.span = clamp(change.span ?? occ.span, 1, periods.length - occ.periodIndex);
    } else if (change.type === 'room') {
      const subj = subjects.get(occ.subjectId);
      occ.room = change.room ?? subj?.room ?? '';
    } else if (change.type === 'substitute') {
      const subj = subjects.get(occ.subjectId);
      occ.teacher = change.teacher ?? subj?.teacher ?? '';
    } else {
      occ.canceled = true;
    }
  }
  for (const occ of bySlot.values()) result.set(occ.key, occ);

  const moveCopy = (
    sourceSlot: ClassSlot | undefined, sourceDate: string, targetPeriod: number,
    change: CalendarChange, sourceOcc?: Occurrence
  ): Occurrence | null => {
    const data = slotData(state, sourceSlot, change);
    if (!data || targetPeriod < 0 || targetPeriod >= periods.length) return null;
    if (data.termId !== term.id) return null;
    const span = clamp(sourceOcc?.span ?? sourceSlot?.span ?? 1, 1, periods.length - targetPeriod);
    const occ = makeOcc({
      key: `${date}|${change.type}:${change.id}:${sourceSlot?.id ?? 'x'}`,
      periodIndex: targetPeriod,
      span,
      subjectId: sourceOcc?.subjectId ?? data.subjectId,
      room: sourceOcc?.room ?? data.room,
      teacher: sourceOcc?.teacher ?? data.teacher,
      slotId: sourceSlot?.id,
      changeId: change.id,
      changeType: change.type,
      changes: [change],
      source: 'override',
      relocatedFrom: { date: sourceDate, periodIndex: sourceSlot?.periodIndex ?? targetPeriod }
    });
    return occ;
  };

  // 2. Moves: hide the original slot and show a copy at the new place.
  for (const change of dayChanges) {
    if (change.type !== 'move' || !change.slotId) continue;
    if (change.date === date) {
      const origin = bySlot.get(change.slotId);
      if (origin && !origin.canceled) {
        origin.changes.push(change);
        origin.canceled = true;
        origin.changeId = change.id;
        origin.changeType = 'move';
      }
    }
    if (change.toDate === date) {
      const sourceSlot = state.slots.find((s) => s.id === change.slotId);
      const sourceDate = change.date;
      const sourceOcc = sourceSlot
        ? getBaseOccurrenceForDate(state, sourceDate, change.slotId)
        : undefined;
      const occ = moveCopy(sourceSlot, sourceDate, change.toPeriodIndex ?? sourceSlot?.periodIndex ?? 0, change, sourceOcc ?? undefined);
      if (occ) result.set(occ.key, occ);
    }
  }

  // 3. Swaps: two classes exchange their places.
  for (const change of dayChanges) {
    if (change.type !== 'swap' || !change.slotId || !change.swapSlotId) continue;
    const dateA = change.date;
    const dateB = change.swapDate ?? change.date;
    const slotA = state.slots.find((s) => s.id === change.slotId);
    const slotB = state.slots.find((s) => s.id === change.swapSlotId);
    if (!slotA || !slotB) continue;

    if (dateA === date) {
      const originA = bySlot.get(slotA.id);
      if (originA && !originA.canceled) {
        originA.changes.push(change);
        originA.canceled = true;
        originA.changeId = change.id;
        originA.changeType = 'swap';
      }
      const occB = moveCopy(slotB, dateB, originA?.periodIndex ?? slotA.periodIndex, change, undefined);
      if (occB) {
        occB.key = `${date}|swap:${change.id}:toA`;
        result.set(occB.key, occB);
      }
    }
    if (dateB === date) {
      const originB = bySlot.get(slotB.id);
      if (originB && !originB.canceled) {
        originB.changes.push(change);
        originB.canceled = true;
        originB.changeId = change.id;
        originB.changeType = 'swap';
      }
      const occA = moveCopy(slotA, dateA, originB?.periodIndex ?? slotB.periodIndex, change, undefined);
      if (occA) {
        occA.key = `${date}|swap:${change.id}:toB`;
        result.set(occA.key, occA);
      }
    }
  }

  // 4. Extra classes.
  for (const change of dayChanges) {
    if (change.type !== 'extra' || change.date !== date || !change.subjectId) continue;
    const subject = subjects.get(change.subjectId);
    const periodIndex = change.periodIndex ?? -1;
    if (!subject || periodIndex < 0 || periodIndex >= periods.length) continue;
    const occ = makeOcc({
      key: `${date}|extra:${change.id}`,
      periodIndex,
      span: clamp(change.span ?? 1, 1, periods.length - periodIndex),
      subjectId: subject.id,
      room: change.room ?? subject.room,
      teacher: change.teacher ?? subject.teacher,
      changeId: change.id,
      changeType: 'extra',
      changes: [change],
      source: 'extra'
    });
    result.set(occ.key, occ);
  }

  // A slot can only appear once; prefer the original object if both paths touched it.
  return [...result.values()].sort((a, b) => a.periodIndex - b.periodIndex || a.key.localeCompare(b.key));
}

/** Base occurrence for a slot on its own weekday (used when building moved/swapped copies). */
function getBaseOccurrenceForDate(state: AppState, date: string, slotId: string): Occurrence | null {
  const slot = state.slots.find((s) => s.id === slotId);
  if (!slot) return null;
  const term = activeTerm(state);
  if (slot.termId !== term.id) return null;
  if (slot.startDate && date < slot.startDate) return null;
  if (slot.endDate && date > slot.endDate) return null;
  const subject = state.subjects.find((s) => s.id === slot.subjectId);
  if (!subject) return null;
  const periods = getPeriodsForDate(state, date);
  if (slot.periodIndex < 0 || slot.periodIndex >= periods.length) return null;
  let span = clamp(slot.span || 1, 1, periods.length - slot.periodIndex);
  // Adjustments made to the source occurrence (room, teacher) follow the moved class.
  const adjustments = state.changes.filter(
    (c) => c.date === date && c.slotId === slotId && (c.type === 'room' || c.type === 'substitute')
  );
  let room = slot.roomOverride || subject.room;
  let teacher = slot.teacherOverride || subject.teacher;
  for (const c of adjustments) {
    if (c.type === 'room') room = c.room ?? subject.room;
    if (c.type === 'substitute') teacher = c.teacher ?? subject.teacher;
  }
  return {
    key: `${date}|slot:${slot.id}`,
    date, day: weekdayOf(date), periodIndex: slot.periodIndex, span,
    subjectId: subject.id, room, teacher, slotId: slot.id, originKey: `${date}|slot:${slot.id}`,
    changes: [], source: 'base', canceled: false, paused: isHolidayOn(state, date) !== undefined
  };
}

export function getOccurrencesRange(state: AppState, startDate: string, endDate: string): Occurrence[] {
  const out: Occurrence[] = [];
  let d = startDate;
  let guard = 0;
  while (d <= endDate && guard < 800) {
    out.push(...getOccurrences(state, d));
    d = addDays(d, 1);
    guard++;
  }
  return out;
}

export function activeOccurrences(occs: Occurrence[]): Occurrence[] {
  return occs.filter((o) => !o.canceled && !o.paused);
}

export function occurrenceStart(occ: Occurrence, periods: Period[]): string {
  return periods[occ.periodIndex]?.start ?? '00:00';
}

export function occurrenceEnd(occ: Occurrence, periods: Period[]): string {
  return periods[Math.min(periods.length - 1, occ.periodIndex + occ.span - 1)]?.end ?? occurrenceStart(occ, periods);
}

export function occurrenceMinutes(state: AppState, occ: Occurrence): number {
  const periods = getPeriodsForDate(state, occ.date);
  return Math.max(0, timeToMin(occurrenceEnd(occ, periods)) - timeToMin(occurrenceStart(occ, periods)));
}

export function formatOccurrenceTime(state: AppState, occ: Occurrence): string {
  const periods = getPeriodsForDate(state, occ.date);
  return `${occurrenceStart(occ, periods)}–${occurrenceEnd(occ, periods)}`;
}

/** Current / next class for a specific date, with minute ranges. */
export function classStateForDate(state: AppState, date: string, nowMin: number, nowDate = todayISO()) {
  if (date !== nowDate) return { current: null as Occurrence | null, next: null as Occurrence | null, currentStart: 0, currentEnd: 0, nextStart: 0 };
  const periods = getPeriodsForDate(state, date);
  const occs = activeOccurrences(getOccurrences(state, date)).map((o) => ({
    occ: o,
    startMin: timeToMin(occurrenceStart(o, periods)),
    endMin: timeToMin(occurrenceEnd(o, periods))
  }));
  let cur: (typeof occs)[number] | null = null;
  for (const item of occs) if (item.startMin <= nowMin && nowMin < item.endMin) cur = item;
  const next = cur ? occs.find((i) => i.startMin >= cur!.endMin) ?? null : occs.find((i) => i.startMin > nowMin) ?? null;
  return {
    current: cur?.occ ?? null,
    next: next?.occ ?? null,
    currentStart: cur?.startMin ?? 0,
    currentEnd: cur?.endMin ?? 0,
    nextStart: next?.startMin ?? 0
  };
}

export interface RowEntry { start: string; end: string; label: string; days: number[]; scheduleName: string; }
export interface RowInfo { index: number; entries: RowEntry[]; }

/** Row labels for a week when different days use different bell schedules. */
export function rowInfoForDates(state: AppState, dates: string[]): RowInfo[] {
  const schedules = dates.map((d) => getScheduleForDate(state, d));
  const rowCount = Math.max(0, ...schedules.map((s) => s?.periods.length ?? 0));
  const rows: RowInfo[] = [];
  for (let i = 0; i < rowCount; i++) {
    const map = new Map<string, RowEntry>();
    dates.forEach((date, di) => {
      const sch = schedules[di];
      const p = sch?.periods[i];
      if (!sch || !p) return;
      const key = `${p.start}|${p.end}|${p.label}`;
      let entry = map.get(key);
      if (!entry) {
        entry = { start: p.start, end: p.end, label: p.label, days: [], scheduleName: sch.name };
        map.set(key, entry);
      }
      entry.days.push(weekdayOf(date));
    });
    rows.push({ index: i, entries: [...map.values()] });
  }
  return rows;
}

export interface WeekStats {
  classMinutes: number;
  freeMinutes: number;
  freePeriods: number;
  bySubject: { subjectId: string; minutes: number; periods: number }[];
}

/** Weekly hours per subject and free time between the first and last class of each day. */
export function weekStats(state: AppState, mondayISO: string): WeekStats {
  const bySubject = new Map<string, { minutes: number; periods: number }>();
  let classMinutes = 0;
  let freeMinutes = 0;
  let freePeriods = 0;
  for (const date of weekDates(mondayISO)) {
    const periods = getPeriodsForDate(state, date);
    const occs = activeOccurrences(getOccurrences(state, date));
    if (!occs.length || !periods.length) continue;
    const covered = new Set<number>();
    let first = periods.length;
    let last = -1;
    for (const occ of occs) {
      const minutes = occurrenceMinutes(state, occ);
      classMinutes += minutes;
      const rec = bySubject.get(occ.subjectId) ?? { minutes: 0, periods: 0 };
      rec.minutes += minutes;
      rec.periods += occ.span;
      bySubject.set(occ.subjectId, rec);
      for (let i = occ.periodIndex; i < occ.periodIndex + occ.span && i < periods.length; i++) {
        covered.add(i);
        first = Math.min(first, i);
        last = Math.max(last, i);
      }
    }
    if (last >= first) {
      const dayStart = timeToMin(periods[first].start);
      const dayEnd = timeToMin(periods[last].end);
      freeMinutes += Math.max(0, dayEnd - dayStart - occs.reduce((sum, o) => sum + occurrenceMinutes(state, o), 0));
      for (let i = first; i <= last; i++) if (!covered.has(i)) freePeriods++;
    }
  }
  return {
    classMinutes,
    freeMinutes,
    freePeriods,
    bySubject: [...bySubject.entries()]
      .map(([subjectId, v]) => ({ subjectId, ...v }))
      .sort((a, b) => b.minutes - a.minutes)
  };
}

export function defaultDayWindow(state: AppState, date: string): { start: number; end: number } {
  const periods = getPeriodsForDate(state, date);
  if (!periods.length) return { start: 8 * 60, end: 21 * 60 };
  return {
    start: Math.min(...periods.map((p) => timeToMin(p.start))),
    end: Math.max(...periods.map((p) => timeToMin(p.end)))
  };
}

/** Task intervals that already occupy time on a date. */
export function scheduledTaskIntervals(state: AppState, date: string, ignoreTaskId?: string) {
  return state.tasks
    .filter((t) => !t.done && t.scheduledDate === date && t.scheduledStart && t.id !== ignoreTaskId)
    .map((t) => {
      const start = timeToMin(t.scheduledStart);
      return { start, end: start + Math.max(5, t.scheduledMinutes ?? t.estimateMinutes), task: t };
    });
}

export function classIntervals(state: AppState, date: string) {
  const periods = getPeriodsForDate(state, date);
  return activeOccurrences(getOccurrences(state, date)).map((occ) => ({
    start: timeToMin(occurrenceStart(occ, periods)),
    end: timeToMin(occurrenceEnd(occ, periods)),
    occ
  }));
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** True if no class and no other scheduled task overlaps this time. */
export function isTimeFree(state: AppState, date: string, start: number, end: number, ignoreTaskId?: string): boolean {
  if (end <= start) return false;
  if (overlaps(start, end, 0, 24 * 60) === false) return false;
  for (const c of classIntervals(state, date)) if (overlaps(start, end, c.start, c.end)) return false;
  for (const t of scheduledTaskIntervals(state, date, ignoreTaskId)) if (overlaps(start, end, t.start, t.end)) return false;
  return true;
}

/** Find free slots before the due date. They never overlap a class or another scheduled task. */
export function suggestFreeSlots(state: AppState, task: Task, allTasks: Task[] = state.tasks, limit = 3): FreeSlot[] {
  const out: FreeSlot[] = [];
  const today = todayISO();
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const dueDate = task.dueDate < today ? today : task.dueDate;
  const dueMin = timeToMin(task.dueTime || '23:59');
  const desired = clamp(task.estimateMinutes || 25, 15, 180);
  const maxDays = 45;
  let date = today;
  for (let i = 0; i <= maxDays && date <= dueDate && out.length < limit; i++) {
    const win = defaultDayWindow(state, date);
    let winStart = win.start;
    const winEnd = date === dueDate ? Math.min(win.end, dueMin) : win.end;
    if (date === today) {
      const rounded = Math.ceil((nowMin + 1) / 5) * 5;
      winStart = Math.max(winStart, rounded);
    }
    if (winEnd - winStart < 15) { date = addDays(date, 1); continue; }

    const busy: { start: number; end: number }[] = [];
    for (const c of classIntervals(state, date)) busy.push({ start: c.start, end: c.end });
    for (const t of allTasks) {
      if (t.done || t.id === task.id || t.scheduledDate !== date || !t.scheduledStart) continue;
      const s = timeToMin(t.scheduledStart);
      busy.push({ start: s, end: s + Math.max(5, t.scheduledMinutes ?? t.estimateMinutes) });
    }
    busy.sort((a, b) => a.start - b.start);
    // Clip gaps to the usable window.
    const gaps: { start: number; end: number }[] = [];
    let cursor = winStart;
    for (const b of busy) {
      if (b.end <= cursor) continue;
      if (b.start > cursor) gaps.push({ start: cursor, end: Math.min(b.start, winEnd) });
      cursor = Math.max(cursor, b.end);
      if (cursor >= winEnd) break;
    }
    if (cursor < winEnd) gaps.push({ start: cursor, end: winEnd });
    const fitting = gaps.filter((g) => g.end - g.start >= Math.min(desired, 15));
    if (fitting.length) {
      // Prefer a gap that fits the whole estimate. Otherwise take the largest gap of the day.
      const best = fitting.find((g) => g.end - g.start >= desired)
        ?? fitting.slice().sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
      out.push({
        date,
        start: minToTime(best.start),
        end: minToTime(Math.min(best.end, best.start + desired)),
        minutes: Math.min(desired, best.end - best.start)
      });
    }
    date = addDays(date, 1);
  }
  return out;
}

export function scheduleTaskAt(state: AppState, task: Task, date: string, startMin: number, minutes?: number): { ok: boolean; endMin?: number; reason?: string } {
  const dur = clamp(minutes ?? task.estimateMinutes ?? 25, 5, 600);
  const endMin = startMin + dur;
  if (endMin > 24 * 60) return { ok: false, reason: 'That would run past midnight.' };
  const completeShort = date === task.dueDate && endMin > timeToMin(task.dueTime || '23:59');
  if (completeShort) return { ok: false, reason: 'That would run past the due time.' };
  if (!isTimeFree(state, date, startMin, endMin, task.id)) {
    return { ok: false, reason: 'That time overlaps a class or another task.' };
  }
  return { ok: true, endMin };
}

export function isTaskOverdue(task: Task, nowMs: number): boolean {
  return !task.done && dateTimeMs(task.dueDate, task.dueTime || '23:59') < nowMs;
}

export function taskDueLabel(task: Task, today: string, lang: Lang = 'en'): string {
  const diff = diffDays(task.dueDate, today);
  if (lang === 'vi') {
    if (diff === 0) return `Hôm nay, ${task.dueTime}`;
    if (diff === 1) return `Ngày mai, ${task.dueTime}`;
    if (diff === -1) return `Hôm qua, ${task.dueTime}`;
    return `${diff > 0 ? 'Còn ' + diff + ' ngày' : Math.abs(diff) + ' ngày trước'}, ${task.dueTime}`;
  }
  if (diff === 0) return `Today, ${task.dueTime}`;
  if (diff === 1) return `Tomorrow, ${task.dueTime}`;
  if (diff === -1) return `Yesterday, ${task.dueTime}`;
  return `${diff > 0 ? 'In ' + diff + ' days' : Math.abs(diff) + ' days ago'}, ${task.dueTime}`;
}

/** Next occurrence date (strictly after afterDate) for a subject. */
export function nextClassDateForSubject(state: AppState, subjectId: string, afterDate: string): { date: string; periodIndex: number; start: string } | null {
  const term = activeTerm(state);
  if (!term) return null;
  let date = addDays(afterDate, 1);
  const end = term.endDate < addDays(afterDate, 90) ? term.endDate : addDays(afterDate, 90);
  while (date <= end) {
    const occs = activeOccurrences(getOccurrences(state, date)).filter((o) => o.subjectId === subjectId);
    if (occs.length) {
      const periods = getPeriodsForDate(state, date);
      return { date, periodIndex: occs[0].periodIndex, start: occurrenceStart(occs[0], periods) };
    }
    date = addDays(date, 1);
  }
  return null;
}

/** Next class start for the focus timer warning. Looks at today and tomorrow. */
export function nextClassStartAfter(state: AppState, nowMs: number): { date: string; startMs: number; start: string; occ: Occurrence } | null {
  const today = isoFromMs(nowMs);
  for (let i = 0; i < 2; i++) {
    const date = addDays(today, i);
    const periods = getPeriodsForDate(state, date);
    for (const occ of activeOccurrences(getOccurrences(state, date))) {
      const startMs = dateTimeMs(date, occurrenceStart(occ, periods));
      if (startMs > nowMs) return { date, startMs, start: occurrenceStart(occ, periods), occ };
    }
  }
  return null;
}

export function nextExam(state: AppState, today = todayISO()): { exam: Exam; daysLeft: number } | null {
  const list = state.exams
    .filter((e) => e.date >= today)
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  if (!list.length) return null;
  return { exam: list[0], daysLeft: diffDays(list[0].date, today) };
}

export function searchState(state: AppState, query: string): SearchResult[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const term = activeTerm(state);
  if (!term) return [];
  const results: SearchResult[] = [];
  const today = todayISO();
  const subjById = subjectMap(state);

  // Classes: keep the next occurrence for each weekly slot.
  const rangeStart = today > term.startDate ? today : term.startDate;
  const occs = getOccurrencesRange(state, rangeStart, term.endDate).filter((o) => !o.canceled);
  const grouped = new Map<string, Occurrence>();
  for (const o of occs) {
    const subject = subjById.get(o.subjectId);
    if (!subject) continue;
    const hay = `${subject.name} ${subject.shortName} ${o.teacher} ${o.room}`.toLowerCase();
    if (!hay.includes(q)) continue;
    const groupKey = o.slotId ?? o.key;
    if (!grouped.has(groupKey)) grouped.set(groupKey, o);
  }
  for (const occ of grouped.values()) {
    const subject = subjById.get(occ.subjectId);
    if (!subject) continue;
    const periods = getPeriodsForDate(state, occ.date);
    results.push({
      id: `class:${occ.key}`, kind: 'class', title: subject.name,
      detail: `${occ.teacher || 'No teacher'} · ${occ.room || 'No room'} · ${DAY_SHORT[occ.day - 1]} ${periods[occ.periodIndex]?.start ?? ''}`,
      date: occ.date, periodIndex: occ.periodIndex, subjectId: subject.id
    });
  }

  for (const task of state.tasks) {
    const subject = subjById.get(task.subjectId);
    const hay = `${task.title} ${subject?.name ?? ''} ${task.notes}`.toLowerCase();
    if (!hay.includes(q)) continue;
    results.push({
      id: `task:${task.id}`, kind: 'task', title: task.title,
      detail: `${subject?.name ?? 'No subject'} · Due ${task.dueDate} ${task.dueTime}${task.done ? ' · Done' : ''}`,
      taskId: task.id
    });
  }

  for (const exam of state.exams) {
    const subject = subjById.get(exam.subjectId);
    const hay = `${exam.title} ${subject?.name ?? ''} ${exam.room} ${exam.notes}`.toLowerCase();
    if (!hay.includes(q)) continue;
    results.push({
      id: `exam:${exam.id}`, kind: 'exam', title: exam.title,
      detail: `${subject?.name ?? 'No subject'} · ${exam.date} ${exam.time}${exam.room ? ' · ' + exam.room : ''}`,
      date: exam.date, subjectId: exam.subjectId
    });
  }
  return results.slice(0, 18);
}

export function isWithinQuietHours(settings: Settings, minutes: number): boolean {
  if (!settings.quietEnabled) return false;
  const start = timeToMin(settings.quietStart);
  const end = timeToMin(settings.quietEnd);
  if (start === end) return false;
  const m = ((minutes % 1440) + 1440) % 1440;
  if (start < end) return m >= start && m < end;
  return m >= start || m < end;
}

export interface ReminderItem {
  key: string;
  fireAt: number;
  title: string;
  body: string;
}

/** Build the native reminder plan for the next few days. */
export function buildReminderPlan(state: AppState, nowMs: number, horizonDays = 7): ReminderItem[] {
  const settings = state.settings;
  if (!settings.remindersEnabled) return [];
  const items: ReminderItem[] = [];
  const today = isoFromMs(nowMs);
  const horizonEnd = nowMs + horizonDays * 86400_000;
  const subjects = subjectMap(state);
  const quiet = (minute: number) => isWithinQuietHours(settings, minute);

  for (let i = 0; i < horizonDays; i++) {
    const date = addDays(today, i);
    if (state.mutedDate === date) continue;
    const periods = getPeriodsForDate(state, date);
    for (const occ of activeOccurrences(getOccurrences(state, date))) {
      const subject = subjects.get(occ.subjectId);
      if (!subject) continue;
      const lead = subject.reminderMinutes ?? settings.reminderLeadMinutes;
      if (lead < 0) continue;
      const startMin = timeToMin(occurrenceStart(occ, periods));
      const startMs = dateTimeMs(date, minToTime(startMin));
      const fireAt = startMs - lead * 60_000;
      if (fireAt < nowMs - 120_000 || fireAt > horizonEnd) continue;
      if (quiet(startMin) || quiet(msToMinutesOfDay(fireAt))) continue;
      const when = lead > 0 ? `in ${lead} min` : 'now';
      const bring = subject.bring.length ? subject.bring.join(', ') : 'nothing listed';
      items.push({
        key: `class:${date}:${occ.key}:${startMin}:${lead}`,
        fireAt,
        title: `${subject.name} ${when === 'now' ? 'starts now' : 'in ' + lead + ' min'}`,
        body: `Room ${occ.room || 'not set'} · Starts ${minToTime(startMin)} · Bring: ${bring}`
      });
    }
  }

  for (const task of state.tasks) {
    if (task.done) continue;
    const lead = task.remindMinutes ?? settings.reminderLeadMinutes;
    if (lead < 0) continue;
    const dueMs = dateTimeMs(task.dueDate, task.dueTime || '23:59');
    const fireAt = dueMs - lead * 60_000;
    if (fireAt < nowMs - 120_000 || fireAt > horizonEnd) continue;
    if (state.mutedDate === isoFromMs(fireAt) || state.mutedDate === task.dueDate) continue;
    if (quiet(msToMinutesOfDay(fireAt))) continue;
    const subject = subjects.get(task.subjectId);
    const dueText = `${task.dueDate === today ? 'today' : task.dueDate} at ${task.dueTime}`;
    items.push({
      key: `task:${task.id}:${task.dueDate}:${task.dueTime}:${lead}`,
      fireAt,
      title: lead > 0 ? `Task due in ${lead} min: ${task.title}` : `Task due now: ${task.title}`,
      body: `${subject?.name ?? 'No subject'} · Due ${dueText}${task.priority === 'high' ? ' · High priority' : ''}`
    });
  }

  return items.sort((a, b) => a.fireAt - b.fireAt);
}

/** Build a reminder plan item during wizard/preview if the native type is not needed. */
export function reminderSummary(items: ReminderItem[]): string {
  if (!items.length) return 'No reminders planned';
  return `${items.length} reminder${items.length === 1 ? '' : 's'} planned`;
}

/** Short human label for a term, including archive state. */
export function termLabel(term: Term): string {
  return term.archived ? `${term.name} (archived)` : term.name;
}

/** Subject color for exam or task chips where no subject is set. */
export function examCountdownText(daysLeft: number, lang: Lang = 'en'): string {
  if (lang === 'vi') {
    if (daysLeft === 0) return 'Hôm nay';
    if (daysLeft === 1) return 'Ngày mai';
    return `Còn ${daysLeft} ngày`;
  }
  if (daysLeft === 0) return 'Today';
  if (daysLeft === 1) return 'Tomorrow';
  return `In ${daysLeft} days`;
}

/** Free time for one day between first and last class. */
export function dayFreeMinutes(state: AppState, date: string): number {
  const periods = getPeriodsForDate(state, date);
  const occs = activeOccurrences(getOccurrences(state, date));
  if (!occs.length || !periods.length) {
    const win = defaultDayWindow(state, date);
    return win.end - win.start;
  }
  let first = periods.length;
  let last = -1;
  let busy = 0;
  for (const occ of occs) {
    first = Math.min(first, occ.periodIndex);
    last = Math.max(last, occ.periodIndex + occ.span - 1);
    busy += occurrenceMinutes(state, occ);
  }
  return Math.max(0, timeToMin(periods[last].end) - timeToMin(periods[first].start) - busy);
}

export function durationLabel(minutes: number): string {
  return fmtDuration(minutes);
}
