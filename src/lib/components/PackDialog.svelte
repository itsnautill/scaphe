<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { addDays, fmtShortDate, todayISO } from '$lib/date';
  import { activeOccurrences, getOccurrences, isHolidayOn } from '$lib/timetable';
  import { subjectColor } from '$lib/colors';
  import { t } from '$lib/i18n';
  import Modal from './Modal.svelte';
  import Icon from './Icon.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  const tomorrow = addDays(todayISO(), 1);
  const storageKey = `scaphe.pack.${tomorrow}`;

  interface PackGroup { subjectId: string; subjectName: string; color: string; icon: string; items: { key: string; label: string }[]; }

  let checked = $state<Record<string, boolean>>({});
  let loaded = false;

  $effect(() => {
    if (loaded) return;
    loaded = true;
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) checked = JSON.parse(raw) as Record<string, boolean>;
    } catch { checked = {}; }
  });

  let groups = $derived.by(() => {
    const occs = activeOccurrences(getOccurrences(app.data, tomorrow));
    const seen = new Set<string>();
    const out: PackGroup[] = [];
    for (const occ of occs) {
      if (seen.has(occ.subjectId)) continue;
      seen.add(occ.subjectId);
      const subject = app.subject(occ.subjectId);
      if (!subject) continue;
      out.push({
        subjectId: subject.id, subjectName: subject.name, color: subject.color, icon: subject.icon,
        items: subject.bring.map((label) => ({ key: `${subject.id}:${label}`, label }))
      });
    }
    // Subjects with nothing listed still appear, so the student knows they are covered.
    return out;
  });

  let total = $derived(groups.reduce((sum, g) => sum + g.items.length, 0));
  let done = $derived(groups.reduce((sum, g) => sum + g.items.filter((it) => checked[it.key]).length, 0));
  let holiday = $derived(isHolidayOn(app.data, tomorrow));

  function persist() {
    try { localStorage.setItem(storageKey, JSON.stringify(checked)); } catch { /* checklist still works for this session */ }
  }

  function toggle(key: string) {
    checked = { ...checked, [key]: !checked[key] };
    persist();
  }

  function clearAll() {
    checked = {};
    persist();
  }
</script>

<Modal title={tr('Pack for tomorrow')} subtitle={`${fmtShortDate(tomorrow)} · ${tr("built from tomorrow's classes")}`} onclose={() => app.closeModal()}>
  {#if holiday}
    <div class="notice"><Icon name="coffee" size={18} /> <span><strong>{holiday.name}</strong> {tr('is a day off, so there is nothing to pack for class.')}</span></div>
  {:else if groups.length === 0}
    <div class="empty">
      <Icon name="briefcase" size={20} />
      <strong>{tr('No classes tomorrow')}</strong>
      <span>{tr('Nothing to pack. If tomorrow is a school day, add your classes in the Week grid and they will appear here.')}</span>
    </div>
  {:else}
    <div class="pack-progress">
      <div class="row between">
        <span class="small strong">{tr('{done} of {total} items packed', { done, total })}</span>
        {#if total > 0}<button class="btn xs ghost" onclick={clearAll}>{tr('Reset checks')}</button>{/if}
      </div>
      <div class="progress"><span style={`transform: scaleX(${total ? done / total : 0});`}></span></div>
    </div>
    <div class="pack-groups">
      {#each groups as group (group.subjectId)}
        <section class="pack-group">
          <div class="pack-subject">
            <span class="avatar" style={`--sc: ${subjectColor(group.color)}; width: 26px; height: 26px; flex-basis: 26px;`}><Icon name={group.icon} size={18} /></span>
            <span class="strong small">{group.subjectName}</span>
          </div>
          {#if group.items.length === 0}
            <div class="hint pack-none">{tr('No items listed for this subject. Add them in Settings → Subjects.')}</div>
          {:else}
            <div class="pack-items">
              {#each group.items as item (item.key)}
                <label class="pack-item" class:is-done={checked[item.key]}>
                  <input type="checkbox" checked={!!checked[item.key]} onchange={() => toggle(item.key)} />
                  <span>{item.label}</span>
                </label>
              {/each}
            </div>
          {/if}
        </section>
      {/each}
    </div>
  {/if}
  {#if done === total && total > 0}
    <div class="pack-done"><Icon name="check-circle" size={18} /> <span>{tr('Bag packed. You are ready for tomorrow.')}</span></div>
  {/if}
</Modal>

<style>
  .notice {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--radius);
    background: var(--warn-soft);
    color: var(--warn);
    font-size: 13px;
  }
  .pack-progress {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-bottom: 12px;
  }
  .pack-groups {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .pack-group {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 10px 12px;
  }
  .pack-subject {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 7px;
  }
  .pack-items {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 5px 14px;
    padding-left: 34px;
  }
  .pack-item {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 13px;
    color: var(--ink);
    cursor: pointer;
    min-height: 26px;
  }
  .pack-item.is-done span {
    text-decoration: line-through;
    color: var(--ink-3);
  }
  .pack-none {
    padding-left: 34px;
  }
  .pack-done {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-top: 12px;
    padding: 9px 11px;
    border-radius: var(--radius);
    background: var(--ok-soft);
    color: var(--ok);
    font-size: 13px;
    font-weight: 600;
  }
  .dialog-foot {
    display: none;
  }
</style>
