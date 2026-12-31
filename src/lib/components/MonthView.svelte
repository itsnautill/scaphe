<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { monthMatrix, parseISO, todayISO } from '$lib/date';
  import { t } from '$lib/i18n';
  import { activeOccurrences, getOccurrences, isHolidayOn } from '$lib/timetable';
  import { subjectColor } from '$lib/colors';
  import Icon from './Icon.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);
  let weekdayNames = $derived(app.lang === 'vi' ? ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'] : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  let cursor = $derived(app.monthCursor);
  let cells = $derived(monthMatrix(cursor.year, cursor.monthIndex));
  let today = $derived(todayISO());

  function infoFor(date: string) {
    if (!date.startsWith(`${cursor.year}-${String(cursor.monthIndex + 1).padStart(2, '0')}`)) return null;
    const occs = activeOccurrences(getOccurrences(app.data, date)).map((o) => ({ occ: o, subject: app.subject(o.subjectId) })).filter((x) => x.subject);
    const exams = app.data.exams.filter((e) => e.date === date);
    return { occs, exams, holiday: isHolidayOn(app.data, date) };
  }
</script>

<div class="month-view">
  <div class="month-grid" role="grid" aria-label={new Intl.DateTimeFormat(app.lang === 'vi' ? 'vi-VN' : 'en-GB', { month: 'long', year: 'numeric' }).format(new Date(cursor.year, cursor.monthIndex, 1))}>
    {#each weekdayNames as name (name)}
      <div class="month-dow" role="columnheader">{name}</div>
    {/each}

    {#each cells as date (date)}
      {@const inMonth = date.startsWith(`${cursor.year}-${String(cursor.monthIndex + 1).padStart(2, '0')}`)}
      {@const info = infoFor(date)}
      <button
        class="month-cell"
        class:outside={!inMonth}
        class:today={date === today}
        onclick={() => app.selectDate(date, true)}
        title={date}
        aria-label={date}
      >
        <span class="mc-top">
          <span class="mc-day">{parseISO(date).getDate()}</span>
          {#if date === today}<span class="mc-today">{tr('Today')}</span>{/if}
          {#if info?.holiday}<span class="mc-off" title={info.holiday.name}><Icon name="coffee" size={14} /> {tr('Day off')}</span>{/if}
        </span>
        {#if inMonth && info}
          <span class="mc-events">
            {#each info.exams.slice(0, 2) as exam (exam.id)}
              <span class="mc-exam truncate" title={`${exam.title} · ${exam.time}`}><Icon name="flag" size={14} /> {exam.title}</span>
            {/each}
            {#each info.occs.slice(0, 3) as row (row.occ.key)}
              <span class="mc-class" class:paused={row.occ.paused} class:changed={row.occ.changes.length > 0 && !row.occ.canceled} style={`--sc: ${subjectColor(row.subject!.color)};`}>
                <span class="mc-dot"></span><span class="truncate">{row.subject!.shortName}</span>
              </span>
            {/each}
            {#if info.occs.length > 3}
              <span class="mc-more">+{info.occs.length - 3} {tr('more')}</span>
            {/if}
          </span>
        {/if}
      </button>
    {/each}
  </div>
</div>

<style>
  .month-view {
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 0;
  }
  .month-grid {
    flex: 1 1 auto;
    min-height: 0;
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    grid-template-rows: 26px repeat(6, minmax(62px, 1fr));
    gap: 4px;
    overflow: auto;
    align-content: stretch;
  }
  .month-dow {
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
    font-weight: 500;
    color: var(--muted);
  }
  .month-cell {
    min-width: 0;
    min-height: 62px;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 3px;
    padding: 5px 6px;
    border-radius: 8px;
    background: var(--card);
    border: 1px solid var(--line);
    text-align: left;
    overflow: hidden;
    transition: opacity 150ms var(--ease);
  }
  .month-cell:hover {
    border-color: var(--line-strong);
    background: var(--raised);
  }
  .month-cell.outside {
    background: transparent;
    border-color: transparent;
    opacity: 0.5;
  }
  .month-cell.outside:hover {
    background: var(--raised);
    opacity: 0.8;
  }
  .month-cell.today {
    background: var(--card);
    border-color: var(--text);
  }
  .mc-top {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    line-height: 1.2;
  }
  .mc-day {
    font-family: var(--font-mono);
    font-size: 13px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--text);
  }
  .mc-today {
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 500;
    color: var(--text);
  }
  .mc-off {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: 12px;
    font-weight: 400;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mc-events {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    overflow: hidden;
  }
  .mc-class {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    padding: 1px 2px;
    border-radius: 4px;
    background: transparent;
    color: var(--sub);
    font-size: 12px;
    font-weight: 400;
    line-height: 1.35;
  }
  .mc-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--sc, var(--muted));
    flex: 0 0 7px;
  }
  .mc-class.paused {
    opacity: 0.55;
    color: var(--muted);
  }
  .mc-class.changed {
    box-shadow: inset 2px 0 0 var(--line-strong);
    padding-left: 5px;
  }
  .mc-exam {
    display: flex;
    align-items: center;
    gap: 3px;
    padding: 1px 2px;
    background: transparent;
    color: var(--text);
    font-size: 12px;
    font-weight: 600;
    line-height: 1.4;
  }
  .mc-more {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 12px;
    color: var(--muted);
    padding-left: 2px;
    white-space: nowrap;
  }
</style>
