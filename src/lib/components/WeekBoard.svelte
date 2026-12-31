<script lang="ts">
  import { tick } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { DAY_SHORT, addDays, clamp, dayShort, pad2, parseISO, startOfWeek, timeToMin, weekDates, weekdayOf } from '$lib/date';
  import { t } from '$lib/i18n';
  import type { CellRef, Occurrence, Period, Section, Task, Weekday } from '$lib/types';
  import {
    SECTION_LABELS, activeOccurrences, getOccurrences, getPeriodsForDate, getScheduleForDate,
    getScheduleIdForDate, isHolidayOn, periodSection, rowInfoForDates
  } from '$lib/timetable';
  import type { RowInfo } from '$lib/timetable';
  import { subjectColor } from '$lib/colors';
  import Icon from './Icon.svelte';

  interface Props {
    monday: string;
    primary?: boolean;
  }
  let { monday, primary = true }: Props = $props();

  type DisplayRow = { type: 'section'; section: Section; count: number } | { type: 'period'; periodIndex: number };
  interface TaskGroup { key: string; date: string; day: Weekday; periodIndex: number; tasks: Task[]; }

  interface TaskGroupWithPos extends TaskGroup { rowPos: number; col: number; }

  interface DragState {
    kind: 'move' | 'copy' | 'resize';
    occ: Occurrence;
    targetDate: string;
    targetPeriodIndex: number;
    span: number;
  }

  let boardEl: HTMLDivElement | undefined = $state();
  let quickInput: HTMLInputElement | undefined = $state();

  let collapsed = $state<Record<Section, boolean>>({ morning: false, afternoon: false, evening: false });
  let quickAdd = $state<{ cell: CellRef; value: string; index: number } | null>(null);
  let quickPos = $state({ left: 0, top: 0, width: 268 });
  let dragging = $state<DragState | null>(null);
  let hoverDrop = $state<string | null>(null);

  // Non-reactive pointer session data. Only this board's session is active at a time.
  let pendingBlock: { occ: Occurrence; x: number; y: number; ctrl: boolean; moved: boolean } | null = null;
  let selectDown: { start: CellRef; moved: boolean } | null = null;
  let paintDown = false;

  const baseDates = $derived(weekDates(monday));
  const dates = $derived(baseDates.filter((d) => app.data.settings.showWeekends || weekdayOf(d) <= 5));
  const zoom = $derived(clamp(app.data.settings.zoom, 0.75, 1.3));
  const compact = $derived(app.data.settings.density === 'compact');
  const rowH = $derived(Math.round((compact ? 44 : 66) * zoom));
  const sectionH = $derived(compact ? 24 : 27);
  const denseCell = $derived(rowH < 54);

  function taskVisualPeriodIndex(periods: Period[], startMin: number, endMin: number): number {
    if (!periods.length) return -1;
    for (let i = 0; i < periods.length; i++) {
      const s = timeToMin(periods[i].start);
      const e = timeToMin(periods[i].end);
      if (startMin >= s && startMin < e) return i;
    }
    for (let i = 0; i < periods.length; i++) {
      const s = timeToMin(periods[i].start);
      const e = timeToMin(periods[i].end);
      if (endMin > s && endMin <= e) return i;
    }
    for (let i = 0; i < periods.length; i++) if (timeToMin(periods[i].start) >= startMin) return i;
    return periods.length - 1;
  }

  let board = $derived.by(() => {
    const periodsByDate = new Map<string, Period[]>();
    const occsByDate = new Map<string, Occurrence[]>();
    let maxPeriods = 0;
    const occupied = new Set<number>();
    const taskGroupsBase = new Map<string, TaskGroup>();

    for (const d of dates) {
      const periods = getPeriodsForDate(app.data, d);
      const occs = getOccurrences(app.data, d);
      periodsByDate.set(d, periods);
      occsByDate.set(d, occs);
      maxPeriods = Math.max(maxPeriods, periods.length);
      for (const occ of occs) {
        for (let i = occ.periodIndex; i < occ.periodIndex + occ.span && i < periods.length; i++) occupied.add(i);
      }
      for (const task of app.data.tasks) {
        if (task.done || task.scheduledDate !== d || !task.scheduledStart) continue;
        const s = timeToMin(task.scheduledStart);
        const idx = taskVisualPeriodIndex(periods, s, s + Math.max(5, task.scheduledMinutes ?? task.estimateMinutes));
        if (idx < 0) continue;
        occupied.add(idx);
        const key = `${d}|${idx}`;
        const group = taskGroupsBase.get(key) ?? { key, date: d, day: weekdayOf(d), periodIndex: idx, tasks: [] };
        group.tasks.push(task);
        taskGroupsBase.set(key, group);
      }
    }

    const rowsMeta: RowInfo[] = rowInfoForDates(app.data, dates);
    const rowsToShow: number[] = [];
    for (let i = 0; i < maxPeriods; i++) {
      if (!app.data.settings.hideEmptyPeriods || occupied.has(i)) rowsToShow.push(i);
    }

    const sectionCounts: Record<Section, number> = { morning: 0, afternoon: 0, evening: 0 };
    const sectionForRow = new Map<number, Section>();
    for (const r of rowsToShow) {
      const entry = rowsMeta[r]?.entries[0];
      const sec: Section = entry ? periodSection({ id: '', start: entry.start, end: entry.end, label: entry.label }) : 'morning';
      sectionForRow.set(r, sec);
      sectionCounts[sec]++;
    }

    const displayRows: DisplayRow[] = [];
    const rowDisplayPos = new Map<number, number>();
    let lastSection: Section | null = null;
    for (const r of rowsToShow) {
      const sec = sectionForRow.get(r) ?? 'morning';
      if (sec !== lastSection) {
        displayRows.push({ type: 'section', section: sec, count: sectionCounts[sec] });
        lastSection = sec;
      }
      if (!collapsed[sec]) {
        displayRows.push({ type: 'period', periodIndex: r });
        rowDisplayPos.set(r, displayRows.length + 1);
      }
    }

    const taskGroups: TaskGroupWithPos[] = [];
    for (const group of taskGroupsBase.values()) {
      const rowPos = rowDisplayPos.get(group.periodIndex);
      const col = dates.indexOf(group.date) + 2;
      if (rowPos !== undefined && col >= 2) taskGroups.push({ ...group, rowPos, col });
    }

    return {
      periodsByDate, occsByDate, rowsMeta, maxPeriods, rowsToShow, displayRows, rowDisplayPos, taskGroups,
      hasPeriods: maxPeriods > 0,
      hiddenByEmpty: maxPeriods > 0 && rowsToShow.length === 0,
      anyCollapsed: (Object.keys(collapsed) as Section[]).some((s) => collapsed[s])
    };
  });

  let gridRows = $derived(`46px ${board.displayRows.map((r) => `${r.type === 'section' ? sectionH : rowH}px`).join(' ')}`.trim());

  let live = $derived.by(() => {
    const periods = getPeriodsForDate(app.data, app.today);
    const nowMin = app.nowMinutes;
    const items = activeOccurrences(getOccurrences(app.data, app.today)).map((o) => ({
      o,
      start: timeToMin(periods[o.periodIndex]?.start ?? '00:00'),
      end: timeToMin(periods[Math.min(periods.length - 1, o.periodIndex + o.span - 1)]?.end ?? '00:00')
    }));
    let cur: (typeof items)[number] | null = null;
    for (const it of items) if (it.start <= nowMin && nowMin < it.end) cur = it;
    const next = cur ? items.find((it) => it.start >= cur!.end) ?? null : items.find((it) => it.start > nowMin) ?? null;
    return { currentKey: cur?.o.key ?? null, nextKey: next?.o.key ?? null, currentStart: cur?.start ?? 0, currentEnd: cur?.end ?? 0 };
  });

  let qaSuggestions = $derived.by(() => {
    if (!quickAdd) return [];
    const q = quickAdd.value.trim().toLowerCase();
    const list = app.data.subjects.filter((s) => {
      if (!q) return true;
      return s.name.toLowerCase().includes(q) || s.shortName.toLowerCase().includes(q) || s.teacher.toLowerCase().includes(q);
    });
    return list.sort((a, b) => {
      const aStarts = a.name.toLowerCase().startsWith(q) ? 0 : 1;
      const bStarts = b.name.toLowerCase().startsWith(q) ? 0 : 1;
      return aStarts - bStarts || a.name.localeCompare(b.name);
    }).slice(0, 6);
  });

  let blockPositions = $derived.by(() => {
    const map = new Map<string, { start: number; span: number }>();
    for (const date of dates) {
      for (const occ of board.occsByDate.get(date) ?? []) {
        const positions: number[] = [];
        for (let p = occ.periodIndex; p < occ.periodIndex + occ.span; p++) {
          const pos = board.rowDisplayPos.get(p);
          if (pos !== undefined) positions.push(pos);
        }
        if (positions.length) map.set(occ.key, { start: Math.min(...positions), span: Math.max(...positions) - Math.min(...positions) + 1 });
      }
    }
    return map;
  });

  let dragPreview = $derived.by(() => {
    if (!dragging) return null;
    const d = dragging;
    const date = d.kind === 'resize' ? d.occ.date : d.targetDate;
    const startPeriod = d.kind === 'resize' ? d.occ.periodIndex : d.targetPeriodIndex;
    const span = d.kind === 'resize' ? d.span : d.occ.span;
    const col = dates.indexOf(date) + 2;
    if (col < 2) return null;
    const positions: number[] = [];
    for (let p = startPeriod; p < startPeriod + span; p++) {
      const pos = board.rowDisplayPos.get(p);
      if (pos !== undefined) positions.push(pos);
    }
    if (!positions.length) return null;
    const periods = board.periodsByDate.get(date) ?? [];
    let invalid = false;
    if (d.kind !== 'resize') {
      const others = activeOccurrences(getOccurrences(app.data, date));
      invalid = startPeriod < 0 || startPeriod >= periods.length || others.some((o) => {
        if (d.kind === 'move' && o.key === d.occ.key) return false;
        return startPeriod < o.periodIndex + o.span && startPeriod + span > o.periodIndex;
      });
    }
    const subject = app.subject(d.occ.subjectId);
    return {
      col, rowStart: Math.min(...positions), rowSpan: Math.max(...positions) - Math.min(...positions) + 1, invalid,
      color: subjectColor(subject?.color), name: subject?.name ?? 'Class',
      label: d.kind === 'move' ? 'Move here' : d.kind === 'copy' ? 'Copy here' : `${d.span} period${d.span === 1 ? '' : 's'}`
    };
  });

  function isCellSelected(date: string, periodIndex: number): boolean {
    const sel = app.selection;
    if (!sel) return false;
    const d1 = sel.anchor.date <= sel.focus.date ? sel.anchor.date : sel.focus.date;
    const d2 = sel.anchor.date <= sel.focus.date ? sel.focus.date : sel.anchor.date;
    const p1 = Math.min(sel.anchor.periodIndex, sel.focus.periodIndex);
    const p2 = Math.max(sel.anchor.periodIndex, sel.focus.periodIndex);
    return date >= d1 && date <= d2 && periodIndex >= p1 && periodIndex <= p2;
  }

  function occAtCell(date: string, periodIndex: number): Occurrence | undefined {
    return (board.occsByDate.get(date) ?? []).find((o) => periodIndex >= o.periodIndex && periodIndex < o.periodIndex + o.span);
  }

  function blockTime(occ: Occurrence): { start: string; end: string } {
    const periods = board.periodsByDate.get(occ.date) ?? [];
    return {
      start: periods[occ.periodIndex]?.start ?? '',
      end: periods[Math.min(periods.length - 1, occ.periodIndex + occ.span - 1)]?.end ?? ''
    };
  }

  function noteFor(occ: Occurrence) {
    return app.data.lessonNotes.find((n) => n.date === occ.date && n.subjectId === occ.subjectId && (occ.slotId ? n.slotId === occ.slotId : !n.slotId));
  }

  function stateLabel(occ: Occurrence): string {
    if (!occ.canceled) return '';
    if (occ.changeType === 'move') return t(app.lang, 'Moved');
    if (occ.changeType === 'swap') return t(app.lang, 'Swapped');
    return t(app.lang, 'Canceled');
  }

  function progressPct(occ: Occurrence): number {
    if (live.currentKey !== occ.key) return 0;
    const total = Math.max(1, live.currentEnd - live.currentStart);
    return clamp((app.nowMinutes - live.currentStart) / total, 0, 1);
  }

  function cellFromPoint(x: number, y: number): CellRef | null {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const cellEl = el?.closest('[data-cell-date]') as HTMLElement | null;
    if (!cellEl) return null;
    const date = cellEl.dataset.cellDate;
    const periodIndex = Number(cellEl.dataset.periodIndex);
    if (!date || !Number.isFinite(periodIndex)) return null;
    return { date, day: weekdayOf(date), periodIndex };
  }

  function closeQuickAdd() {
    quickAdd = null;
  }

  function openQuickAddAt(cell: CellRef, sourceEl?: HTMLElement | null) {
    const el = sourceEl ?? (boardEl?.querySelector(`[data-cell-date="${cell.date}"][data-period-index="${cell.periodIndex}"]`) as HTMLElement | null);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = 272;
    const left = clamp(r.left, 8, Math.max(8, window.innerWidth - width - 8));
    let top = r.bottom + 4;
    if (top + 250 > window.innerHeight - 8) top = Math.max(8, r.top - 258);
    app.panel = null;
    quickAdd = { cell, value: '', index: 0 };
    quickPos = { left, top, width };
    void tick().then(() => quickInput?.focus());
  }

  function chooseQuickSubject(subjectId: string) {
    if (!quickAdd) return;
    const cell = quickAdd.cell;
    quickAdd = null;
    if (app.addClassAt(subjectId, cell.date, cell.periodIndex)) {
      app.selection = null;
      app.activeCell = cell;
    }
  }

  function onQuickKeydown(e: KeyboardEvent) {
    if (!quickAdd) return;
    e.stopPropagation();
    const count = qaSuggestions.length;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (count) quickAdd.index = (quickAdd.index + 1) % count;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (count) quickAdd.index = (quickAdd.index - 1 + count) % count;
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      const pick = qaSuggestions[quickAdd.index] ?? qaSuggestions[0];
      if (pick) {
        chooseQuickSubject(pick.id);
      } else {
        const typed = quickAdd.value.trim().toLowerCase();
        const exact = app.data.subjects.find((s) => s.name.toLowerCase() === typed || s.shortName.toLowerCase() === typed);
        if (exact) chooseQuickSubject(exact.id);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      quickAdd = null;
    }
  }

  function onCellPointerDown(e: PointerEvent, cell: CellRef) {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (quickAdd) closeQuickAdd();
    if (e.shiftKey && app.selection) {
      app.selection = { anchor: app.selection.anchor, focus: cell };
      app.activeCell = cell;
      return;
    }
    app.activeCell = cell;
    app.selection = { anchor: cell, focus: cell };
    if (app.paintMode && app.paintSubjectId) {
      e.preventDefault();
      paintDown = true;
      if (!occAtCell(cell.date, cell.periodIndex)) app.addClassAt(app.paintSubjectId, cell.date, cell.periodIndex);
      return;
    }
    selectDown = { start: cell, moved: false };
  }

  function onBlockPointerDown(e: PointerEvent, occ: Occurrence, mode: 'body' | 'resize') {
    if (e.button !== 0) return;
    if (quickAdd) closeQuickAdd();
    const anchor: CellRef = { date: occ.date, day: occ.day, periodIndex: occ.periodIndex };
    if (mode === 'resize') {
      if (occ.source !== 'base' || occ.canceled || occ.paused || !occ.slotId) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = {
        kind: 'resize', occ: { ...occ, changes: [...occ.changes] }, targetDate: occ.date,
        targetPeriodIndex: occ.periodIndex + occ.span - 1, span: occ.span
      };
      pendingBlock = null;
      return;
    }
    e.stopPropagation();
    if (e.shiftKey && app.selection) {
      app.selection = { anchor: app.selection.anchor, focus: anchor };
      app.activeCell = anchor;
      return;
    }
    app.activeCell = anchor;
    app.selection = { anchor, focus: anchor };
    pendingBlock = { occ, x: e.clientX, y: e.clientY, ctrl: e.ctrlKey || e.metaKey, moved: false };
  }

  function startDraggingFromPending() {
    if (!pendingBlock) return;
    const p = pendingBlock;
    p.moved = true;
    if (p.occ.source !== 'base' || p.occ.canceled || p.occ.paused || !p.occ.slotId) {
      pendingBlock = null;
      return;
    }
    dragging = {
      kind: p.ctrl ? 'copy' : 'move', occ: { ...p.occ, changes: [...p.occ.changes] },
      targetDate: p.occ.date, targetPeriodIndex: p.occ.periodIndex, span: p.occ.span
    };
  }

  function updateDragTarget(x: number, y: number) {
    const d = dragging;
    if (!d) return;
    if (d.kind === 'resize') {
      const cells = boardEl?.querySelectorAll<HTMLElement>(`[data-cell-date="${d.occ.date}"][data-period-index]`);
      if (!cells || !cells.length) return;
      let bestIndex = d.occ.periodIndex + d.occ.span - 1;
      let bestDist = Infinity;
      cells.forEach((el) => {
        const idx = Number(el.dataset.periodIndex);
        if (idx < d.occ.periodIndex) return;
        const r = el.getBoundingClientRect();
        const dist = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const centerDist = Math.abs(y - (r.top + r.bottom) / 2) / 1000;
        const score = dist + centerDist;
        if (score < bestDist) { bestDist = score; bestIndex = idx; }
      });
      d.targetPeriodIndex = bestIndex;
      d.span = clamp(bestIndex - d.occ.periodIndex + 1, 1, 12);
      return;
    }
    const cell = cellFromPoint(x, y);
    if (!cell || !dates.includes(cell.date)) return;
    const periods = board.periodsByDate.get(cell.date) ?? [];
    if (cell.periodIndex < 0 || cell.periodIndex >= periods.length) return;
    d.targetDate = cell.date;
    d.targetPeriodIndex = cell.periodIndex;
  }

  function onWindowPointerDown(e: PointerEvent) {
    if (!quickAdd) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('.quick-add')) return;
    quickAdd = null;
  }

  function onPointerMove(e: PointerEvent) {
    if (!dragging && !pendingBlock && !selectDown && !paintDown) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      onPointerUp(e);
      return;
    }
    if (dragging) {
      e.preventDefault();
      updateDragTarget(e.clientX, e.clientY);
      return;
    }
    if (pendingBlock) {
      if (!pendingBlock.moved) {
        const dx = e.clientX - pendingBlock.x;
        const dy = e.clientY - pendingBlock.y;
        if (dx * dx + dy * dy > 25) startDraggingFromPending();
      }
      if (pendingBlock || dragging) return;
    }
    if (selectDown) {
      const cell = cellFromPoint(e.clientX, e.clientY);
      if (cell && dates.includes(cell.date) && app.selection) {
        const focus = app.selection.focus;
        if (focus.date !== cell.date || focus.periodIndex !== cell.periodIndex) {
          selectDown.moved = true;
          app.selection = { anchor: app.selection.anchor, focus: cell };
          app.activeCell = cell;
        }
      }
      return;
    }
    if (paintDown) {
      const cell = cellFromPoint(e.clientX, e.clientY);
      if (!cell || !dates.includes(cell.date) || !app.paintSubjectId) return;
      const periods = board.periodsByDate.get(cell.date) ?? [];
      if (cell.periodIndex < 0 || cell.periodIndex >= periods.length) return;
      if (occAtCell(cell.date, cell.periodIndex)) return;
      app.activeCell = cell;
      app.addClassAt(app.paintSubjectId, cell.date, cell.periodIndex);
    }
  }

  function onPointerUp(e: PointerEvent) {
    const d = dragging;
    dragging = null;
    if (d) {
      pendingBlock = null;
      selectDown = null;
      paintDown = false;
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      const inside = !!hit && !!boardEl && boardEl.contains(hit);
      if (!inside) return;
      const occ = app.occurrenceByKey(d.occ.key) ?? d.occ;
      if (d.kind === 'resize') {
        if (d.span !== d.occ.span) app.requestExtend(occ, d.span);
        return;
      }
      if (d.targetDate === occ.date && d.targetPeriodIndex === occ.periodIndex) return;
      const periods = board.periodsByDate.get(d.targetDate) ?? [];
      if (d.targetPeriodIndex < 0 || d.targetPeriodIndex >= periods.length) return;
      if (d.targetPeriodIndex + occ.span > periods.length) {
        app.notify('That class would run past the last period of the day.');
        return;
      }
      const occupied = activeOccurrences(getOccurrences(app.data, d.targetDate)).some((o) => {
        if (d.kind === 'move' && o.key === occ.key) return false;
        return d.targetPeriodIndex < o.periodIndex + o.span && d.targetPeriodIndex + occ.span > o.periodIndex;
      });
      if (occupied) {
        app.notify('That time already has a class.');
        return;
      }
      if (d.kind === 'move') app.requestMove(occ, d.targetDate, d.targetPeriodIndex);
      else app.requestCopy(occ, d.targetDate, d.targetPeriodIndex);
      return;
    }
    if (pendingBlock) {
      const p = pendingBlock;
      pendingBlock = null;
      if (!p.moved) app.panel = { type: 'class', occurrenceKey: p.occ.key };
      selectDown = null;
      paintDown = false;
      return;
    }
    if (selectDown) {
      const s = selectDown;
      selectDown = null;
      if (!s.moved) openQuickAddAt(s.start);
      return;
    }
    paintDown = false;
  }

  function onCellContext(e: MouseEvent, cell: CellRef) {
    e.preventDefault();
    e.stopPropagation();
    quickAdd = null;
    app.activeCell = cell;
    const occ = occAtCell(cell.date, cell.periodIndex);
    app.contextMenu = { x: e.clientX, y: e.clientY, cell, occurrenceKey: occ?.key };
  }

  function onBlockContext(e: MouseEvent, occ: Occurrence) {
    e.preventDefault();
    e.stopPropagation();
    quickAdd = null;
    const cell: CellRef = { date: occ.date, day: occ.day, periodIndex: occ.periodIndex };
    app.activeCell = cell;
    app.contextMenu = { x: e.clientX, y: e.clientY, cell, occurrenceKey: occ.key };
  }

  function onCellDragOver(e: DragEvent, date: string, periodIndex: number) {
    if (!e.dataTransfer?.types.includes('application/x-scaphe-task') && !e.dataTransfer?.types.includes('text/plain')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    hoverDrop = `${date}|${periodIndex}`;
  }

  function onCellDragLeave(e: DragEvent, date: string, periodIndex: number) {
    const key = `${date}|${periodIndex}`;
    const related = e.relatedTarget as Node | null;
    if (related && (e.currentTarget as HTMLElement).contains(related)) return;
    if (hoverDrop === key) hoverDrop = null;
  }

  function onCellDrop(e: DragEvent, date: string, periodIndex: number) {
    e.preventDefault();
    hoverDrop = null;
    const raw = e.dataTransfer?.getData('application/x-scaphe-task') || e.dataTransfer?.getData('text/plain') || '';
    const task = app.task(raw);
    if (!task) return;
    const period = (board.periodsByDate.get(date) ?? [])[periodIndex];
    if (!period) return;
    const result = app.scheduleTask(task.id, date, timeToMin(period.start), task.estimateMinutes);
    if (!result.ok) app.notify(result.reason ?? 'Could not schedule the task there.');
  }

  function toggleSection(section: Section) {
    collapsed[section] = !collapsed[section];
    quickAdd = null;
  }

  function defaultCell(): CellRef | null {
    const visibleRows = board.displayRows.filter((r): r is { type: 'period'; periodIndex: number } => r.type === 'period');
    if (!dates.length || !visibleRows.length) return null;
    const date = dates[0];
    return { date, day: weekdayOf(date), periodIndex: visibleRows[0].periodIndex };
  }

  function onGridKeydown(e: KeyboardEvent) {
    const target = e.target as HTMLElement | null;
    if (target && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (app.view !== 'week' || app.overlayOpen || quickAdd) return;
    const keyboardActive = primary || !!(app.selection && dates.includes(app.selection.anchor.date));
    if (!keyboardActive) return;
    const mod = e.ctrlKey || e.metaKey;
    const visiblePeriods = board.displayRows.filter((r): r is { type: 'period'; periodIndex: number } => r.type === 'period').map((r) => r.periodIndex);
    if (!visiblePeriods.length) return;
    const current = app.activeCell && dates.includes(app.activeCell.date) ? app.activeCell : null;

    if (mod && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      if (!app.selection && current) app.selection = { anchor: current, focus: current };
      app.copySelection();
      return;
    }
    if (mod && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      app.pasteClipboardAt(current);
      return;
    }
    if (mod && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      if (!app.selection && current) app.selection = { anchor: current, focus: current };
      app.duplicateSelection();
      return;
    }
    if (e.key === 'Escape') {
      dragging = null;
      pendingBlock = null;
      selectDown = null;
      paintDown = false;
      if (app.selection || app.activeCell) {
        e.preventDefault();
        app.selection = null;
        app.activeCell = null;
      }
      return;
    }
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      const base = current ?? defaultCell();
      if (!base) return;
      let date = base.date;
      let periodIndex = base.periodIndex;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const di = dates.indexOf(base.date);
        const ni = clamp(di + (e.key === 'ArrowLeft' ? -1 : 1), 0, dates.length - 1);
        const nd = dates[ni];
        const count = (board.periodsByDate.get(nd) ?? []).length;
        if (base.periodIndex < count) date = nd;
      } else {
        const pos = visiblePeriods.indexOf(base.periodIndex);
        const np = clamp((pos < 0 ? 0 : pos) + (e.key === 'ArrowUp' ? -1 : 1), 0, visiblePeriods.length - 1);
        periodIndex = visiblePeriods[np];
      }
      const cell: CellRef = { date, day: weekdayOf(date), periodIndex };
      app.activeCell = cell;
      if (e.shiftKey && app.selection) app.selection = { anchor: app.selection.anchor, focus: cell };
      else app.selection = { anchor: cell, focus: cell };
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const cell = current ?? defaultCell();
      if (!cell) return;
      const occ = occAtCell(cell.date, cell.periodIndex);
      if (occ) app.openOccurrence(occ);
      else {
        const el = boardEl?.querySelector(`[data-cell-date="${cell.date}"][data-period-index="${cell.periodIndex}"]`) as HTMLElement | null;
        openQuickAddAt(cell, el);
      }
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (!app.selection && !current) return;
      if (!app.selection && current) app.selection = { anchor: current, focus: current };
      const occs = app.selectionOccurrences();
      if (!occs.length && current) {
        const occ = occAtCell(current.date, current.periodIndex);
        if (occ) { e.preventDefault(); app.requestDeleteOccurrences([occ]); }
        return;
      }
      if (occs.length) {
        e.preventDefault();
        app.deleteSelection();
      }
    }
  }
</script>

<svelte:window
  onpointerdown={onWindowPointerDown}
  onpointermove={onPointerMove}
  onpointerup={onPointerUp}
  onpointercancel={onPointerUp}
  onkeydown={onGridKeydown}
/>

<div class="week-board" class:painting={app.paintMode} class:compact class:dense={denseCell} style={`--row-h:${rowH}px; --stack-gap:${compact ? 2 : 3}px;`}>
  {#if !board.hasPeriods}
    <div class="board-empty card">
      <div class="empty">
        <Icon name="calendar" size={20} />
        <strong>{t(app.lang, 'No periods for these days')}</strong>
        <span>{t(app.lang, 'Add period rows to the bell schedule, or pick another schedule in Settings.')}</span>
        <button class="btn sm primary" onclick={() => { app.setSettingsTab('schedule'); app.go('settings'); }}>{t(app.lang, 'Open timetable settings')}</button>
      </div>
    </div>
  {:else if board.hiddenByEmpty}
    <div class="board-empty card">
      <div class="empty">
        <Icon name="calendar" size={20} />
        <strong>{t(app.lang, 'No classes here yet')}</strong>
        <span>{t(app.lang, 'Empty periods are hidden. Turn that off to add classes to any cell, or open Settings to change this.')}</span>
        <div class="row">
          <button class="btn sm primary" onclick={() => app.updateSettings({ hideEmptyPeriods: false })}>{t(app.lang, 'Show empty periods')}</button>
          <button class="btn sm" onclick={() => app.setTimetableView('day')}>{t(app.lang, 'Open day view')}</button>
        </div>
      </div>
    </div>
  {:else}
    <div class="board-scroll" onscroll={() => { if (quickAdd) quickAdd = null; }}>
      <div
        class="week-grid"
        bind:this={boardEl}
        role="grid"
        aria-label={`Timetable for week of ${monday}`}
        style={`grid-template-columns: 68px repeat(${dates.length}, minmax(0, 1fr)); grid-template-rows: ${gridRows}; --zoom:${zoom};`}
      >
        <button class="corner" style="grid-row: 1; grid-column: 1" onclick={() => app.selectWeek(dates, board.maxPeriods)} title={t(app.lang, 'Select the whole week to copy or duplicate it')}>
          <span class="corner-week">{t(app.lang, 'Week')}</span>
          <small>{t(app.lang, 'Select all')}</small>
        </button>

        {#each dates as date, di (date)}
          {@const holiday = isHolidayOn(app.data, date)}
          {@const schedule = getScheduleForDate(app.data, date)}
          {@const nonDefault = !!schedule && getScheduleIdForDate(app.data, date) !== app.data.settings.defaultScheduleId}
          {@const isToday = date === app.today}
          <button
            class="day-head"
            class:today={isToday}
            style={`grid-row: 1; grid-column: ${di + 2};`}
            onclick={(e) => { if (e.shiftKey) app.selectDay(date, board.maxPeriods); else app.selectDate(date, true); }}
            title={`${dayShort(weekdayOf(date), app.lang)} ${date}${schedule ? ' · ' + schedule.name : ''}${holiday ? ' · ' + t(app.lang, 'Day off') + ': ' + holiday.name : ''}. ${t(app.lang, 'Click to open the day. Shift+click to select the whole day.')}`}
          >
            <span class="dh-main">
              <span class="dh-day">{dayShort(weekdayOf(date), app.lang)}</span>
              <span class="dh-date">{parseISO(date).getDate()}</span>
            </span>
            {#if holiday}
              <span class="dh-tag off">{t(app.lang, 'Day off')}</span>
            {:else if nonDefault && schedule}
              <span class="dh-tag sched">{schedule.name}</span>
            {:else if isToday}
              <span class="dh-tag today-tag">{t(app.lang, 'Today')}</span>
            {/if}
          </button>
        {/each}

        {#each board.displayRows as dr, di (dr.type === 'section' ? `sec-${dr.section}-${di}` : `row-${dr.periodIndex}`)}
          {@const gridRow = di + 2}
          {#if dr.type === 'section'}
            <button
              class="section-row"
              class:is-collapsed={collapsed[dr.section]}
              style={`grid-row: ${gridRow}; grid-column: 1 / -1;`}
              onclick={() => toggleSection(dr.section)}
              aria-expanded={!collapsed[dr.section]}
              title={collapsed[dr.section] ? `Show ${SECTION_LABELS[dr.section].toLowerCase()} periods` : `Collapse ${SECTION_LABELS[dr.section].toLowerCase()} periods`}
            >
              <span class="sec-name"><Icon name={collapsed[dr.section] ? 'chevron-right' : 'chevron-down'} size={14} />{t(app.lang, SECTION_LABELS[dr.section])}</span>
              <span class="sec-meta">{t(app.lang, '{n} periods', { n: dr.count })}{collapsed[dr.section] ? ' · ' + t(app.lang, 'hidden') : ''}</span>
            </button>
          {:else}
            {@const row = board.rowsMeta[dr.periodIndex]}
            <div class="row-label" style={`grid-row: ${gridRow}; grid-column: 1;`}>
              {#if row}
                <span class="rl-name">{row.entries[0].label}</span>
                <span class="rl-time">{row.entries[0].start}</span>
              {/if}
            </div>
            {#each dates as date, di (date)}
              {@const periods = board.periodsByDate.get(date) ?? []}
              {#if dr.periodIndex < periods.length}
                {@const occupied = occAtCell(date, dr.periodIndex)}
                {@const cursor = app.activeCell?.date === date && app.activeCell.periodIndex === dr.periodIndex}
                {@const dropKey = `${date}|${dr.periodIndex}`}
                <div
                  class="cell"
                  class:today-col={date === app.today}
                  class:selected={isCellSelected(date, dr.periodIndex)}
                  class:cursor={cursor}
                  class:drop-target={hoverDrop === dropKey}
                  style={`grid-row: ${gridRow}; grid-column: ${di + 2};`}
                  role="gridcell"
                  aria-label={`${dayShort(weekdayOf(date), app.lang)} ${date}, ${row?.entries[0]?.label ?? 'period ' + (dr.periodIndex + 1)}, ${occupied ? t(app.lang, 'has a class') : t(app.lang, 'empty')}`}
                  data-cell-date={date}
                  data-period-index={dr.periodIndex}
                  data-row-label={row?.entries[0]?.label ?? ''}
                  onpointerdown={(e) => onCellPointerDown(e, { date, day: weekdayOf(date), periodIndex: dr.periodIndex })}
                  oncontextmenu={(e) => onCellContext(e, { date, day: weekdayOf(date), periodIndex: dr.periodIndex })}
                  ondragover={(e) => onCellDragOver(e, date, dr.periodIndex)}
                  ondragleave={(e) => onCellDragLeave(e, date, dr.periodIndex)}
                  ondrop={(e) => onCellDrop(e, date, dr.periodIndex)}
                >
                  {#if row && row.entries.length > 1}
                    {@const entry = row.entries.find((en) => en.days.includes(weekdayOf(date) as Weekday))}
                    {#if entry}<span class="cell-time" aria-hidden="true">{entry.start}</span>{/if}
                  {/if}
                  {#if !occupied && !app.paintMode}
                    <span class="cell-add" aria-hidden="true"><Icon name="plus" size={16} /></span>
                  {/if}
                </div>
              {:else}
                <div class="cell disabled" style={`grid-row: ${gridRow}; grid-column: ${di + 2};`} aria-hidden="true"></div>
              {/if}
            {/each}
          {/if}
        {/each}

        {#each dates as date, di (date)}
          {@const periods = board.periodsByDate.get(date) ?? []}
          {#each board.occsByDate.get(date) ?? [] as occ (occ.key)}
            {@const pos = blockPositions.get(occ.key)}
            {@const subject = app.subject(occ.subjectId)}
            {#if pos && subject}
              {@const isCurrent = occ.key === live.currentKey}
              {@const isNext = occ.key === live.nextKey}
              {@const time = blockTime(occ)}
              {@const note = noteFor(occ)}
              {@const isChanged = occ.changes.length > 0 && !occ.canceled}
              {@const movable = occ.source === 'base' && !occ.canceled && !occ.paused}
              <div
                class="block"
                class:current={isCurrent}
                class:next={isNext}
                class:canceled={occ.canceled}
                class:paused={occ.paused && !occ.canceled}
                class:override={occ.source !== 'base' && !occ.canceled}
                class:extra={occ.source === 'extra'}
                class:compact={denseCell}
                style={`grid-row: ${pos.start} / span ${pos.span}; grid-column: ${di + 2}; --sc: ${subjectColor(subject.color)};`}
                data-occ-key={occ.key}
                role="button"
                tabindex="-1"
                aria-label={`${subject.name}, ${time.start} ${t(app.lang, 'to')} ${time.end}, ${t(app.lang, 'room')} ${occ.room || t(app.lang, 'not set')}${occ.canceled ? ', ' + t(app.lang, 'canceled') : ''}${isCurrent ? ', ' + t(app.lang, 'now') : isNext ? ', ' + t(app.lang, 'next') : ''}`}
                title={`${subject.name} · ${time.start}–${time.end} · ${occ.teacher || t(app.lang, 'No teacher')} · ${t(app.lang, 'Room')} ${occ.room || t(app.lang, 'not set')}${subject.bring.length ? ' · ' + t(app.lang, 'Bring:') + ' ' + subject.bring.join(', ') : ''}`}
                onpointerdown={(e) => onBlockPointerDown(e, occ, 'body')}
                oncontextmenu={(e) => onBlockContext(e, occ)}
              >
                <div class="block-top">
                  <span class="block-icon"><Icon name={subject.icon} size={denseCell ? 14 : 16} /></span>
                  <span class="block-name">{denseCell ? subject.shortName : subject.name}</span>
                  {#if isCurrent}
                    <span class="flag now">{t(app.lang, 'Now')}</span>
                  {:else if isNext}
                    <span class="flag next">{t(app.lang, 'Next')}</span>
                  {/if}
                  {#if occ.source === 'extra' && !occ.canceled}
                    <span class="flag extra">{t(app.lang, 'Extra')}</span>
                  {/if}
                  {#if isChanged}
                    <span class="change-dot" title={t(app.lang, 'Changed for this date')}><Icon name="edit" size={12} /></span>
                  {/if}
                </div>

                {#if occ.canceled}
                  <div class="block-meta"><span class="state-tag">{stateLabel(occ)}</span><span class="truncate">{occ.room || t(app.lang, 'No room')}</span></div>
                {:else if occ.paused}
                  <div class="block-meta"><span class="state-tag">{t(app.lang, 'Paused')}</span><span class="truncate">{occ.room || t(app.lang, 'No room')}</span></div>
                {:else}
                  <div class="block-meta">
                    <span class="truncate">{occ.room || t(app.lang, 'No room')}</span>
                    {#if !denseCell && occ.teacher}
                      <span class="sep">·</span><span class="truncate">{occ.teacher}</span>
                    {/if}
                  </div>
                  {#if !denseCell}
                    <div class="block-foot">
                      <span>{time.start}–{time.end}</span>
                      {#if note}
                        <span class="note-flag" title={note.text}><Icon name="edit" size={12} /> {t(app.lang, 'note')}</span>
                      {/if}
                    </div>
                  {/if}
                {/if}

                {#if isCurrent}
                  <span class="current-bar" aria-hidden="true"><span style={`transform: scaleX(${progressPct(occ)});`}></span></span>
                {/if}
                {#if movable}
                  <span
                    class="resize-handle"
                    role="presentation"
                    title={t(app.lang, 'Drag down to make this class longer')}
                    onpointerdown={(e) => onBlockPointerDown(e, occ, 'resize')}
                  ></span>
                {/if}
              </div>
            {/if}
          {/each}
        {/each}

        {#each board.taskGroups as group (group.key)}
          <div class="task-stack" style={`grid-row: ${group.rowPos}; grid-column: ${group.col};`}>
            {#each group.tasks as task (task.id)}
              <button
                class="task-chip"
                style={`--sc: ${subjectColor(app.subject(task.subjectId)?.color)};`}
                onpointerdown={(e) => e.stopPropagation()}
                onclick={(e) => { e.stopPropagation(); app.openTask(task.id); }}
                title={`${task.title} · ${task.scheduledStart}–${task.scheduledMinutes ?? task.estimateMinutes} ${t(app.lang, 'min')} · ${t(app.lang, 'click to open')}`}
              >
                <Icon name="clock" size={12} />
                <span class="truncate">{task.scheduledStart} {task.title}</span>
              </button>
            {/each}
          </div>
        {/each}

        {#if dragPreview}
          <div
            class="drag-preview"
            class:invalid={dragPreview.invalid}
            style={`grid-row: ${dragPreview.rowStart} / span ${dragPreview.rowSpan}; grid-column: ${dragPreview.col}; --sc: ${dragPreview.color};`}
          >
            <span class="truncate">{dragPreview.name}</span>
            <small>{dragPreview.invalid ? t(app.lang, 'Not free') : dragPreview.label}</small>
          </div>
        {/if}
      </div>
    </div>

    {#if app.paintMode}
      <div class="paint-banner">
        <Icon name="paintbrush" size={18} />
        <span>{t(app.lang, 'Paint mode: click or drag over empty cells to add')} <strong>{app.subject(app.paintSubjectId)?.name ?? t(app.lang, 'a subject')}</strong>.</span>
        <button class="btn xs" onclick={() => { app.paintMode = false; }}>{t(app.lang, 'Done')}</button>
      </div>
    {/if}
  {/if}
</div>

{#if quickAdd}
  <div class="menu quick-add" role="dialog" aria-label={t(app.lang, 'Add a class')} style={`left: ${quickPos.left}px; top: ${quickPos.top}px; width: ${quickPos.width}px;`} onpointerdown={(e) => e.stopPropagation()}>
    <div class="qa-head">
      <span class="qa-title">{t(app.lang, 'Add a class')}</span>
      <span class="qa-sub">{dayShort(weekdayOf(quickAdd.cell.date), app.lang)} {parseISO(quickAdd.cell.date).getDate()} · {t(app.lang, 'period')} {quickAdd.cell.periodIndex + 1}</span>
    </div>
    {#if app.data.subjects.length === 0}
      <div class="qa-empty">
        <p>{t(app.lang, 'Add a subject first, then you can place it on the timetable.')}</p>
        <button class="btn sm primary" onclick={() => { quickAdd = null; app.setSettingsTab('subjects'); app.go('settings'); }}>{t(app.lang, 'Add subjects')}</button>
      </div>
    {:else}
      <input
        bind:this={quickInput}
        class="input sm qa-input"
        placeholder={t(app.lang, 'Type a subject…')}
        aria-label={t(app.lang, 'Subject')}
        autocomplete="off"
        spellcheck="false"
        value={quickAdd.value}
        oninput={(e) => { if (quickAdd) { quickAdd.value = e.currentTarget.value; quickAdd.index = 0; } }}
        onkeydown={onQuickKeydown}
      />
      <div class="qa-list" role="listbox">
        {#each qaSuggestions as suggestion, i (suggestion.id)}
          <button
            class="qa-option"
            class:active={i === quickAdd.index}
            role="option"
            aria-selected={i === quickAdd.index}
            onmouseenter={() => { if (quickAdd) quickAdd.index = i; }}
            onmousedown={(e) => e.preventDefault()}
            onclick={() => chooseQuickSubject(suggestion.id)}
          >
            <span class="qa-swatch" style={`--sc: ${subjectColor(suggestion.color)};`}><Icon name={suggestion.icon} size={16} /></span>
            <span class="qa-name truncate">{suggestion.name}</span>
            <span class="qa-meta truncate">{suggestion.teacher || suggestion.room}</span>
          </button>
        {/each}
        {#if qaSuggestions.length === 0}
          <div class="qa-empty">
            <p>{t(app.lang, 'No subject matches “{q}”.', { q: quickAdd.value.trim() })}</p>
            <button class="btn sm" onclick={() => { quickAdd = null; app.setSettingsTab('subjects'); app.go('settings'); }}>{t(app.lang, 'Open subjects')}</button>
          </div>
        {/if}
      </div>
      <div class="qa-foot"><span><span class="kbd">↑</span> <span class="kbd">↓</span> {t(app.lang, 'choose')}</span><span><span class="kbd">Enter</span> {t(app.lang, 'add')}</span><span><span class="kbd">Esc</span> {t(app.lang, 'close')}</span></div>
    {/if}
  </div>
{/if}

<style>
  .week-board {
    position: relative;
    min-height: 0;
    height: 100%;
    width: 100%;
    display: flex;
    flex-direction: column;
  }
  .board-scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: 0 8px 10px 0;
    overscroll-behavior: contain;
  }
  .board-empty {
    margin: 18px;
    background: var(--surface);
  }
  .week-grid {
    display: grid;
    gap: 4px;
    min-width: 560px;
    width: 100%;
    padding: 0 0 8px;
    font-size: calc(13px * var(--zoom, 1));
    position: relative;
    align-content: start;
    isolation: isolate;
  }
  .corner {
    position: sticky;
    top: 0;
    left: 0;
    z-index: 14;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    justify-content: center;
    gap: 1px;
    height: 46px;
    padding: 0 8px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    color: var(--ink-2);
    text-align: left;
    box-shadow: 0 1px 0 var(--surface-2);
  }
  .corner:hover {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .corner-week {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .corner small {
    font-size: 9px;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .day-head {
    position: sticky;
    top: 0;
    z-index: 12;
    height: 46px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    padding: 3px 4px;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--line);
    box-shadow: 0 1px 0 var(--surface-2);
    color: var(--ink);
    overflow: hidden;
  }
  .day-head:hover {
    background: var(--surface-3);
  }
  .day-head.today {
    background: color-mix(in srgb, var(--accent-soft) 62%, var(--surface) 38%);
    border-color: var(--accent-line);
  }
  .dh-main {
    display: inline-flex;
    align-items: baseline;
    gap: 5px;
    line-height: 1.05;
    white-space: nowrap;
  }
  .dh-day {
    font-size: 0.78em;
    font-weight: 700;
    color: var(--ink-2);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .dh-date {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 1.16em;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .dh-tag {
    max-width: 100%;
    font-size: 9px;
    font-weight: 700;
    line-height: 1.3;
    padding: 0 5px;
    border-radius: 99px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dh-tag.off {
    background: var(--warn-soft);
    color: var(--warn);
  }
  .dh-tag.sched {
    background: var(--surface-3);
    color: var(--ink-3);
  }
  .dh-tag.today-tag {
    background: var(--accent);
    color: var(--accent-ink);
  }

  .section-row {
    z-index: 9;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: 100%;
    padding: 0 10px;
    border-radius: var(--radius-sm);
    background: var(--surface-3);
    color: var(--ink-2);
    text-align: left;
    border: 1px solid transparent;
  }
  .section-row:hover {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .section-row.is-collapsed {
    background: var(--surface-4);
    color: var(--ink-3);
  }
  .sec-name {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.07em;
  }
  .sec-meta {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 10px;
    color: var(--ink-3);
    white-space: nowrap;
  }

  .row-label {
    position: sticky;
    left: 0;
    z-index: 7;
    height: 100%;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    padding: 2px 3px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    text-align: center;
    overflow: hidden;
  }
  .rl-time {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 0.72em;
    font-weight: 700;
    color: var(--ink);
    white-space: nowrap;
    letter-spacing: -0.01em;
  }
  .rl-name {
    font-size: 0.68em;
    font-weight: 600;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .rl-multi {
    display: flex;
    align-items: baseline;
    gap: 3px;
    max-width: 100%;
    font-size: 0.62em;
    font-weight: 600;
    color: var(--ink-2);
    white-space: nowrap;
    line-height: 1.25;
  }
  .rl-multi small {
    font-size: 0.88em;
    font-weight: 700;
    color: var(--accent);
  }

  .cell {
    position: relative;
    z-index: 0;
    height: 100%;
    min-width: 0;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--line);
    overflow: hidden;
    touch-action: none;
  }
  .cell.today-col {
    background: color-mix(in srgb, var(--accent-softer) 55%, var(--surface) 45%);
  }
  .cell:hover:not(.disabled) {
    border-color: var(--line-strong);
    background: var(--surface-3);
  }
  .cell.selected {
    background: var(--selection);
    border-color: var(--selection-line);
  }
  .cell.cursor {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .cell.drop-target {
    background: var(--accent-soft);
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .cell.disabled {
    background: repeating-linear-gradient(135deg, transparent 0 6px, var(--line) 6px 7px);
    border-color: transparent;
    opacity: 0.5;
  }
  .cell-add {
    position: absolute;
    right: 5px;
    bottom: 4px;
    width: 20px;
    height: 20px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ink-3);
    opacity: 0;
    transform: scale(0.85);
    transition: opacity 150ms var(--ease), transform 150ms var(--ease);
    pointer-events: none;
  }
  .cell:hover .cell-add {
    opacity: 0.8;
    transform: none;
  }
  .painting .cell {
    cursor: crosshair;
  }
  .painting .cell:hover:not(.disabled) {
    background: var(--selection);
    border-color: var(--accent);
  }

  .block {
    position: relative;
    z-index: 3;
    min-width: 0;
    height: 100%;
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: calc(6px * var(--zoom, 1)) calc(8px * var(--zoom, 1)) 5px;
    border-radius: var(--radius);
    background: color-mix(in srgb, var(--sc) 78%, var(--surface) 22%);
    color: #15241e;
    border: 1px solid color-mix(in srgb, var(--sc) 50%, #1b2723 16%);
    border-left: 4px solid color-mix(in srgb, var(--sc) 52%, #1b2723 48%);
    box-shadow: 0 1px 2px rgba(18, 32, 26, 0.08);
    overflow: hidden;
    cursor: pointer;
    touch-action: none;
    transition: opacity 150ms var(--ease), transform 150ms var(--ease);
  }
  .block:hover {
    transform: translateY(-1px);
  }
  .block:active {
    cursor: grabbing;
  }
  .block.compact {
    gap: 0;
    padding-top: 4px;
    padding-bottom: 3px;
  }
  .block-top {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    line-height: 1.15;
  }
  .block-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    opacity: 0.78;
  }
  .block-name {
    flex: 1 1 auto;
    min-width: 0;
    font-size: 0.9em;
    font-weight: 700;
    letter-spacing: -0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .block-meta {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    font-size: 0.72em;
    font-weight: 600;
    opacity: 0.82;
    line-height: 1.25;
    white-space: nowrap;
  }
  .block-meta .sep {
    opacity: 0.6;
    flex: 0 0 auto;
  }
  .block-foot {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: auto;
    padding-top: 1px;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 0.68em;
    font-weight: 600;
    opacity: 0.7;
    white-space: nowrap;
  }
  .note-flag {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    color: #2b4a3e;
    opacity: 1;
  }
  .flag {
    display: inline-flex;
    align-items: center;
    height: 16px;
    padding: 0 5px;
    border-radius: 99px;
    font-size: 9px;
    font-weight: 800;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    flex: 0 0 auto;
    line-height: 1;
  }
  .flag.now {
    background: #1f5c47;
    color: #f7fbf8;
  }
  .flag.next {
    background: rgba(255, 255, 255, 0.55);
    color: #1c3a2f;
    border: 1px solid rgba(27, 39, 35, 0.2);
  }
  .flag.extra {
    background: #3e4e68;
    color: #f6f9fc;
  }
  .change-dot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 17px;
    height: 17px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.58);
    color: #1f3d32;
    flex: 0 0 17px;
  }
  .state-tag {
    display: inline-flex;
    align-items: center;
    height: 16px;
    padding: 0 5px;
    border-radius: 99px;
    background: var(--warn-soft);
    color: var(--warn);
    font-size: 9px;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    flex: 0 0 auto;
  }
  .block.current {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    box-shadow: 0 4px 12px rgba(18, 40, 30, 0.18);
  }
  .block.next {
    outline: 1.5px dashed var(--accent);
    outline-offset: -2px;
  }
  .block.canceled {
    background: var(--surface-3);
    color: var(--ink-3);
    border: 1px dashed var(--line-strong);
    border-left: 4px solid var(--line-strong);
    box-shadow: none;
    opacity: 0.86;
  }
  .block.canceled .block-name {
    text-decoration: line-through;
    text-decoration-thickness: 1.5px;
  }
  .block.paused {
    background: color-mix(in srgb, var(--sc) 34%, var(--surface-3) 66%);
    border-style: dashed;
    opacity: 0.72;
  }
  .block.override {
    border-top-style: dashed;
    border-right-style: dashed;
    border-bottom-style: dashed;
  }
  .current-bar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 4px;
    background: rgba(27, 39, 35, 0.14);
    overflow: hidden;
  }
  .current-bar > span {
    display: block;
    height: 100%;
    width: 100%;
    background: var(--accent);
    transform-origin: left center;
  }
  .resize-handle {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 8px;
    cursor: ns-resize;
    z-index: 2;
  }
  .resize-handle::after {
    content: '';
    position: absolute;
    left: 50%;
    bottom: 2px;
    width: 22px;
    height: 2px;
    margin-left: -11px;
    border-radius: 2px;
    background: rgba(27, 39, 35, 0.35);
    opacity: 0;
    transition: opacity 150ms var(--ease);
  }
  .block:hover .resize-handle::after {
    opacity: 1;
  }

  .task-stack {
    z-index: 4;
    align-self: end;
    justify-self: stretch;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--stack-gap, 3px);
    padding: 4px;
    pointer-events: none;
  }
  .task-chip {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    min-width: 0;
    height: 20px;
    padding: 0 6px;
    border-radius: 5px;
    background: var(--surface-3);
    border: 1px solid var(--line);
    border-left: 3px solid var(--accent);
    color: var(--ink-2);
    font-size: 0.7em;
    font-weight: 600;
    text-align: left;
    box-shadow: 0 1px 2px rgba(18, 32, 26, 0.08);
  }
  .task-chip:hover {
    background: var(--accent-soft);
    color: var(--accent);
  }

  .drag-preview {
    z-index: 6;
    pointer-events: none;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    min-width: 0;
    padding: 4px 7px;
    border-radius: var(--radius);
    border: 2px dashed var(--accent);
    background: color-mix(in srgb, var(--sc, var(--accent)) 34%, var(--surface) 66%);
    color: #14231d;
    font-weight: 700;
    font-size: 0.84em;
    text-align: center;
    opacity: 0.94;
    box-shadow: var(--shadow-md);
  }
  .drag-preview small {
    font-size: 0.72em;
    font-weight: 700;
    opacity: 0.8;
  }
  .drag-preview.invalid {
    border-color: var(--danger);
    background: var(--danger-soft);
    color: var(--danger);
  }

  .paint-banner {
    position: absolute;
    left: 50%;
    bottom: 12px;
    transform: translateX(-50%);
    z-index: 8;
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: calc(100% - 24px);
    padding: 7px 9px 7px 12px;
    border-radius: var(--radius);
    background: var(--ink);
    color: var(--surface);
    box-shadow: var(--shadow-md);
    font-size: 12px;
    white-space: nowrap;
  }
  .paint-banner span {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .paint-banner .btn {
    background: transparent;
    color: inherit;
    border-color: rgba(255, 255, 255, 0.3);
  }

  .quick-add {
    padding: 8px;
    min-width: 0;
    max-width: none;
    z-index: 96;
  }
  .qa-head {
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 2px 4px 7px;
  }
  .qa-title {
    font-size: 12px;
    font-weight: 700;
  }
  .qa-sub {
    font-size: 11px;
    color: var(--ink-3);
  }
  .qa-input {
    margin-bottom: 5px;
  }
  .qa-list {
    display: flex;
    flex-direction: column;
    gap: 1px;
    max-height: 190px;
    overflow: auto;
  }
  .qa-option {
    display: flex;
    align-items: center;
    gap: 7px;
    width: 100%;
    min-height: 31px;
    padding: 3px 6px;
    border-radius: var(--radius-sm);
    text-align: left;
  }
  .qa-option.active,
  .qa-option:hover {
    background: var(--accent-soft);
  }
  .qa-swatch {
    width: 24px;
    height: 24px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 24px;
    background: color-mix(in srgb, var(--sc) 72%, var(--surface) 28%);
    color: #17251f;
  }
  .qa-name {
    flex: 1 1 auto;
    font-size: 12.5px;
    font-weight: 600;
  }
  .qa-meta {
    flex: 0 1 42%;
    font-size: 10.5px;
    color: var(--ink-3);
    text-align: right;
  }
  .qa-empty {
    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: flex-start;
    padding: 8px 6px;
    font-size: 12px;
    color: var(--ink-3);
  }
  .qa-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    margin-top: 7px;
    padding: 7px 4px 1px;
    border-top: 1px solid var(--line);
    font-size: 10px;
    color: var(--ink-3);
    white-space: nowrap;
  }

  :global(:root[data-theme='dark']) .block {
    background: color-mix(in srgb, var(--sc) 20%, var(--surface) 80%);
    color: color-mix(in srgb, var(--sc) 16%, var(--ink) 84%);
    border-color: color-mix(in srgb, var(--sc) 24%, var(--surface-4) 76%);
    border-left-color: color-mix(in srgb, var(--sc) 58%, var(--surface) 42%);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.22);
  }
  :global(:root[data-theme='dark']) .block .flag.now {
    background: var(--accent);
    color: var(--accent-ink);
  }
  :global(:root[data-theme='dark']) .block .flag.next {
    background: color-mix(in srgb, var(--surface) 62%, transparent);
    color: var(--ink);
    border-color: var(--line-strong);
  }
  :global(:root[data-theme='dark']) .block .flag.extra {
    background: #d8e2f3;
    color: #1b2a3c;
  }
  :global(:root[data-theme='dark']) .block .change-dot {
    background: color-mix(in srgb, var(--surface) 50%, transparent);
    color: var(--ink);
  }
  :global(:root[data-theme='dark']) .note-flag {
    color: var(--accent);
  }
  :global(:root[data-theme='dark']) .block.canceled {
    background: var(--surface-3);
    color: var(--ink-3);
    border-color: var(--line-strong);
    border-left-color: var(--line-strong);
  }
  :global(:root[data-theme='dark']) .block.paused {
    background: color-mix(in srgb, var(--sc) 12%, var(--surface-3) 88%);
  }
  :global(:root[data-theme='dark']) .drag-preview {
    color: var(--ink);
  }
  :global(:root[data-theme='dark']) .drag-preview.invalid {
    color: var(--danger);
  }
  :global(:root[data-theme='dark']) .resize-handle::after {
    background: rgba(235, 245, 240, 0.45);
  }

  /* ---- Minimal redesign overrides ---- */
  :global(:root) .week-grid {
    font-size: 13px;
    gap: 4px;
  }
  :global(:root) .week-grid .corner,
  :global(:root) .week-grid .day-head,
  :global(:root) .week-grid .row-label {
    background: var(--card);
    border: 1px solid var(--line);
    box-shadow: none;
    color: var(--text);
    border-radius: 8px;
  }
  :global(:root) .week-grid .corner:hover,
  :global(:root) .week-grid .day-head:hover {
    background: var(--raised);
    color: var(--text);
  }
  :global(:root) .week-grid .day-head.today {
    background: var(--card);
    border-color: var(--line-strong);
    border-bottom: 2px solid var(--text);
    color: var(--text);
  }
  :global(:root) .week-grid .corner-week {
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.02em;
    text-transform: none;
    color: var(--sub);
  }
  :global(:root) .week-grid .corner small {
    font-size: 12px;
    color: var(--muted);
  }
  :global(:root) .week-grid .dh-day {
    font-size: 12px;
    font-weight: 500;
    color: var(--muted);
    letter-spacing: 0.02em;
  }
  :global(:root) .week-grid .dh-date {
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--text);
  }
  :global(:root) .week-grid .dh-tag {
    font-size: 12px;
    font-weight: 400;
    padding: 0;
    border-radius: 0;
    background: transparent !important;
    color: var(--muted) !important;
    line-height: 1.2;
  }
  :global(:root) .week-grid .dh-tag.today-tag {
    color: var(--text) !important;
    font-weight: 500;
  }
  :global(:root) .week-grid .section-row {
    background: var(--raised);
    color: var(--sub);
    border: 1px solid transparent;
    border-radius: 8px;
    padding: 0 10px;
  }
  :global(:root) .week-grid .section-row:hover {
    background: var(--raised-2);
    color: var(--text);
  }
  :global(:root) .week-grid .section-row.is-collapsed {
    background: var(--raised);
    color: var(--muted);
  }
  :global(:root) .week-grid .sec-name {
    font-size: 12px;
    font-weight: 500;
    text-transform: none;
    letter-spacing: 0.01em;
  }
  :global(:root) .week-grid .sec-meta {
    font-size: 12px;
    font-weight: 400;
    color: var(--muted);
  }
  :global(:root) .week-grid .rl-time {
    font-size: 12px;
    font-weight: 400;
    color: var(--muted);
    letter-spacing: 0;
    font-variant-numeric: tabular-nums;
  }
  :global(:root) .week-grid .rl-name {
    font-size: 12px;
    font-weight: 500;
    color: var(--text);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  :global(:root) .week-grid .rl-multi {
    font-size: 12px;
    font-weight: 400;
    color: var(--sub);
  }
  :global(:root) .week-grid .rl-multi small {
    font-size: 12px;
    font-weight: 500;
    color: var(--muted);
  }
  :global(:root) .week-grid .cell {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 8px;
  }
  :global(:root) .week-grid .cell.today-col {
    background: var(--card);
    border-color: var(--line-strong);
  }
  :global(:root) .week-grid .cell:hover:not(.disabled) {
    background: var(--raised);
    border-color: var(--line-strong);
  }
  :global(:root) .week-grid .cell.selected {
    background: var(--selection-bg);
    border-color: var(--selection-line);
  }
  :global(:root) .week-grid .cell.cursor {
    outline: 2px solid var(--text);
    outline-offset: -2px;
  }
  :global(:root) .week-grid .cell.drop-target {
    background: var(--raised);
    border-color: var(--text);
    box-shadow: none;
  }
  :global(:root) .week-grid .cell.disabled {
    background: transparent;
    border: 1px dashed var(--line);
    opacity: 0.5;
  }
  :global(:root) .week-grid .cell-add {
    color: var(--muted);
  }
  :global(:root) .week-grid   .cell-time {
    position: absolute;
    left: 7px;
    top: 5px;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 12px;
    line-height: 1.2;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
  :global(:root) .week-grid .block {
    background: color-mix(in srgb, var(--sc) 15%, var(--card) 85%);
    color: var(--text);
    border: 1px solid var(--line);
    border-left: 3px solid var(--sc, var(--line-strong));
    border-radius: 8px;
    box-shadow: none;
    padding: 6px 8px 5px;
    gap: 1px;
    transition: background-color 120ms var(--ease), border-color 120ms var(--ease);
  }
  :global(:root) .week-grid .block:hover {
    background: color-mix(in srgb, var(--sc) 24%, var(--card) 76%);
    border-color: var(--line-strong);
    transform: none;
  }
  :global(:root) .week-grid .block.compact {
    padding-top: 4px;
    padding-bottom: 3px;
  }
  :global(:root) .week-grid .block-icon {
    color: var(--muted);
    opacity: 1;
  }
  :global(:root) .week-grid .block-name {
    font-size: 13px;
    font-weight: 600;
    letter-spacing: -0.005em;
    line-height: 1.25;
    color: var(--text);
    white-space: normal;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  :global(:root) .week-grid .block.compact .block-name {
    white-space: nowrap;
    display: block;
    text-overflow: ellipsis;
  }
  :global(:root) .week-grid .block.compact .block-name {
    font-size: 12px;
  }
  :global(:root) .week-grid .block-meta {
    font-size: 12px;
    font-weight: 400;
    opacity: 1;
    color: var(--sub);
    gap: 4px;
  }
  :global(:root) .week-grid .block-foot {
    font-size: 12px;
    font-weight: 400;
    opacity: 1;
    color: var(--muted);
  }
  :global(:root) .week-grid .block-meta .sep {
    opacity: 0.7;
  }
  :global(:root) .week-grid .note-flag {
    color: var(--sub);
  }
  :global(:root) .week-grid .flag {
    height: 18px;
    padding: 0 6px;
    border-radius: 8px;
    font-size: 12px;
    font-weight: 500;
    text-transform: none;
    letter-spacing: 0;
    background: var(--bg) !important;
    color: var(--text) !important;
    border: 1px solid var(--line-strong) !important;
  }
  :global(:root) .week-grid .flag.now {
    background: var(--text) !important;
    color: var(--bg) !important;
    border-color: var(--text) !important;
  }
  :global(:root) .week-grid .flag.extra {
    background: var(--raised) !important;
    color: var(--text) !important;
    border-color: transparent !important;
  }
  :global(:root) .week-grid .change-dot {
    width: 18px;
    height: 18px;
    flex-basis: 18px;
    background: var(--raised);
    color: var(--text);
  }
  :global(:root) .week-grid .state-tag {
    height: 18px;
    padding: 0 6px;
    border-radius: 8px;
    background: var(--raised);
    color: var(--sub);
    font-size: 12px;
    font-weight: 500;
    text-transform: none;
    letter-spacing: 0;
  }
  :global(:root) .week-grid .block.current {
    outline: 2px solid var(--text);
    outline-offset: -2px;
    box-shadow: none;
  }
  :global(:root) .week-grid .block.next {
    outline: 1.5px dashed var(--text);
    outline-offset: -2px;
  }
  :global(:root) .week-grid .block.canceled {
    background: transparent;
    color: var(--muted);
    border: 1px dashed var(--line-strong);
    border-left: 3px dashed var(--line-strong);
    box-shadow: none;
    opacity: 0.86;
  }
  :global(:root) .week-grid .block.paused {
    background: var(--raised);
    border-style: dashed;
    border-left-style: solid;
    opacity: 0.8;
  }
  :global(:root) .week-grid .block.override {
    border-top-style: dashed;
    border-right-style: dashed;
    border-bottom-style: dashed;
  }
  :global(:root) .week-grid .current-bar {
    background: var(--line-strong);
    height: 3px;
  }
  :global(:root) .week-grid .current-bar > span {
    background: var(--text);
  }
  :global(:root) .week-grid .resize-handle::after {
    background: var(--text);
  }
  :global(:root) .week-grid .task-chip {
    height: 22px;
    border-radius: 6px;
    background: var(--card);
    border: 1px solid var(--line);
    border-left: 3px solid var(--sc, var(--line-strong));
    color: var(--text);
    font-size: 12px;
    font-weight: 500;
    box-shadow: none;
  }
  :global(:root) .week-grid .task-chip:hover {
    background: var(--raised);
    color: var(--text);
  }
  :global(:root) .week-grid .drag-preview {
    background: var(--card);
    color: var(--text);
    border: 2px dashed var(--text);
    box-shadow: none;
    font-size: 12px;
    font-weight: 500;
  }
  :global(:root) .week-grid .drag-preview small {
    font-size: 12px;
    font-weight: 400;
    opacity: 0.85;
  }
  :global(:root) .week-grid .drag-preview.invalid {
    background: transparent;
    border-color: var(--muted);
    color: var(--muted);
  }
  :global(:root) .week-board .paint-banner {
    background: var(--card);
    color: var(--text);
    border: 1px solid var(--line-strong);
    box-shadow: none;
    font-size: 13px;
    min-height: 44px;
    padding: 4px 6px 4px 12px;
  }
  :global(:root) .week-board .paint-banner .btn {
    color: var(--text);
    border-color: var(--line-strong);
    background: transparent;
  }
  :global(:root) .week-board .quick-add {
    padding: 8px;
  }
  :global(:root) .week-board .qa-title {
    font-size: 14px;
    font-weight: 600;
  }
  :global(:root) .week-board .qa-sub {
    font-size: 12px;
    color: var(--muted);
  }
  :global(:root) .week-board .qa-option {
    min-height: 44px;
    padding: 4px 8px;
    border-radius: 8px;
  }
  :global(:root) .week-board .qa-option.active,
  :global(:root) .week-board .qa-option:hover {
    background: var(--raised);
  }
  :global(:root) .week-board .qa-swatch {
    width: 10px;
    height: 10px;
    flex: 0 0 10px;
    border-radius: 50%;
    background: var(--sc, var(--muted));
    color: transparent;
  }
  :global(:root) .week-board .qa-swatch svg {
    display: none;
  }
  :global(:root) .week-board .qa-name {
    font-size: 14px;
    font-weight: 500;
  }
  :global(:root) .week-board .qa-meta {
    font-size: 12px;
    color: var(--muted);
  }
  :global(:root) .week-board .qa-empty {
    font-size: 13px;
    color: var(--muted);
  }
  :global(:root) .week-board .qa-foot {
    font-size: 12px;
    color: var(--muted);
    gap: 8px;
  }
</style>
