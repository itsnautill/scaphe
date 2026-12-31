<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { dateTimeMs, todayISO } from '$lib/date';
  import type { ViewName } from '$lib/types';
  import Icon from './Icon.svelte';
  import { t } from '$lib/i18n';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  const items: { id: ViewName; label: string; icon: string }[] = [
    { id: 'today', label: 'Today', icon: 'today' },
    { id: 'week', label: 'Week', icon: 'calendar' },
    { id: 'tasks', label: 'Tasks', icon: 'tasks' },
    { id: 'focus', label: 'Focus', icon: 'focus' }
  ];

  let badge = $derived.by(() => {
    const now = Date.now();
    const today = todayISO();
    return app.data.tasks.filter((t) => !t.done && (dateTimeMs(t.dueDate, t.dueTime || '23:59') < now || t.dueDate === today)).length;
  });
</script>

<aside class="app-sidebar glass" aria-label={tr('Main navigation')}>
  <nav class="nav" aria-label={tr('Views')}>
    {#each items as item (item.id)}
      <button
        class="nav-item"
        class:active={app.view === item.id}
        aria-current={app.view === item.id ? 'page' : undefined}
        onclick={() => app.go(item.id)}
        title={tr(item.label)}
      >
        <span class="nav-icon" aria-hidden="true"><Icon name={item.icon} size={20} /></span>
        <span class="nav-label">{tr(item.label)}</span>
        {#if item.id === 'tasks' && badge > 0}
          <span class="nav-badge" title={tr('Tasks due today or overdue')}>{tr('{n} due', { n: badge })}</span>
        {/if}
      </button>
    {/each}
  </nav>

  <div class="rail-bottom">
    <button
      class="nav-item"
      class:active={app.view === 'settings'}
      aria-current={app.view === 'settings' ? 'page' : undefined}
      onclick={() => app.go('settings')}
      title={tr('Settings')}
    >
      <span class="nav-icon" aria-hidden="true"><Icon name="settings" size={20} /></span>
      <span class="nav-label">{tr('Settings')}</span>
    </button>
  </div>
</aside>

<style>
  .nav {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1 1 auto;
    min-height: 0;
  }
  .rail-bottom {
    flex: 0 0 auto;
    margin-top: auto;
    padding-top: 8px;
    border-top: 1px solid var(--line);
  }
  .nav-item {
    min-height: 58px;
  }
  .nav-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    width: 100%;
    min-height: 60px;
    padding: 6px 2px;
    border-radius: 8px;
    border: 1px solid transparent;
    color: var(--muted);
    font-size: 14px;
    font-weight: 500;
    text-align: center;
    line-height: 1.2;
  }
  .nav-item:hover {
    color: var(--text);
    background: var(--raised);
  }
  .nav-item.active {
    background: var(--accent-subtle);
    border-color: var(--accent-border);
    color: var(--accent);
    font-weight: 600;
  }
  .nav-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 22px;
  }
  .nav-label {
    white-space: nowrap;
  }
  .nav-badge {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 12px;
    font-weight: 400;
    color: var(--muted);
    white-space: nowrap;
    line-height: 1.1;
  }
  .nav-item.active .nav-badge {
    color: var(--accent);
    opacity: 0.85;
  }
</style>
