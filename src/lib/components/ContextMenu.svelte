<script lang="ts">
  import { tick } from 'svelte';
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

  const WIDTH = 238;
  let menuEl = $state<HTMLDivElement | null>(null);
  let pos = $state({ left: 8, top: 8 });
  let prevFocus: HTMLElement | null = null;
  let openedKey = '';

  // Place near the pointer, flip the side near a window edge, stay inside the window.
  $effect(() => {
    if (!cm) {
      openedKey = '';
      return;
    }
    const key = `${cm.x},${cm.y},${cm.occurrenceKey ?? ''},${occ ? 1 : 0}`;
    if (key === openedKey) return;
    openedKey = key;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    pos = {
      left: Math.max(8, Math.min(cm.x, vw - WIDTH - 8)),
      top: Math.max(8, Math.min(cm.y, vh - 120))
    };
    if (typeof document !== 'undefined') {
      const active = document.activeElement as HTMLElement | null;
      if (active && !active.closest('.context-menu')) prevFocus = active;
    }
    void tick().then(() => {
      if (!menuEl || !cm) return;
      const r = menuEl.getBoundingClientRect();
      let left = cm.x;
      let top = cm.y;
      if (left + r.width > vw - 8) left = cm.x - r.width;
      if (top + r.height > vh - 8) top = cm.y - r.height;
      left = Math.max(8, Math.min(left, vw - r.width - 8));
      top = Math.max(8, Math.min(top, vh - r.height - 8));
      pos = { left, top };
      focusItem(0);
    });
  });

  function close(restoreFocus = true) {
    const target = prevFocus;
    prevFocus = null;
    app.contextMenu = null;
    if (restoreFocus && target && document.contains(target)) {
      requestAnimationFrame(() => target.focus({ preventScroll: true }));
    }
  }

  function run(fn: () => void) {
    close(false);
    fn();
  }

  function enabledItems(): HTMLButtonElement[] {
    if (!menuEl) return [];
    return Array.from(menuEl.querySelectorAll<HTMLButtonElement>('.menu-item:not(:disabled)'));
  }

  function focusItem(index: number) {
    const items = enabledItems();
    if (!items.length) return;
    const next = ((index % items.length) + items.length) % items.length;
    items[next].focus({ preventScroll: true });
  }

  function moveFocus(delta: number) {
    const items = enabledItems();
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    focusItem((current === -1 ? 0 : current + delta + items.length) % items.length);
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
    close(false);
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (!cm) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      moveFocus(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      moveFocus(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      focusItem(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      focusItem(-1);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      close(true);
    }
  }

  function onWindowBlur() {
    if (cm) close(false);
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeydown} onblur={onWindowBlur} onresize={() => cm && close(false)} />

{#if cm}
  <div
    bind:this={menuEl}
    class="menu context-menu"
    role="menu"
    style={`left: ${pos.left}px; top: ${pos.top}px; width: ${WIDTH}px;`}
    onpointerdown={(e) => e.stopPropagation()}
    oncontextmenu={(e) => e.preventDefault()}
  >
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
