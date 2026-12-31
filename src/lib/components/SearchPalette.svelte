<script lang="ts">
  import { tick } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { searchState } from '$lib/timetable';
  import { t } from '$lib/i18n';
  import Icon from './Icon.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  let inputEl: HTMLInputElement | undefined = $state();
  let query = $derived(app.searchQuery.trim());
  let results = $derived(query.length > 1 ? searchState(app.data, query).slice(0, 8) : []);

  $effect(() => {
    if (app.searchOpen) {
      void tick().then(() => inputEl?.focus());
    }
  });

  function pick(index = 0) {
    const result = results[index];
    if (!result) return;
    app.closeSearch();
    app.openSearchResult(result);
  }

  function kindIcon(kind: string): string {
    return kind === 'class' ? 'calendar' : kind === 'task' ? 'tasks' : 'flag';
  }
</script>

{#if app.searchOpen}
  <div
    class="search-backdrop"
    role="presentation"
    onpointerdown={(e) => { if (e.target === e.currentTarget) app.closeSearch(); }}
  >
    <div class="search-palette glass" role="dialog" aria-modal="true" aria-label={tr('Search')}>
      <div class="search-row">
        <span class="search-icon" aria-hidden="true"><Icon name="search" size={18} /></span>
        <input
          bind:this={inputEl}
          class="search-input"
          type="search"
          placeholder={tr('Search subjects, teachers, rooms, tasks, exams…')}
          aria-label={tr('Search timetable, tasks and exams')}
          autocomplete="off"
          spellcheck="false"
          bind:value={app.searchQuery}
          onkeydown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); pick(0); }
          }}
        />
        <button class="search-close" onclick={() => app.closeSearch()} aria-label={tr('Close search')} title={tr('Close (Esc)')}>
          <Icon name="x" size={18} />
        </button>
      </div>

      {#if query.length > 1}
        <div class="search-results" role="listbox" aria-label={tr('Search results')}>
          {#if results.length}
            {#each results as result, i (result.id)}
              <button class="search-result" role="option" onclick={() => pick(i)} title={tr('Open')}>
                <span class="result-icon"><Icon name={kindIcon(result.kind)} size={18} /></span>
                <span class="result-text">
                  <span class="result-title truncate">{result.title}</span>
                  <span class="result-detail truncate">{result.detail}</span>
                </span>
                {#if i === 0}<span class="kbd">Enter</span>{/if}
              </button>
            {/each}
          {:else}
            <div class="search-empty">{tr('No classes, tasks or exams match “{query}”.', { query })}</div>
          {/if}
        </div>
      {:else}
        <div class="search-hint">{tr('Type at least two letters to search classes, tasks and exams.')}</div>
      {/if}
      <div class="search-foot"><span><span class="kbd">Enter</span> {tr('open first result')}</span><span><span class="kbd">Esc</span> {tr('close')}</span></div>
    </div>
  </div>
{/if}

<style>
  .search-backdrop {
    position: fixed;
    inset: 0;
    z-index: 100;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding: 76px 20px 20px;
    background: var(--overlay);
    animation: pop-in 150ms var(--ease) both;
  }
  .search-palette {
    width: min(620px, 100%);
    max-height: calc(100vh - 100px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid var(--line-strong);
    animation: pop-in 150ms var(--ease) both;
  }
  .search-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px 6px 14px;
    border-bottom: 1px solid var(--line);
  }
  .search-icon {
    color: var(--muted);
    display: inline-flex;
    flex: 0 0 auto;
  }
  .search-input {
    flex: 1 1 auto;
    min-width: 0;
    height: 44px;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--text);
    font-size: 15px;
  }
  .search-input::placeholder {
    color: var(--muted);
  }
  .search-input::-webkit-search-cancel-button {
    display: none;
  }
  .search-close {
    width: 40px;
    height: 40px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    color: var(--sub);
    flex: 0 0 40px;
  }
  .search-close:hover {
    background: var(--raised);
    color: var(--text);
  }
  .search-results {
    overflow: auto;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .search-result {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-height: 52px;
    padding: 6px 10px;
    border-radius: 8px;
    text-align: left;
  }
  .search-result:hover,
  .search-result:focus-visible {
    background: var(--raised);
    outline: none;
  }
  .result-icon {
    width: 32px;
    height: 32px;
    flex: 0 0 32px;
    border-radius: 8px;
    background: var(--raised);
    color: var(--sub);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .result-text {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
    flex: 1 1 auto;
  }
  .result-title {
    font-size: 14px;
    font-weight: 500;
    color: var(--text);
  }
  .result-detail {
    font-size: 12px;
    color: var(--sub);
  }
  .search-hint,
  .search-empty {
    padding: 18px 16px;
    font-size: 14px;
    color: var(--muted);
  }
  .search-foot {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 8px 14px 10px;
    border-top: 1px solid var(--line);
    font-size: 12px;
    color: var(--muted);
  }
  .search-foot span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
</style>
