<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { startOfWeek, weekDates, weekdayOf } from '$lib/date';
  import { getPeriodsForDate } from '$lib/timetable';
  import { t } from '$lib/i18n';
  import Icon from './Icon.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  let cm = $derived(app.contextMenu);
  let occ = $derived.by(() => {
    if (!cm?.occurrenceKey) return undefined;
    return app.occurrenceByKey(cm.occurrenceKey);
  });
  let subject = $derived(occ ? app.subject(occ.subjectId) : undefined);

  let menuStyle = $derived.by(() => {
    if (!cm) return '';
    const w = 238;
    const h = occ ? 390 : 260;
    const left = Math.max(8, Math.min(cm.x, (typeof window !== 'undefined' ? window.innerWidth : 1200) - w - 8));
    const top = Math.max(8, Math.min(cm.y, (typeof window !== 'undefined' ? window.innerHeight : 800) - h - 8));
    return `left: ${left}px; top: ${top}px; width: ${w}px;`;
  });

  function close() {
    app.contextMenu = null;
  }

  function run(fn: () => void) {
    close();
    fn();
  }

  function maxPeriodsForWeek(date: string): number {
    const days = weekDates(startOfWeek(date)).filter((d) => app.data.settings.showWeekends || weekdayOf(d) <= 5);
    return Math.max(0, ...days.map((d) => getPeriodsForDate(app.data, d).length));
  }

  function selectOcc(occToSelect: NonNullable<typeof occ>) {
    const cell = { date: occToSelect.date, day: occToSelect.day, periodIndex: occToSelect.periodIndex };
    app.selection = { anchor: cell, focus: cell };
    app.activeCell = cell;
  }

  function onWindowPointerDown(e: PointerEvent) {
    if (!cm) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('.context-menu')) return;
    close();
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (cm && e.key === 'Escape') { e.preventDefault(); close(); }
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeydown} />

{#if cm}
  <div class="menu context-menu" role="menu" style={menuStyle} onpointerdown={(e) => e.stopPropagation()} oncontextmenu={(e) => e.preventDefault()}>
    {#if occ && subject}
      <div class="menu-label">{subject.name}{occ.canceled ? ' · ' + (occ.changeType === 'move' ? tr('moved') : occ.changeType === 'swap' ? tr('swapped') : tr('canceled')) : ''}</div>
      <button class="menu-item" role="menuitem" onclick={() => run(() => app.openOccurrence(occ!))}><Icon name="eye" size={18} /> {tr('Open details')}<span class="shortcut">Enter</span></button>
      {#if occ.source === 'base' && !occ.canceled}
        <button class="menu-item" role="menuitem" onclick={() => run(() => app.cancelOccurrence(occ!))}><Icon name="x" size={18} /> {tr('Cancel this date')}</button>
        <button class="menu-item" role="menuitem" onclick={() => run(() => app.openSwap(occ!))}><Icon name="swap" size={18} /> {tr('Swap with…')}</button>
      {/if}
      {#if occ.canceled || occ.source !== 'base'}
        <button class="menu-item" role="menuitem" onclick={() => run(() => app.revertOccurrence(occ!))}><Icon name="rotate-ccw" size={18} /> {tr('Revert change')}</button>
      {/if}
      <div class="menu-sep"></div>
      <button class="menu-item" role="menuitem" onclick={() => run(() => { selectOcc(occ!); app.copySelection(); })}><Icon name="copy" size={18} /> {tr('Copy')}<span class="shortcut">Ctrl+C</span></button>
      <button class="menu-item" role="menuitem" onclick={() => run(() => { selectOcc(occ!); app.duplicateSelection(); })}><Icon name="plus" size={18} /> {tr('Duplicate +1 week')}<span class="shortcut">Ctrl+D</span></button>
      {#if !occ.canceled}
        <div class="menu-sep"></div>
        <button class="menu-item danger" role="menuitem" onclick={() => run(() => app.requestDeleteOccurrences([occ!]))}><Icon name="trash" size={18} /> {tr('Delete…')}<span class="shortcut">Del</span></button>
      {/if}
    {:else}
      <div class="menu-label">{tr(['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'][weekdayOf(cm.cell.date) - 1])} · {cm.cell.date}</div>
      <button class="menu-item" role="menuitem" onclick={() => run(() => app.openQuickAdd('class', { date: cm!.cell.date, periodIndex: cm!.cell.periodIndex }))}><Icon name="plus" size={18} /> {tr('Add class here…')}</button>
      <button class="menu-item" role="menuitem" onclick={() => run(() => app.openQuickAdd('extra', { date: cm!.cell.date, periodIndex: cm!.cell.periodIndex }))}><Icon name="calendar-clock" size={18} /> {tr('Add extra class (this date only)…')}</button>
      <button class="menu-item" role="menuitem" disabled={!app.clipboard} onclick={() => run(() => app.pasteClipboardAt(cm!.cell))}><Icon name="paste" size={18} /> {tr('Paste here')}<span class="shortcut">Ctrl+V</span></button>
      <div class="menu-sep"></div>
      <button class="menu-item" role="menuitem" onclick={() => run(() => { app.selectDay(cm!.cell.date, getPeriodsForDate(app.data, cm!.cell.date).length); app.contextMenu = null; })}><Icon name="list" size={18} /> {tr('Select this day')}</button>
      <button class="menu-item" role="menuitem" onclick={() => run(() => app.selectWeek(weekDates(startOfWeek(cm!.cell.date)).filter((d) => app.data.settings.showWeekends || weekdayOf(d) <= 5), maxPeriodsForWeek(cm!.cell.date)))}><Icon name="grid" size={18} /> {tr('Select the week')}</button>
    {/if}
  </div>
{/if}
