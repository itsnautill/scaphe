<script lang="ts">
  import { app } from '$lib/state.svelte';
  import type { Scope } from '$lib/state.svelte';
  import { t } from '$lib/i18n';
  import Icon from './Icon.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  function choose(scope: Scope) {
    const prompt = app.scopePrompt;
    if (!prompt) return;
    app.scopePrompt = null;
    prompt.apply(scope);
  }

  function onKeydown(e: KeyboardEvent) {
    if (!app.scopePrompt) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); app.scopePrompt = null; return; }
    if (e.key === '1') { e.preventDefault(); choose('date'); return; }
    if (e.key === '2') { e.preventDefault(); choose('from'); return; }
    if (e.key === '3') { e.preventDefault(); choose('all'); return; }
  }

  const options: { scope: Scope; n: string; title: string; hint: string; icon: string }[] = [
    { scope: 'date', n: '1', title: 'Only this date', hint: 'Changes just this one class. It is marked as changed and can be reverted.', icon: 'calendar' },
    { scope: 'from', n: '2', title: 'From this date on', hint: 'Splits the class here: earlier weeks stay the same, this date and later weeks change.', icon: 'corner-down-right' },
    { scope: 'all', n: '3', title: 'Every week', hint: 'Changes the weekly class series, including earlier and later weeks.', icon: 'repeat' }
  ];
</script>

<svelte:window onkeydown={onKeydown} />

{#if app.scopePrompt}
  <div class="overlay-backdrop" role="presentation" onpointerdown={(e) => { if (e.target === e.currentTarget) app.scopePrompt = null; }}>
    <div class="dialog narrow" role="alertdialog" aria-modal="true" aria-label={tr(app.scopePrompt.title)} onpointerdown={(e) => e.stopPropagation()}>
      <div class="dialog-head">
        <div class="stack tight">
          <span class="section-title">{tr('Apply change')}</span>
          <h2>{tr(app.scopePrompt.title)}</h2>
          <p class="hint">{tr(app.scopePrompt.detail)}</p>
        </div>
        <button class="btn icon ghost sm" onclick={() => (app.scopePrompt = null)} aria-label={tr('Cancel')} title={tr('Cancel (Esc)')}><Icon name="x" size={18} /></button>
      </div>
      <div class="dialog-body">
        <div class="scope-options">
          {#each options as option (option.scope)}
            <button class="scope-option" onclick={() => choose(option.scope)}>
              <span class="scope-icon"><Icon name={option.icon} size={18} /></span>
              <span class="scope-text">
                <span class="scope-title">{tr(option.title)}</span>
                <span class="scope-hint">{tr(option.hint)}</span>
              </span>
              <span class="kbd">{option.n}</span>
            </button>
          {/each}
        </div>
        <p class="hint scope-foot">{tr('Tip: press')} <span class="kbd">1</span>, <span class="kbd">2</span> {tr('or')} <span class="kbd">3</span>. {tr('You can always undo with Ctrl+Z.')}</p>
      </div>
      <div class="dialog-foot">
        <button class="btn sm ghost" onclick={() => (app.scopePrompt = null)}>{tr('Cancel')}</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .scope-options {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .scope-option {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 9px 10px;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--line);
    text-align: left;
  }
  .scope-option:hover,
  .scope-option:focus-visible {
    background: var(--accent-soft);
    border-color: var(--accent-line);
  }
  .scope-icon {
    width: 32px;
    height: 32px;
    border-radius: 8px;
    background: var(--accent-softer);
    color: var(--accent);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 32px;
  }
  .scope-text {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .scope-title {
    font-size: 13.5px;
    font-weight: 700;
    color: var(--ink);
  }
  .scope-hint {
    font-size: 12px;
    line-height: 1.35;
    color: var(--ink-3);
  }
  .scope-foot {
    margin-top: 10px;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
  }
</style>
