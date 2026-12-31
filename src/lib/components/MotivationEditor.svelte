<script lang="ts">
  import { app } from '$lib/state.svelte';
  import type { Motivation } from '$lib/types';
  import { t } from '$lib/i18n';
  import Icon from './Icon.svelte';
  import HelpTip from './HelpTip.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  const tabs: { key: keyof Motivation; label: string; hint: string }[] = [
    { key: 'focus', label: 'Focus', hint: 'Shown while a focus session runs or is paused.' },
    { key: 'break', label: 'Break', hint: 'Shown during short and long breaks.' },
    { key: 'finished', label: 'Finished', hint: 'Shown after a focus session when the timer is back at rest.' }
  ];

  let set = $state<keyof Motivation>('focus');
  let newText = $state('');

  let lines = $derived(app.data.motivation[set]);
  let activeTab = $derived(tabs.find((t) => t.key === set)!);
  let enabledCount = $derived(lines.filter((l) => l.enabled && l.text.trim()).length);

  function addLine() {
    const text = newText.trim();
    if (!text) return;
    app.addMotivationLine(set, text);
    newText = '';
  }
</script>

<div class="motivation-editor">
  <div class="motivation-head">
    <div class="seg" role="tablist" aria-label={tr('Motivation set')}>
      {#each tabs as tab (tab.key)}
        <button class:active={set === tab.key} role="tab" aria-selected={set === tab.key} onclick={() => (set = tab.key)}>
          {tr(tab.label)} <span class="tab-count">{app.data.motivation[tab.key].filter((l) => l.enabled).length}</span>
        </button>
      {/each}
    </div>
    <HelpTip text={`${tr(activeTab.hint)} ${tr('Edit a line by clicking it and typing. Press Enter to keep the change. Turn a line off to keep it for later.')} ${tr('Lines change every {m} min.', { m: app.data.settings.motivationIntervalMinutes })}`} />
  </div>

  <div class="line-list">
    {#each lines as line (line.id)}
      <div class="line-row" class:off={!line.enabled}>
        <label class="switch" title={line.enabled ? tr('Turn this line off') : tr('Turn this line on')}>
          <input type="checkbox" checked={line.enabled} onchange={(e) => app.updateMotivationLine(set, line.id, { enabled: e.currentTarget.checked })} aria-label={`${tr('Turn line on or off')}: ${line.text}`} />
        </label>
        <input
          class="line-input"
          value={line.text}
          aria-label={tr('Motivation line')}
          onchange={(e) => app.updateMotivationLine(set, line.id, { text: e.currentTarget.value })}
          onkeydown={(e) => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur(); }}
        />
        <button class="btn icon xs ghost" onclick={() => app.deleteMotivationLine(set, line.id)} title={tr('Delete line')} aria-label={`${tr('Delete line')}: ${line.text}`}><Icon name="trash" size={18} /></button>
      </div>
    {/each}
    {#if lines.length === 0}
      <div class="empty small-empty"><span>{tr('No lines in this set yet. Add one below.')}</span></div>
    {/if}
  </div>

  <div class="input-group add-line">
    <input class="input sm" placeholder={tr('Add a calm, short line…')} bind:value={newText} maxlength="140" onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addLine(); } }} aria-label={tr('New motivation line')} />
    <button class="btn sm soft" onclick={addLine} disabled={!newText.trim()}><Icon name="plus" size={18} /> {tr('Add')}</button>
  </div>
</div>

<style>
  .motivation-editor {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .motivation-head {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }
  .tab-count {
    font-size: 12px;
    opacity: 0.75;
    font-weight: 700;
  }
  .line-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
    max-height: 300px;
    overflow-y: auto;
    padding-right: 2px;
  }
  .line-row {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 4px 5px 4px 9px;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .line-row.off {
    opacity: 0.62;
  }
  .line-input {
    flex: 1 1 auto;
    min-width: 0;
    border: 0;
    outline: 0;
    background: transparent;
    padding: 5px 2px;
    font-size: 13px;
    color: var(--ink);
  }
  .line-row.off .line-input {
    text-decoration: line-through;
  }
  .switch {
    display: inline-flex;
    align-items: center;
    flex: 0 0 auto;
  }
  .small-empty {
    padding: 16px 8px;
    font-size: 12px;
  }
  .add-line {
    align-items: stretch;
  }
</style>
