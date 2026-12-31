<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { addDays, dayShort, endOfWeek, startOfWeek, weekdayOf } from '$lib/date';
  import { activeOccurrences, getOccurrences, getPeriodsForDate } from '$lib/timetable';
  import { subjectColor } from '$lib/colors';
  import Modal from './Modal.svelte';
  import { t } from '$lib/i18n';
  import Icon from './Icon.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  let swapFor = $derived(app.swapFor);
  let sourceName = $derived(swapFor ? app.subject(swapFor.subjectId)?.name ?? tr('this class') : '');

  let candidates = $derived.by(() => {
    if (!swapFor) return [];
    const start = startOfWeek(swapFor.date);
    const end = endOfWeek(swapFor.date);
    const out: { key: string; date: string; day: number; subjectName: string; shortName: string; color: string; icon: string; time: string; room: string; occ: NonNullable<typeof swapFor> }[] = [];
    let d = start;
    let guard = 0;
    while (d <= end && guard < 8) {
      const periods = getPeriodsForDate(app.data, d);
      for (const occ of activeOccurrences(getOccurrences(app.data, d))) {
        if (occ.key === swapFor.key || occ.slotId === swapFor.slotId) continue;
        const subject = app.subject(occ.subjectId);
        if (!subject) continue;
        const p1 = periods[occ.periodIndex];
        const p2 = periods[Math.min(periods.length - 1, occ.periodIndex + occ.span - 1)];
        out.push({
          key: occ.key, date: d, day: weekdayOf(d), subjectName: subject.name, shortName: subject.shortName, color: subject.color,
          icon: subject.icon, time: `${p1?.start ?? ''}–${p2?.end ?? ''}`, room: occ.room, occ
        });
      }
      d = addDays(d, 1);
      guard++;
    }
    return out;
  });

  let grouped = $derived.by(() => {
    const map = new Map<string, typeof candidates>();
    for (const c of candidates) {
      const list = map.get(c.date) ?? [];
      list.push(c);
      map.set(c.date, list);
    }
    return [...map.entries()];
  });
</script>

{#if swapFor}
  <Modal
    title={tr('Swap with another class')}
    subtitle={`${sourceName} · ${swapFor.date} ${swapFor.room ? '· ' + tr('Room') + ' ' + swapFor.room : ''}. ${tr('Pick a class from the same week.')}`}
    size="normal"
    onclose={() => (app.swapFor = null)}
  >
    <div class="banner"><Icon name="swap" size={18} /> <span>{tr('This swaps the two classes for these dates only. Both classes are marked as changed. Revert from either class, or press Ctrl+Z, to undo.')}</span></div>
    {#if grouped.length === 0}
      <div class="empty"><Icon name="swap" size={20} /><strong>{tr('No other classes this week')}</strong><span>{tr('Add another class first, then swap them.')}</span></div>
    {:else}
      <div class="swap-list">
        {#each grouped as [date, list] (date)}
          <div class="swap-day">
            <div class="swap-day-head">{dayShort(weekdayOf(date), app.lang)} · {date}</div>
            <div class="swap-options">
              {#each list as item (item.key)}
                <button class="swap-option" onclick={() => { if (swapFor) app.swapOccurrences(swapFor, item.occ); }}>
                  <span class="avatar" style={`--sc: ${subjectColor(item.color)}; width: 28px; height: 28px; flex-basis: 28px;`}><Icon name={item.icon} size={18} /></span>
                  <span class="swap-main">
                    <span class="strong small">{item.subjectName}</span>
                    <span class="hint">{item.time} {item.room ? '· ' + tr('Room') + ' ' + item.room : ''}</span>
                  </span>
                  <span class="btn xs soft"><Icon name="swap" size={18} /> {tr('Swap')}</span>
                </button>
              {/each}
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </Modal>
{/if}

<style>
  .banner {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    padding: 8px 10px;
    margin-bottom: 10px;
    border-radius: var(--radius);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 12px;
    line-height: 1.4;
  }
  .swap-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .swap-day-head {
    font-size: 12px;
    font-weight: 500;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    padding: 0 2px 4px;
  }
  .swap-options {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 5px;
  }
  .swap-option {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding: 6px 8px;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--line);
    text-align: left;
  }
  .swap-option:hover {
    background: var(--accent-soft);
    border-color: var(--accent-line);
  }
  .swap-main {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .swap-main .strong, .swap-main .hint {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .swap-option .btn {
    pointer-events: none;
    flex: 0 0 auto;
  }
</style>
