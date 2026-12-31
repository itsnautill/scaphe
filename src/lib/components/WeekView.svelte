<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';
  import { app } from '$lib/state.svelte';
  import { addDays, clamp, fmtDayMonth, fmtDuration, MONTH_NAMES, parseISO, relativeDay, todayISO } from '$lib/date';
  import { dayFreeMinutes, weekLabel, weekStats } from '$lib/timetable';
  import { subjectColor } from '$lib/colors';
  import { t } from '$lib/i18n';
  import type { TimetableView } from '$lib/types';
  import Icon from './Icon.svelte';
  import WeekBoard from './WeekBoard.svelte';
  import DayTimeline from './DayTimeline.svelte';
  import MonthView from './MonthView.svelte';
  import { exportWeekAsPdf, exportWeekAsPng, exportStateJSON, exportClassesCSV, exportTimetableICS, openTextFile, printWeek } from '$lib/io';
  import { isTauri } from '$lib/platform';
  import { parseFlipBoard, validateTimetableImportDraft, type TimetableImportDraft } from '$lib/timetable-import';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);
  const viewOptions: { id: TimetableView; label: string }[] = [
    { id: 'week', label: 'Week' },
    { id: 'day', label: 'Day' },
    { id: 'twoweek', label: '2 weeks' },
    { id: 'month', label: 'Month' }
  ];

  let moreOpen = $state(false);
  let exportSubOpen = $state(false);
  let moreWrap: HTMLDivElement | undefined = $state();
  let busyExport = $state(false);
  let busyFlipImport = $state(false);
  let flipImportError = $state('');
  let flipDraft = $state<TimetableImportDraft | null>(null);
  let subjectChange = $state('');

  let paintModeActive = $derived(app.paintMode && (app.timetableView === 'week' || app.timetableView === 'twoweek') && !isMonthForPaint());
  function isMonthForPaint() { return app.timetableView === 'month' || app.timetableView === 'day'; }

  let selectionCount = $derived(app.selectionOccurrences().length);
  let unscheduled = $derived(app.data.tasks.filter((t) => !t.done && !t.scheduledDate).slice().sort((a, b) => (a.dueDate + a.dueTime).localeCompare(b.dueDate + b.dueTime)));
  let isWeekLike = $derived(app.timetableView === 'week' || app.timetableView === 'twoweek');
  let isMonth = $derived(app.timetableView === 'month');
  let isDay = $derived(app.timetableView === 'day');

  let tasksOpen = $state(false);
  let planOpenTaskId = $state<string | null>(null);
  let planSlots = $derived(planOpenTaskId ? app.suggestionsForTask(planOpenTaskId) : []);
  let hoursOpen = $state(false);

  let monday = $derived(app.weekCursor);
  let nextMonday = $derived(addDays(monday, 7));

  let combined = $derived.by(() => {
    if (app.timetableView === 'day') {
      return { singleDay: true, freeMinutes: dayFreeMinutes(app.data, app.selectedDate), freePeriods: 0, classMinutes: 0, bySubject: [] as { subjectId: string; minutes: number }[] };
    }
    const a = weekStats(app.data, monday);
    const b = app.timetableView === 'twoweek' ? weekStats(app.data, nextMonday) : null;
    if (!b) return { singleDay: false, freeMinutes: a.freeMinutes, freePeriods: a.freePeriods, classMinutes: a.classMinutes, bySubject: a.bySubject };
    const map = new Map<string, number>();
    for (const s of [...a.bySubject, ...b.bySubject]) map.set(s.subjectId, (map.get(s.subjectId) ?? 0) + s.minutes);
    return {
      singleDay: false, freeMinutes: a.freeMinutes + b.freeMinutes, freePeriods: a.freePeriods + b.freePeriods,
      classMinutes: a.classMinutes + b.classMinutes,
      bySubject: [...map.entries()].map(([subjectId, minutes]) => ({ subjectId, minutes })).sort((x, y) => y.minutes - x.minutes)
    };
  });

  let rangeLabel = $derived.by(() => {
    if (isMonth) return new Intl.DateTimeFormat(app.lang === 'vi' ? 'vi-VN' : 'en-GB', { month: 'long', year: 'numeric' }).format(new Date(app.monthCursor.year, app.monthCursor.monthIndex, 1));
    if (isDay) {
      try {
        return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).format(parseISO(app.selectedDate));
      } catch {
        return fmtDayMonth(app.selectedDate, app.lang);
      }
    }
    const end = addDays(monday, app.timetableView === 'twoweek' ? 13 : 6);
    return `${fmtDayMonth(monday, app.lang)} – ${fmtDayMonth(end, app.lang)}`;
  });

  let weekLetter = $derived.by(() => {
    if (isMonth) return '';
    if (isDay) return weekLabel(app.data, app.weekCursor, undefined, app.lang);
    return weekLabel(app.data, monday, undefined, app.lang);
  });

  let savedTime = $derived(app.lastSavedAt ? new Date(app.lastSavedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');

  function adjustZoom(delta: number) {
    const next = clamp(Math.round((app.data.settings.zoom + delta) * 100) / 100, 0.75, 1.25);
    app.updateSettings({ zoom: next });
  }

  function onTaskDragStart(e: DragEvent, taskId: string) {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData('application/x-scaphe-task', taskId);
    e.dataTransfer.setData('text/plain', taskId);
    e.dataTransfer.effectAllowed = 'copy';
  }

  function togglePaint() {
    if (!app.data.subjects.length) { app.notify('Add a subject in Settings first.'); return; }
    if (!app.paintMode) {
      if (!app.paintSubjectId || !app.subject(app.paintSubjectId)) app.paintSubjectId = app.data.subjects[0].id;
      if (!isWeekLike || app.timetableView === 'twoweek') {
        app.setTimetableView('week');
      }
      app.panel = null;
      app.paintMode = true;
      app.closePanel();
    } else {
      app.paintMode = false;
    }
  }

  function choosePaintSubject(e: Event) {
    const id = (e.currentTarget as HTMLSelectElement).value;
    app.paintSubjectId = id || null;
    if (id && app.paintMode) app.paintMode = true;
  }

  function changeSelectionSubject(e: Event) {
    const el = e.currentTarget as HTMLSelectElement;
    const id = el.value;
    el.value = '';
    if (!id) return;
    const occs = app.selectionOccurrences();
    if (occs.length) app.changeSubjectForOccurrences(occs, id);
  }

  async function runExport(fn: () => Promise<void> | void) {
    if (busyExport) return;
    busyExport = true;
    moreOpen = false;
    exportSubOpen = false;
    try { await fn(); }
    catch (err) { app.notify('Export failed: ' + String(err)); }
    finally { busyExport = false; }
  }

  async function importFromFlip() {
    if (busyFlipImport) return;
    moreOpen = false;
    exportSubOpen = false;
    busyFlipImport = true;
    flipImportError = '';
    try {
      let file: { name: string; text: string } | null = null;
      if (isTauri()) {
        const text = await invoke<string | null>('read_flip_board');
        if (text !== null) file = { name: 'board.json', text };
      }
      if (!file) {
        file = await openTextFile({
          title: 'Choose Flip board.json',
          filters: [{ name: 'Flip timetable', extensions: ['json'] }, { name: 'All files', extensions: ['*'] }],
          accept: '.json,application/json'
        });
      }
      if (!file) {
        app.notify('Import cancelled. Your timetable is unchanged.');
        return;
      }
      flipDraft = parseFlipBoard(file.text, file.name);
      flipImportError = '';
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'The file could not be read.';
      app.notify(`Could not import this Flip timetable. Your timetable is unchanged. ${detail}`);
    } finally {
      busyFlipImport = false;
    }
  }

  async function applyFlipImport(draft: TimetableImportDraft) {
    const invalid = validateTimetableImportDraft(draft);
    if (invalid) {
      flipImportError = `${invalid} Your timetable is unchanged.`;
      return;
    }
    busyFlipImport = true;
    flipImportError = '';
    try {
      await app.createTimetableImportBackup();
      app.applyTimetableImport(draft);
      flipDraft = null;
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Scaphe could not create a safety backup.';
      flipImportError = `Import was not applied. Your timetable is unchanged. ${detail}`;
    } finally {
      busyFlipImport = false;
    }
  }

  function cancelFlipImport() {
    if (busyFlipImport) return;
    flipDraft = null;
    flipImportError = '';
    app.notify('Import cancelled. Your timetable is unchanged.');
  }

  function toggleMore() {
    moreOpen = !moreOpen;
    if (moreOpen) { app.panel = null; app.contextMenu = null; }
    else exportSubOpen = false;
  }

  function togglePlan(taskId: string) {
    planOpenTaskId = planOpenTaskId === taskId ? null : taskId;
  }

  function planHere(taskId: string, slot: { date: string; start: string; minutes: number }) {
    app.scheduleTaskFromSuggestion(taskId, slot);
    planOpenTaskId = null;
  }

  function onWindowPointerDown(e: PointerEvent) {
    if (!moreOpen) return;
    const target = e.target as Node | null;
    if (moreWrap && target && moreWrap.contains(target)) return;
    moreOpen = false;
    exportSubOpen = false;
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    if (moreOpen) {
      e.preventDefault();
      e.stopPropagation();
      moreOpen = false;
      exportSubOpen = false;
      return;
    }
    if (hoursOpen) {
      hoursOpen = false;
      return;
    }
    if (planOpenTaskId) planOpenTaskId = null;
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeydown} />

<div class="week-view" class:narrow={app.data.settings.zoom < 0.9}>
  <div class="week-toolbar">
    <div class="range-group">
      <span class="range-label">{rangeLabel}</span>
      {#if weekLetter}<span class="week-letter">{weekLetter}</span>{/if}
    </div>

    <div class="nav-group" role="group" aria-label={tr('Navigate dates')}>
      <button class="btn icon sm ghost nav-btn" onclick={() => app.shiftRange(-1)} title={isMonth ? tr('Previous month') : isDay ? tr('Previous day') : tr('Previous week')} aria-label={tr('Previous')}><Icon name="chevron-left" size={18} /></button>
      <button class="btn sm nav-today" onclick={() => app.goToday()} title={tr('Jump to today')}>{tr('Today')}</button>
      <button class="btn icon sm ghost nav-btn" onclick={() => app.shiftRange(1)} title={isMonth ? tr('Next month') : isDay ? tr('Next day') : tr('Next week')} aria-label={tr('Next')}><Icon name="chevron-right" size={18} /></button>
    </div>

    <label class="date-pick" title={tr('Jump to any date')}>
      <Icon name="calendar" size={18} />
      <input type="date" aria-label={tr('Jump to date')} value={app.selectedDate} onchange={(e) => { if (e.currentTarget.value) app.jumpToDate(e.currentTarget.value); }} />
    </label>

    <div class="seg view-seg" role="tablist" aria-label={tr('Timetable view')}>
      {#each viewOptions as opt (opt.id)}
        <button class:active={app.timetableView === opt.id} role="tab" aria-selected={app.timetableView === opt.id} onclick={() => app.setTimetableView(opt.id)} title={`${tr(opt.label)} ${tr('view')}`}>
          {tr(opt.label)}
        </button>
      {/each}
    </div>

    <span class="tool-spacer"></span>

    {#if isWeekLike}
      <button class="btn sm toolbar-btn" class:active={app.paintMode} onclick={togglePaint} aria-pressed={app.paintMode} title={app.paintMode ? tr('Turn off paint mode') : tr('Paint mode: pick a subject, then click or drag over empty cells')}>
        <Icon name="paintbrush" size={18} /> {tr('Paint')}
      </button>
      <button class="btn sm toolbar-btn" class:active={tasksOpen} onclick={() => { tasksOpen = !tasksOpen; planOpenTaskId = null; }} aria-expanded={tasksOpen} title={tr('Tasks to plan onto the timetable')}>
        <Icon name="tasks" size={18} /> {tr('Tasks')}
      </button>
    {/if}

    <div class="more-wrap" bind:this={moreWrap}>
      <button class="btn icon sm ghost more-btn" class:active={moreOpen} onclick={toggleMore} aria-haspopup="menu" aria-expanded={moreOpen} title={tr('More options')} aria-label={tr('More options')}>
        <Icon name="more" size={18} />
      </button>
      {#if moreOpen}
        <div class="menu more-menu" role="menu">
          <div class="menu-label">{tr('View')}</div>
          {#if isWeekLike}
            <button class="menu-item check-item" role="menuitemcheckbox" aria-checked={app.data.settings.showWeekends} onclick={() => { app.updateSettings({ showWeekends: !app.data.settings.showWeekends }); app.selection = null; app.activeCell = null; }}>
              <span class="mi-check">{#if app.data.settings.showWeekends}<Icon name="check" size={18} />{/if}</span>
              <span>{tr('Show weekends')}</span>
            </button>
            <button class="menu-item check-item" role="menuitemcheckbox" aria-checked={app.data.settings.hideEmptyPeriods} onclick={() => { app.updateSettings({ hideEmptyPeriods: !app.data.settings.hideEmptyPeriods }); app.selection = null; app.activeCell = null; }}>
              <span class="mi-check">{#if app.data.settings.hideEmptyPeriods}<Icon name="check" size={18} />{/if}</span>
              <span>{tr('Hide empty periods')}</span>
            </button>
          {/if}
          {#if !isMonth}
            <button class="menu-item check-item" role="menuitemcheckbox" aria-checked={app.data.settings.density === 'compact'} onclick={() => app.updateSettings({ density: app.data.settings.density === 'compact' ? 'comfortable' : 'compact' })}>
              <span class="mi-check">{#if app.data.settings.density === 'compact'}<Icon name="check" size={18} />{/if}</span>
              <span>{tr('Compact rows')}</span>
            </button>
            <div class="menu-zoom" role="group" aria-label={tr('Zoom')}>
              <span>{tr('Zoom')}</span>
              <div class="zoom-controls">
                <button class="btn icon xs ghost" onclick={() => adjustZoom(-0.05)} disabled={app.data.settings.zoom <= 0.75} title={tr('Zoom out')} aria-label={tr('Zoom out')}><Icon name="minus" size={18} /></button>
                <button class="zoom-value" onclick={() => app.updateSettings({ zoom: 1 })} title={tr('Reset zoom to 100%')}>{Math.round(app.data.settings.zoom * 100)}%</button>
                <button class="btn icon xs ghost" onclick={() => adjustZoom(0.05)} disabled={app.data.settings.zoom >= 1.25} title={tr('Zoom in')} aria-label={tr('Zoom in')}><Icon name="plus" size={18} /></button>
              </div>
            </div>
          {/if}

          <div class="menu-sep"></div>
          <div class="menu-label">{tr('History')}</div>
          <button class="menu-item" role="menuitem" onclick={() => { moreOpen = false; app.undo(); }} disabled={app.undoCount === 0}>
            <Icon name="undo" size={18} /> {tr('Undo')} <span class="shortcut">Ctrl Z</span>
          </button>
          <button class="menu-item" role="menuitem" onclick={() => { moreOpen = false; app.redo(); }} disabled={app.redoCount === 0}>
            <Icon name="redo" size={18} /> {tr('Redo')} <span class="shortcut">Ctrl Y</span>
          </button>

          <div class="menu-sep"></div>
          <div class="menu-label">{tr('Find and data')}</div>
          <button class="menu-item" role="menuitem" onclick={() => { moreOpen = false; app.openSearch(); }}>
            <Icon name="search" size={18} /> {tr('Search')} <span class="shortcut">Ctrl K</span>
          </button>
          <button class="menu-item" role="menuitem" onclick={() => { moreOpen = false; app.openModal('import'); }}>
            <Icon name="upload" size={18} /> {tr('Import or paste table…')}
          </button>
          <button class="menu-item" role="menuitem" onclick={importFromFlip} disabled={busyFlipImport}>
            <Icon name="upload" size={18} /> {tr('Import from Flip')}
          </button>
          <button class="menu-item" role="menuitem" onclick={() => { moreOpen = false; app.openModal('aiImport'); }}>
            <Icon name="sparkles" size={18} /> {tr('Import with AI')}
          </button>
          <button class="menu-item" role="menuitem" aria-expanded={exportSubOpen} onclick={() => (exportSubOpen = !exportSubOpen)} disabled={busyExport}>
            <Icon name="download" size={18} /> {busyExport ? tr('Exporting…') : tr('Export')}
            <span class="mi-chevron"><Icon name={exportSubOpen ? 'chevron-down' : 'chevron-right'} size={18} /></span>
          </button>
          {#if exportSubOpen}
            <div class="export-sub">
              <button class="menu-item sub-item" role="menuitem" onclick={() => runExport(exportWeekAsPng)}><Icon name="image" size={18} /> {tr('PNG image')}</button>
              <button class="menu-item sub-item" role="menuitem" onclick={() => runExport(exportWeekAsPdf)}><Icon name="file" size={18} /> {tr('PDF file')}</button>
              <button class="menu-item sub-item" role="menuitem" onclick={() => runExport(async () => { printWeek(); })}><Icon name="printer" size={18} /> {tr('Print…')}<span class="shortcut">Ctrl P</span></button>
              <div class="menu-sep"></div>
              <button class="menu-item sub-item" role="menuitem" onclick={() => runExport(exportStateJSON)}><Icon name="database" size={18} /> {tr('JSON backup')}</button>
              <button class="menu-item sub-item" role="menuitem" onclick={() => runExport(exportClassesCSV)}><Icon name="file" size={18} /> {tr('CSV class list')}</button>
              <button class="menu-item sub-item" role="menuitem" onclick={() => runExport(exportTimetableICS)}><Icon name="calendar" size={18} /> {tr('ICS calendar')}</button>
            </div>
          {/if}

          <div class="menu-sep"></div>
          <div class="menu-status" aria-live="polite">
            <span class="status-dot" class:saving={!app.saved}></span>
            <span>{app.saved ? tr('All changes saved') : tr('Saving…')}{#if savedTime}<span class="status-time"> · {savedTime}</span>{/if}</span>
          </div>
        </div>
      {/if}
    </div>
  </div>

  {#if isWeekLike && paintModeActive}
    <div class="paint-row" role="group" aria-label={tr('Paint subject')}>
      <span class="paint-label"><Icon name="paintbrush" size={18} /> {tr('Painting with')}</span>
      <select class="select sm paint-select" aria-label={tr('Subject to paint')} value={app.paintSubjectId ?? ''} onchange={choosePaintSubject} title={tr('Subject to paint')}>
        {#if !app.data.subjects.length}<option value="">{tr('No subjects')}</option>{/if}
        {#each app.data.subjects as subject (subject.id)}
          <option value={subject.id}>{subject.name}</option>
        {/each}
      </select>
      <span class="paint-hint">{tr('Click or drag over empty cells to add it.')}</span>
      <button class="btn sm" onclick={() => (app.paintMode = false)}>{tr('Done')}</button>
    </div>
  {/if}

  <div class="week-body">
    <div class="board-area" class:two={app.timetableView === 'twoweek'}>
      {#if app.timetableView === 'month'}
        <MonthView />
      {:else if app.timetableView === 'day'}
        <div class="day-pane"><DayTimeline date={app.selectedDate} /></div>
      {:else if app.timetableView === 'twoweek'}
        {#each [monday, nextMonday] as weekStart, wi (weekStart)}
          <section class="week-pane">
            <div class="pane-head">
              <span class="pane-title">{weekLabel(app.data, weekStart, undefined, app.lang)}</span>
              <span class="pane-sub">{fmtDayMonth(weekStart, app.lang)} – {fmtDayMonth(addDays(weekStart, 6), app.lang)}</span>
              {#if wi === 0}<span class="chip accent">{tr('This week')}</span>{/if}
            </div>
            <div class="pane-board"><WeekBoard monday={weekStart} primary={wi === 0} /></div>
          </section>
        {/each}
      {:else}
        <div class="pane-board single"><WeekBoard monday={monday} primary={true} /></div>
      {/if}
    </div>

    {#if isWeekLike && tasksOpen}
      <aside class="tasks-panel" aria-label={tr('Tasks to plan')}>
        <div class="tasks-panel-head">
          <div>
            <h2>{tr('Tasks')}</h2>
            <p class="hint">{tr('Drag onto a cell, or use a free slot.')}</p>
          </div>
          <button class="btn icon sm ghost" onclick={() => { tasksOpen = false; planOpenTaskId = null; }} title={tr('Close tasks panel')} aria-label={tr('Close tasks panel')}><Icon name="x" size={18} /></button>
        </div>
        <div class="tasks-panel-body">
          {#if unscheduled.length === 0}
            <div class="panel-empty">
              <p>{tr('No unscheduled tasks.')}</p>
              <button class="btn sm" onclick={() => app.go('tasks')}>{tr('Open Tasks')}</button>
            </div>
          {:else}
            {#each unscheduled as task (task.id)}
              {@const subject = app.subject(task.subjectId)}
              <article
                class="panel-task"
                class:dragging={false}
                draggable="true"
                ondragstart={(e) => onTaskDragStart(e, task.id)}
                onclick={() => app.openTask(task.id)}
                onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); app.openTask(task.id); } }}
                role="button"
                tabindex="0"
                title={`${task.title} · ${tr('{n} min. Drag onto a timetable cell to plan it.', { n: task.estimateMinutes })}`}
              >
                <div class="panel-task-top">
                  <span class="panel-dot" style={`--sc: ${subjectColor(subject?.color)};`}></span>
                  <span class="panel-title truncate">{task.title}</span>
                  <span class="panel-min">{task.estimateMinutes}m</span>
                </div>
                <div class="panel-task-meta">
                  {#if subject}<span class="truncate">{subject.shortName}</span>{/if}
                  <span class="truncate">{tr('Due')} {relativeDay(task.dueDate, todayISO(), app.lang)}{task.dueDate < todayISO() ? ` · ${tr('overdue')}` : ''}</span>
                </div>
                <button
                  class="btn xs soft plan-btn"
                  onclick={(e) => { e.stopPropagation(); togglePlan(task.id); }}
                  aria-expanded={planOpenTaskId === task.id}
                  title={tr('Show free slots before the due date')}
                >
                  <Icon name="calendar-clock" size={18} /> {planOpenTaskId === task.id ? tr('Hide free slots') : tr('Plan into free slot')}
                </button>
                {#if planOpenTaskId === task.id}
                  <div class="slot-list">
                    {#if planSlots.length === 0}
                      <p class="slot-empty">{tr('No free slot fits before the due date. Try a shorter estimate or a later due date.')}</p>
                    {:else}
                      {#each planSlots as slot (slot.date + slot.start)}
                        <div class="slot-row">
                          <div class="slot-when">
                            <strong>{relativeDay(slot.date, todayISO(), app.lang)}</strong>
                            <span>{slot.start}–{slot.end}</span>
                          </div>
                          <span class="slot-len">{slot.minutes}m</span>
                          <button class="btn xs primary" onclick={(e) => { e.stopPropagation(); planHere(task.id, slot); }} title={tr('Plan the task in this free slot')}>{tr('Plan here')}</button>
                        </div>
                      {/each}
                    {/if}
                  </div>
                {/if}
              </article>
            {/each}
          {/if}
          <div class="panel-foot-link">
            <button class="btn sm ghost" onclick={() => app.go('tasks')}>{tr('All tasks')} <Icon name="chevron-right" size={18} /></button>
          </div>
        </div>
      </aside>
    {/if}
  </div>

  {#if !isMonth}
    <div class="week-footer" aria-label={tr('Timetable summary')}>
      {#if combined.singleDay}
        <span class="foot-stat">{tr('Free time between classes')} <strong>{fmtDuration(combined.freeMinutes)}</strong></span>
        <span class="foot-stat muted-stat">{tr('Day view')}</span>
      {:else}
        <span class="foot-stat">{tr('Class time')} <strong>{fmtDuration(combined.classMinutes)}</strong></span>
        <span class="foot-sep">·</span>
        <span class="foot-stat">{tr('Free time')} <strong>{fmtDuration(combined.freeMinutes)}</strong></span>
        <span class="foot-sep">·</span>
        <span class="foot-stat">{tr('Free periods')} <strong>{combined.freePeriods}</strong></span>
      {/if}
      {#if isWeekLike}
        <span class="foot-tip">{tr('Tip: drag empty cells to select · Shift+click a day header selects the day · click the corner cell to select the week')}</span>
      {/if}
      {#if !combined.singleDay}
        <button class="foot-btn" class:active={hoursOpen} onclick={() => (hoursOpen = !hoursOpen)} aria-expanded={hoursOpen} title={tr('Show class time per subject')}>{tr('Hours per subject')}</button>
      {/if}
    </div>
    {#if hoursOpen && !combined.singleDay}
      <div class="hours-panel" role="region" aria-label={tr('Hours per subject')}>
        <div class="hours-head">
          <span>{tr('Hours per subject')}</span>
          <button class="btn icon xs ghost" onclick={() => (hoursOpen = false)} title={tr('Close hours per subject')} aria-label={tr('Close hours per subject')}><Icon name="x" size={18} /></button>
        </div>
        {#if combined.bySubject.length === 0}
          <p class="hint">{tr('No classes scheduled yet. Click an empty cell and type a subject.')}</p>
        {:else}
          <div class="hours-list">
            {#each combined.bySubject as row (row.subjectId)}
              {@const subject = app.subject(row.subjectId)}
              {#if subject}
                <div class="hours-row" title={`${subject.name}: ${fmtDuration(row.minutes)}`}>
                  <span class="hours-dot" style={`--sc: ${subjectColor(subject.color)};`}></span>
                  <span class="hours-name truncate">{subject.name}</span>
                  <span class="hours-val">{fmtDuration(row.minutes)}</span>
                </div>
              {/if}
            {/each}
          </div>
        {/if}
      </div>
    {/if}
  {/if}

  {#if app.selection && selectionCount > 0 && !app.paintMode && !['month'].includes(app.timetableView)}
    <div class="selection-bar" role="toolbar" aria-label="Selected classes">
      <span class="sel-count"><strong>{selectionCount}</strong> class{selectionCount === 1 ? '' : 'es'}</span>
      <button class="btn xs" onclick={() => app.copySelection()} title="Copy (Ctrl+C)"><Icon name="copy" size={18} /> Copy</button>
      <button class="btn xs" onclick={() => app.pasteClipboardAt()} title="Paste at the cursor cell (Ctrl+V)" disabled={!app.clipboard}><Icon name="paste" size={18} /> Paste</button>
      <button class="btn xs" onclick={() => app.duplicateSelection()} title="Duplicate to the same days next week (Ctrl+D)"><Icon name="plus" size={18} /> Duplicate +1 week</button>
      <label class="sel-subject">
        <span class="sr-only">Change subject</span>
        <select class="select sm" value={subjectChange} onchange={changeSelectionSubject} title="Change the subject of all selected classes" aria-label="Change subject of selected classes">
          <option value="">Change subject…</option>
          {#each app.data.subjects as subject (subject.id)}
            <option value={subject.id}>{subject.name}</option>
          {/each}
        </select>
      </label>
      <button class="btn xs danger" onclick={() => app.deleteSelection()} title="Delete selected classes (Delete)"><Icon name="trash" size={18} /> Delete</button>
      <button class="btn icon xs ghost" onclick={() => { app.selection = null; app.activeCell = null; }} title="Clear selection (Esc)" aria-label="Clear selection"><Icon name="x" size={18} /></button>
    </div>
  {/if}
</div>

{#if flipDraft}
  {#await import('./TimetableImportPreview.svelte') then { default: TimetableImportPreview }}
    <TimetableImportPreview
      draft={flipDraft}
      busy={busyFlipImport}
      error={flipImportError}
      oncancel={cancelFlipImport}
      onimport={applyFlipImport}
    />
  {/await}
{/if}

<style>
  .week-view {
    position: relative;
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 16px 10px;
  }
  .week-toolbar {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 8px;
    min-height: 44px;
  }
  .range-group {
    display: inline-flex;
    align-items: baseline;
    gap: 7px;
    min-width: 0;
    flex: 0 0 auto;
  }
  .range-label {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 14px;
    font-weight: 600;
    color: var(--text);
    white-space: nowrap;
  }
  .week-letter {
    font-size: 12px;
    font-weight: 400;
    color: var(--muted);
    white-space: nowrap;
  }
  .nav-group {
    display: inline-flex;
    align-items: center;
    gap: 0;
    flex: 0 0 auto;
  }
  .week-toolbar .btn.sm {
    min-height: 40px;
    padding: 0 9px;
    font-size: 13px;
  }
  .week-toolbar .btn.icon.sm {
    width: 36px;
    min-width: 36px;
    flex-basis: 36px;
    padding: 0;
  }
  .nav-today {
    padding: 0 8px !important;
  }
  .toolbar-btn.active {
    background: var(--raised);
    color: var(--text);
    border-color: var(--line-strong);
  }
  .date-pick {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    flex: 0 0 36px;
    border-radius: 8px;
    color: var(--sub);
    cursor: pointer;
  }
  .date-pick:hover {
    background: var(--raised);
    color: var(--text);
  }
  .date-pick:focus-within {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
  }
  .date-pick input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    cursor: pointer;
    border: 0;
    padding: 0;
  }
  .view-seg {
    flex: 0 0 auto;
  }
  .view-seg button {
    min-height: 36px;
    padding: 0 9px;
    font-size: 13px;
  }
  .tool-spacer {
    flex: 1 1 4px;
    min-width: 0;
  }
  .more-wrap {
    position: relative;
    flex: 0 0 auto;
  }
  .more-menu.menu {
    position: absolute;
    right: 0;
    left: auto;
    top: calc(100% + 6px);
    width: 264px;
    max-width: calc(100vw - 32px);
    max-height: calc(100vh - 90px);
    overflow-y: auto;
    z-index: 70;
  }
  .check-item .mi-check {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    flex: 0 0 16px;
    color: var(--text);
  }
  .menu-item[aria-checked="false"] .mi-check::before {
    content: '';
    width: 14px;
    height: 14px;
    border-radius: 4px;
    border: 1px solid var(--line-strong);
  }
  .menu-item[aria-checked="true"] .mi-check {
    border-radius: 4px;
    background: var(--raised);
  }
  .menu-zoom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 44px;
    padding: 4px 10px;
    font-size: 14px;
    color: var(--text);
  }
  .zoom-controls {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .zoom-controls .btn.icon.xs {
    width: 32px;
    min-width: 32px;
    flex-basis: 32px;
    min-height: 32px;
  }
  .zoom-value {
    min-width: 44px;
    height: 32px;
    padding: 0 4px;
    border-radius: 8px;
    font-size: 12px;
    font-weight: 500;
    color: var(--sub);
    font-variant-numeric: tabular-nums;
  }
  .zoom-value:hover {
    background: var(--raised);
    color: var(--text);
  }
  .mi-chevron {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    color: var(--muted);
  }
  .export-sub {
    display: flex;
    flex-direction: column;
    padding-left: 10px;
  }
  .export-sub .sub-item {
    min-height: 40px;
    font-size: 13px;
  }
  .menu-status {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 8px 10px 6px;
    font-size: 12px;
    color: var(--muted);
  }
  .status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--sub);
    flex: 0 0 7px;
  }
  .status-dot.saving {
    background: transparent;
    border: 1px solid var(--muted);
  }
  .status-time {
    color: var(--muted);
  }
  .paint-row {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    min-height: 44px;
    padding: 4px 8px;
    border-radius: 8px;
    background: var(--card);
    border: 1px solid var(--line);
    font-size: 13px;
  }
  .paint-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-weight: 500;
    color: var(--text);
    white-space: nowrap;
  }
  .paint-select {
    width: 190px;
    min-height: 36px;
  }
  .paint-hint {
    font-size: 12px;
    color: var(--muted);
  }
  .week-body {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    gap: 10px;
  }
  .board-area {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .pane-board {
    flex: 1 1 auto;
    min-height: 0;
    background: transparent;
    border-radius: 8px;
    overflow: hidden;
  }
  .week-pane {
    flex: 1 1 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .pane-head {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 2px;
    min-height: 24px;
  }
  .pane-title {
    font-family: var(--font-display);
    font-size: 13px;
    font-weight: 600;
    color: var(--text);
  }
  .pane-sub {
    font-size: 12px;
    color: var(--muted);
  }
  .pane-head .chip {
    min-height: 22px;
    font-size: 12px;
    padding: 0 8px;
  }
  .day-pane {
    flex: 1 1 auto;
    min-height: 0;
    background: transparent;
    border-radius: 8px;
    overflow: hidden;
  }
  .tasks-panel {
    flex: 0 0 280px;
    width: 280px;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--line-strong);
    border-radius: 8px;
    padding: 10px;
    background: var(--card);
  }
  .tasks-panel-head {
    flex: 0 0 auto;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    padding: 2px 0 8px;
  }
  .tasks-panel-head h2 {
    font-size: 16px;
    font-weight: 600;
    line-height: 1.3;
  }
  .tasks-panel-head .btn.icon.sm {
    width: 36px;
    min-width: 36px;
    flex-basis: 36px;
    min-height: 36px;
  }
  .tasks-panel-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-right: 2px;
    padding-bottom: 6px;
  }
  .panel-empty {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    padding: 10px 0;
    color: var(--muted);
    font-size: 13px;
  }
  .panel-task {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 10px;
    border-radius: 8px;
    background: var(--card);
    border: 1px solid transparent;
    cursor: grab;
  }
  .panel-task:hover {
    border-color: var(--line-strong);
  }
  .panel-task:active {
    cursor: grabbing;
  }
  .panel-task-top {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }
  .panel-dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    flex: 0 0 9px;
    background: var(--sc, var(--muted));
  }
  .panel-title {
    flex: 1 1 auto;
    font-size: 14px;
    font-weight: 500;
    color: var(--text);
  }
  .panel-min {
    font-size: 12px;
    color: var(--muted);
    flex: 0 0 auto;
  }
  .panel-task-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px 8px;
    font-size: 12px;
    color: var(--sub);
    min-width: 0;
  }
  .plan-btn {
    align-self: flex-start;
    min-height: 36px;
    margin-top: 2px;
  }
  .slot-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-top: 2px;
    padding-top: 6px;
    border-top: 1px solid var(--line);
    cursor: default;
  }
  .slot-empty {
    font-size: 12px;
    color: var(--muted);
    line-height: 1.45;
  }
  .slot-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 40px;
  }
  .slot-when {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    font-size: 12px;
    color: var(--sub);
    line-height: 1.35;
  }
  .slot-when strong {
    font-weight: 500;
    color: var(--text);
  }
  .slot-len {
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
  }
  .slot-row .btn.xs {
    min-height: 36px;
    flex: 0 0 auto;
  }
  .panel-foot-link {
    padding-top: 4px;
  }
  .panel-foot-link .btn {
    min-height: 36px;
    padding: 0 4px;
    gap: 2px;
    font-size: 13px;
  }
  .week-footer {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 8px;
    min-height: 40px;
    padding: 2px 2px 0;
    font-size: 13px;
    color: var(--sub);
  }
  .foot-stat {
    display: inline-flex;
    align-items: baseline;
    gap: 4px;
    white-space: nowrap;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
  }
  .foot-stat strong {
    color: var(--text);
    font-weight: 600;
  }
  .muted-stat {
    color: var(--muted);
  }
  .foot-sep {
    color: var(--muted);
  }
  .foot-tip {
    flex: 1 1 auto;
    min-width: 0;
    color: var(--muted);
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    padding-left: 8px;
  }
  .foot-btn {
    flex: 0 0 auto;
    min-height: 36px;
    padding: 0 10px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 500;
    color: var(--text);
    border: 1px solid transparent;
  }
  .foot-btn:hover,
  .foot-btn.active {
    background: var(--card);
    border-color: var(--line-strong);
  }
  .hours-panel {
    position: absolute;
    right: 16px;
    bottom: 50px;
    z-index: 45;
    width: 300px;
    max-width: calc(100% - 32px);
    max-height: 320px;
    overflow-y: auto;
    padding: 10px 12px 12px;
    border-radius: 8px;
    background: var(--card);
    border: 1px solid var(--line-strong);
  }
  .hours-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 14px;
    font-weight: 600;
    color: var(--text);
    margin-bottom: 6px;
  }
  .hours-head .btn.icon.xs {
    width: 32px;
    min-width: 32px;
    flex-basis: 32px;
    min-height: 32px;
  }
  .hours-list {
    display: flex;
    flex-direction: column;
  }
  .hours-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 34px;
    border-bottom: 1px solid var(--line);
    font-size: 13px;
  }
  .hours-row:last-child {
    border-bottom: 0;
  }
  .hours-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex: 0 0 8px;
    background: var(--sc, var(--muted));
  }
  .hours-name {
    flex: 1 1 auto;
    color: var(--text);
  }
  .hours-val {
    flex: 0 0 auto;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .selection-bar {
    position: absolute;
    left: 50%;
    bottom: 50px;
    transform: translateX(-50%);
    z-index: 50;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    justify-content: center;
    gap: 4px;
    max-width: calc(100% - 32px);
    padding: 6px 8px;
    border-radius: 8px;
    background: var(--card);
    border: 1px solid var(--line-strong);
    animation: pop-in 150ms var(--ease) both;
  }
  .selection-bar .btn.xs {
    min-height: 36px;
  }
  .selection-bar .btn.icon.xs {
    width: 36px;
    min-width: 36px;
    flex-basis: 36px;
  }
  .sel-count {
    font-size: 12px;
    color: var(--muted);
    padding: 0 4px;
    white-space: nowrap;
  }
  .sel-count strong {
    color: var(--text);
  }
  .sel-subject .select {
    width: 140px;
    min-height: 36px;
    font-size: 13px;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
  @media (max-width: 1180px) {
    .foot-tip {
      display: none;
    }
  }
  @media (max-width: 1080px) {
    .week-view {
      padding: 10px 12px 8px;
    }
    .tasks-panel {
      flex-basis: 252px;
      width: 252px;
    }
    .range-label {
      font-size: 13px;
    }
  }
</style>
