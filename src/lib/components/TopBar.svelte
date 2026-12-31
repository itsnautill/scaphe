<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { MONTH_NAMES, addDays, fmtDayMonth, fmtShortDate, todayISO } from '$lib/date';
  import { searchState, weekLabel } from '$lib/timetable';
  import Icon from './Icon.svelte';

  let searchFocused = $state(false);
  let searchInput: HTMLInputElement | undefined = $state();

  let results = $derived(app.searchQuery.trim().length > 1 ? searchState(app.data, app.searchQuery).slice(0, 7) : []);
  let showRange = $derived(app.view === 'week' || app.view === 'today');

  function rangeTitle(): string {
    if (app.view === 'today') return app.selectedDate === app.today ? 'Today' : fmtShortDate(app.selectedDate);
    if (app.view === 'tasks') return 'Tasks';
    if (app.view === 'focus') return 'Focus';
    if (app.view === 'settings') return 'Settings';
    if (app.timetableView === 'month') return `${MONTH_NAMES[app.monthCursor.monthIndex]} ${app.monthCursor.year}`;
    if (app.timetableView === 'day') return app.selectedDate === app.today ? 'Today' : fmtShortDate(app.selectedDate);
    return weekLabel(app.data, app.weekCursor);
  }

  function rangeSub(): string {
    if (app.view === 'today' || (app.view === 'week' && app.timetableView === 'day')) {
      return app.selectedDate === app.today ? fmtShortDate(app.selectedDate) : app.selectedDate.slice(0, 4);
    }
    if (app.view === 'tasks') return 'Homework and study plans';
    if (app.view === 'focus') return 'One session at a time';
    if (app.view === 'settings') return 'Timetable, subjects and preferences';
    if (app.timetableView === 'month') return 'Month overview';
    const last = addDays(app.weekCursor, app.timetableView === 'twoweek' ? 13 : 6);
    return `${fmtDayMonth(app.weekCursor)} – ${fmtDayMonth(last)}${app.timetableView === 'twoweek' ? ' · 2 weeks' : ''}`;
  }

  function submitSearch() {
    if (results.length) app.openSearchResult(results[0]);
  }

  function onSearchBlur() {
    setTimeout(() => { searchFocused = false; }, 140);
  }

  function muteToday() {
    if (app.data.mutedDate === todayISO()) app.unmuteReminders();
    else app.muteRemindersToday();
  }
</script>

<header class="topbar glass" aria-label="Timetable controls">
  <div class="range">
    <div class="range-title truncate">{rangeTitle()}</div>
    <div class="range-sub truncate">{rangeSub()}</div>
  </div>

  {#if showRange}
    <div class="nav-controls">
      <button class="btn icon ghost sm" onclick={() => app.shiftRange(-1)} title="Previous" aria-label="Previous">
        <Icon name="chevron-left" size={18} />
      </button>
      <button class="btn sm today-btn" onclick={() => app.goToday()} title="Jump to today">Today</button>
      <button class="btn icon ghost sm" onclick={() => app.shiftRange(1)} title="Next" aria-label="Next">
        <Icon name="chevron-right" size={18} />
      </button>
    </div>
    <input
      class="input sm date-jump"
      type="date"
      aria-label="Jump to date"
      title="Jump to any date"
      value={app.selectedDate}
      onchange={(e) => app.jumpToDate(e.currentTarget.value)}
    />
  {/if}

  <div class="top-spacer"></div>

  <div class="search-wrap" class:open={searchFocused && app.searchQuery.trim().length > 1} onfocusout={onSearchBlur}>
    <span class="search-icon"><Icon name="search" size={18} /></span>
    <input
      bind:this={searchInput}
      class="input sm search-input"
      type="search"
      placeholder="Search subject, teacher, room"
      aria-label="Search timetable, tasks and exams"
      bind:value={app.searchQuery}
      onfocus={() => { app.panel = null; searchFocused = true; }}
      onkeydown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); submitSearch(); }
        if (e.key === 'Escape') { app.searchQuery = ''; searchInput?.blur(); }
      }}
    />
    {#if app.searchQuery}
      <button class="search-clear" aria-label="Clear search" onclick={() => { app.searchQuery = ''; searchInput?.focus(); }}>
        <Icon name="x" size={18} />
      </button>
    {/if}
    {#if searchFocused && app.searchQuery.trim().length > 1}
      <div class="menu search-menu" role="listbox" aria-label="Search results">
        {#if results.length}
          {#each results as result (result.id)}
            <button class="menu-item search-result" role="option" onclick={() => app.openSearchResult(result)}>
              <span class="result-icon">
                <Icon name={result.kind === 'class' ? 'calendar' : result.kind === 'task' ? 'tasks' : 'flag'} size={18} />
              </span>
              <span class="result-text">
                <span class="result-title truncate">{result.title}</span>
                <span class="result-detail truncate">{result.detail}</span>
              </span>
            </button>
          {/each}
        {:else}
          <div class="search-empty">No classes, tasks or exams match “{app.searchQuery.trim()}”.</div>
        {/if}
      </div>
    {/if}
  </div>

  <div class="saved" class:error={app.saved === 'error'} title={app.saved === 'error' ? 'Could not save. Your last change is only in memory.' : app.lastSavedAt ? `Last saved ${new Date(app.lastSavedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : 'Your data saves on this PC'}>
    {#if app.saved === 'saved'}
      <Icon name="check-circle" size={18} />
      <span class="saved-text">Saved</span>
    {:else if app.saved === 'saving'}
      <span class="saved-dot"></span>
      <span class="saved-text">Saving</span>
    {:else if app.saved === 'error'}
      <Icon name="alert-circle" size={18} />
      <span class="saved-text">Not saved</span>
    {:else}
      <span class="saved-dot"></span>
      <span class="saved-text">Loading</span>
    {/if}
  </div>

  <div class="top-actions">
    <button class="btn icon ghost sm" disabled={app.undoCount === 0} onclick={() => app.undo()} title="Undo (Ctrl+Z)" aria-label="Undo">
      <Icon name="undo" size={18} />
    </button>
    <button class="btn icon ghost sm" disabled={app.redoCount === 0} onclick={() => app.redo()} title="Redo (Ctrl+Y)" aria-label="Redo">
      <Icon name="redo" size={18} />
    </button>
    <button
      class="btn icon ghost sm"
      class:muted={app.data.mutedDate === todayISO()}
      onclick={muteToday}
      title={app.data.mutedDate === todayISO() ? 'Reminders are muted today. Click to turn them on.' : 'Mute reminders for today'}
      aria-label={app.data.mutedDate === todayISO() ? 'Unmute reminders' : 'Mute reminders for today'}
      aria-pressed={app.data.mutedDate === todayISO()}
    >
      <Icon name={app.data.mutedDate === todayISO() ? 'bell-off' : 'bell'} size={18} />
    </button>
    <button class="btn primary icon sm add-btn" onclick={() => app.openQuickAdd('task')} title="Quick add task (Ctrl+Shift+Space)" aria-label="Quick add task">
      <Icon name="plus" size={18} />
    </button>
  </div>
</header>

<style>
  .range {
    min-width: 96px;
    max-width: 190px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    line-height: 1.15;
  }
  .range-title {
    font-family: var(--font-display);
    font-size: 16px;
    font-weight: 700;
    letter-spacing: -0.015em;
  }
  .range-sub {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 11px;
    color: var(--ink-3);
    margin-top: 2px;
  }
  .nav-controls {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: 0 0 auto;
  }
  .today-btn {
    padding: 0 9px;
  }
  .date-jump {
    width: 124px;
    flex: 0 0 124px;
    height: 28px;
    min-height: 28px;
    background: var(--surface);
  }
  .top-spacer {
    flex: 1 1 8px;
    min-width: 0;
  }
  .search-wrap {
    position: relative;
    width: clamp(140px, 20vw, 240px);
    flex: 0 1 220px;
    min-width: 120px;
  }
  .search-icon {
    position: absolute;
    left: 8px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--ink-3);
    pointer-events: none;
    display: inline-flex;
  }
  .search-input {
    padding-left: 28px;
    padding-right: 26px;
    height: 28px;
    min-height: 28px;
    background: var(--surface);
  }
  .search-input::-webkit-search-cancel-button {
    display: none;
  }
  .search-clear {
    position: absolute;
    right: 5px;
    top: 50%;
    transform: translateY(-50%);
    width: 20px;
    height: 20px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 5px;
    color: var(--ink-3);
  }
  .search-clear:hover {
    background: var(--surface-3);
    color: var(--ink);
  }
  .search-menu {
    position: absolute;
    top: calc(100% + 7px);
    right: 0;
    left: auto;
    width: min(360px, calc(100vw - 40px));
    max-height: 390px;
    overflow: auto;
  }
  .search-result {
    align-items: center;
    gap: 9px;
    padding: 7px 8px;
  }
  .result-icon {
    width: 28px;
    height: 28px;
    border-radius: var(--radius-sm);
    background: var(--accent-soft);
    color: var(--accent);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 28px;
  }
  .result-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 1px;
  }
  .result-title {
    font-size: 13px;
    font-weight: 600;
  }
  .result-detail {
    font-size: 11px;
    color: var(--ink-3);
  }
  .search-empty {
    padding: 12px 10px;
    font-size: 12px;
    color: var(--ink-3);
  }
  .saved {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 11px;
    font-weight: 600;
    color: var(--ink-3);
    white-space: nowrap;
    flex: 0 0 auto;
  }
  .saved:not(.error) {
    color: var(--ok);
  }
  .saved.error {
    color: var(--danger);
  }
  .saved-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
  }
  .top-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: 0 0 auto;
  }
  .add-btn {
    margin-left: 4px;
    width: 30px;
    height: 30px;
    flex-basis: 30px;
    border-radius: 8px;
  }
  .muted {
    color: var(--warn);
    background: var(--warn-soft);
  }

  @media (max-width: 1160px) {
    .saved-text {
      display: none;
    }
    .range {
      max-width: 150px;
    }
  }
  @media (max-width: 1060px) {
    .date-jump {
      width: 112px;
      flex-basis: 112px;
      font-size: 11.5px;
      padding-left: 6px;
      padding-right: 4px;
    }
    .range-sub {
      display: none;
    }
    .range {
      min-width: 76px;
    }
  }
</style>
