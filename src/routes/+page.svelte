<script lang="ts">
  import { onMount } from 'svelte';
  import type { Component } from 'svelte';
  import '../app.css';
  import { app } from '$lib/state.svelte';
  import type { ViewName } from '$lib/types';
  import Sidebar from '$lib/components/Sidebar.svelte';
  import WeekView from '$lib/components/WeekView.svelte';
  import SidePanel from '$lib/components/SidePanel.svelte';
  import Toasts from '$lib/components/Toasts.svelte';
  import PrintSheet from '$lib/components/PrintSheet.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import HelpTip from '$lib/components/HelpTip.svelte';
  import TextContextMenu from '$lib/components/TextContextMenu.svelte';
  import DropdownLayer from '$lib/components/DropdownLayer.svelte';
  import TooltipLayer from '$lib/components/TooltipLayer.svelte';

  type ViewLoader = () => Promise<{ default: Component<any> }>;
  type SecondaryView = Exclude<ViewName, 'week'>;

  // Week is the default screen and ships in the initial bundle. Secondary
  // views, setup and dialogs are split into their own chunks and loaded when
  // first needed (and prefetched once the app is interactive).
  const VIEW_LOADERS: Record<SecondaryView, ViewLoader> = {
    today: () => import('$lib/components/TodayView.svelte'),
    tasks: () => import('$lib/components/TasksView.svelte'),
    focus: () => import('$lib/components/FocusView.svelte'),
    settings: () => import('$lib/components/SettingsView.svelte')
  };

  let ActiveView = $state<Component<any> | null>(null);
  let loadedView = $state('');
  let loadToken = 0;
  let SetupWizardComp = $state<Component<any> | null>(null);
  let prefetchScheduled = false;

  onMount(() => {
    void app.init();
  });

  // Load the view the saved UI asks for; the static boot layer stays over the
  // window until the shell and that view are rendered, so nothing flashes.
  $effect(() => {
    const ready = app.ready;
    const view = app.view;
    if (!ready) {
      ActiveView = null;
      loadedView = '';
      return;
    }
    if (view === 'week') {
      ActiveView = WeekView as unknown as Component<any>;
      loadedView = 'week';
      return;
    }
    if (loadedView === view && ActiveView) return;
    const token = ++loadToken;
    void VIEW_LOADERS[view]()
      .then((mod) => {
        if (token !== loadToken) return;
        ActiveView = mod.default;
        loadedView = view;
      })
      .catch((err) => {
        console.error('Could not load view:', err);
        if (token === loadToken) loadedView = view;
      });
  });

  $effect(() => {
    if (app.ready && !app.data.setupComplete && !SetupWizardComp) {
      void import('$lib/components/SetupWizard.svelte')
        .then((mod) => { SetupWizardComp = mod.default; })
        .catch((err) => { console.error('Could not load setup:', err); });
    }
  });

  const shellReady = $derived(
    app.ready && (app.data.setupComplete ? loadedView === app.view && !!ActiveView : !!SetupWizardComp)
  );

  $effect(() => {
    if (shellReady) document.getElementById('boot-screen')?.remove();
  });

  function prefetchSecondary(): void {
    // Only after the app is interactive, so startup work stays minimal.
    for (const load of Object.values(VIEW_LOADERS)) void load().catch(() => undefined);
    void import('$lib/components/SearchPalette.svelte').catch(() => undefined);
    void import('$lib/components/ContextMenu.svelte').catch(() => undefined);
    void import('$lib/components/ScopeDialog.svelte').catch(() => undefined);
    void import('$lib/components/QuickAddModal.svelte').catch(() => undefined);
    void import('$lib/components/SwapDialog.svelte').catch(() => undefined);
    void import('$lib/components/Modal.svelte').catch(() => undefined);
    void import('$lib/components/PackDialog.svelte').catch(() => undefined);
    void import('$lib/components/ImportModal.svelte').catch(() => undefined);
    void import('$lib/components/BackupsModal.svelte').catch(() => undefined);
    void import('$lib/components/MotivationEditor.svelte').catch(() => undefined);
  }

  $effect(() => {
    if (!app.ready || prefetchScheduled) return;
    prefetchScheduled = true;
    setTimeout(prefetchSecondary, 2500);
  });

  // Autosave when any change bumps the revision.
  $effect(() => {
    if (app.ready) {
      void app.data.revision;
      app.scheduleSave();
    }
  });

  // Theme, transparency and motion follow preferences and Windows.
  $effect(() => {
    if (app.ready) void app.applyTheme();
  });

  // Remember navigation, selected date, open panel and Settings tab so a
  // recreated WebView returns to exactly the same place.
  $effect(() => {
    if (!app.ready) return;
    void app.view;
    void app.previousView;
    void app.timetableView;
    void app.selectedDate;
    void app.settingsTab;
    void app.panel;
    app.persistUi();
  });

  const shortcuts: { keys: string[]; label: string }[] = [
    { keys: ['Ctrl', 'K'], label: 'Search classes, tasks and exams' },
    { keys: ['Ctrl', 'Z'], label: 'Undo the last change' },
    { keys: ['Ctrl', 'Y'], label: 'Redo' },
    { keys: ['Ctrl', 'S'], label: 'Save now' },
    { keys: ['Ctrl', 'P'], label: 'Print the current week' },
    { keys: ['Ctrl', 'Shift', 'Space'], label: 'Quick add task from any app (global hotkey)' },
    { keys: ['Enter'], label: 'Open the selected class, or add a class on an empty cell' },
    { keys: ['Arrows'], label: 'Move the active cell in the timetable' },
    { keys: ['Shift', 'Click'], label: 'Add a cell to the selection' },
    { keys: ['Ctrl', 'C'], label: 'Copy selected classes' },
    { keys: ['Ctrl', 'V'], label: 'Paste classes at the active cell' },
    { keys: ['Ctrl', 'D'], label: 'Duplicate selected classes one week later' },
    { keys: ['Delete'], label: 'Delete selected classes' },
    { keys: ['Esc'], label: 'Close the panel, menu or dialog, or clear the selection' },
    { keys: ['Space'], label: 'Start or pause the focus timer (on the Focus screen)' }
  ];

  function onKeydown(e: KeyboardEvent) {
    if (!app.ready) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = (e.key || '').toLowerCase();
    const target = e.target as HTMLElement | null;
    const editable = !!target?.closest('input, textarea, select, [contenteditable="true"]');

    if (mod && key === 's') {
      e.preventDefault();
      void app.saveNow();
      return;
    }
    if (!app.data.setupComplete) return;
    if (mod && key === 'k') {
      e.preventDefault();
      if (app.searchOpen) app.closeSearch(); else app.openSearch();
      return;
    }
    if (key === 'escape' && app.searchOpen) {
      e.preventDefault();
      app.closeSearch();
      return;
    }
    if (e.key === 'Escape') {
      if (!app.overlayOpen && app.panel) {
        e.preventDefault();
        app.closePanel();
      }
      return;
    }
    if (app.overlayOpen) return;
    if (editable) return;
    if (mod && key === 'p') {
      e.preventDefault();
      window.print();
      return;
    }
    if (mod && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) app.redo(); else app.undo();
      return;
    }
    if (mod && key === 'y') {
      e.preventDefault();
      app.redo();
      return;
    }
    if (mod && e.shiftKey && (e.code === 'Space' || e.key === ' ')) {
      e.preventDefault();
      app.openQuickAdd('task');
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if app.ready}
  {#if !app.data.setupComplete}
    {#if SetupWizardComp}
      <SetupWizardComp />
    {/if}
  {:else}
    <div
      class="app-shell"
      class:overlay-open={app.overlayOpen}
      class:focus-active={app.view === 'focus' && app.data.timer.status !== 'idle'}
    >
      <Sidebar />
      <main class="app-main">
        <div class="content" class:focus-content={app.view === 'focus'}>
          {#if ActiveView}
            <ActiveView />
          {/if}
        </div>
      </main>
      <SidePanel />
    </div>

    {#if app.searchOpen}
      {#await import('$lib/components/SearchPalette.svelte') then { default: SearchPalette }}
        <SearchPalette />
      {/await}
    {/if}
    {#if app.contextMenu}
      {#await import('$lib/components/ContextMenu.svelte') then { default: ContextMenu }}
        <ContextMenu />
      {/await}
    {/if}
    {#if app.scopePrompt}
      {#await import('$lib/components/ScopeDialog.svelte') then { default: ScopeDialog }}
        <ScopeDialog />
      {/await}
    {/if}
    {#if app.quickAdd}
      {#await import('$lib/components/QuickAddModal.svelte') then { default: QuickAddModal }}
        <QuickAddModal />
      {/await}
    {/if}
    {#if app.swapFor}
      {#await import('$lib/components/SwapDialog.svelte') then { default: SwapDialog }}
        <SwapDialog />
      {/await}
    {/if}

    {#if app.modal === 'pack'}
      {#await import('$lib/components/PackDialog.svelte') then { default: PackDialog }}
        <PackDialog />
      {/await}
    {:else if app.modal === 'backup'}
      {#await import('$lib/components/BackupsModal.svelte') then { default: BackupsModal }}
        <BackupsModal />
      {/await}
    {:else if app.modal === 'import'}
      {#await import('$lib/components/ImportModal.svelte') then { default: ImportModal }}
        <ImportModal />
      {/await}
    {:else if app.modal === 'aiImport'}
      {#await import('$lib/components/AiImportModal.svelte') then { default: AiImportModal }}
        <AiImportModal />
      {/await}
    {:else if app.modal === 'motivation'}
      {#await import('$lib/components/Modal.svelte') then { default: Modal }}
        {#await import('$lib/components/MotivationEditor.svelte') then { default: MotivationEditor }}
          <Modal
            title="Motivational lines"
            subtitle="Short, calm lines shown on the Focus screen. They change every few minutes."
            size="normal"
            onclose={() => app.closeModal()}
          >
            <MotivationEditor />
            <div class="dialog-foot embedded">
              <span class="grow"></span>
              <button class="btn sm primary" onclick={() => app.closeModal()}><Icon name="check" size={18} /> Done</button>
            </div>
          </Modal>
        {/await}
      {/await}
    {:else if app.modal === 'shortcuts'}
      {#await import('$lib/components/Modal.svelte') then { default: Modal }}
        <Modal title="Keyboard shortcuts" subtitle="Scaphe works well without a mouse." size="normal" onclose={() => app.closeModal()}>
          <div class="shortcut-list">
            {#each shortcuts as row (row.label)}
              <div class="shortcut-row">
                <span class="shortcut-keys">{#each row.keys as k, i (i)}{#if i > 0}<span class="plus">+</span>{/if}<span class="kbd">{k}</span>{/each}</span>
                <span class="shortcut-label">{row.label}</span>
              </div>
            {/each}
          </div>
          <div class="dialog-foot embedded">
            <span class="grow"></span>
            <HelpTip text="Shortcuts with Ctrl work with Command on a Mac keyboard." />
            <button class="btn sm primary" onclick={() => app.closeModal()}>Close</button>
          </div>
        </Modal>
      {/await}
    {/if}
  {/if}
{/if}

<Toasts />
<PrintSheet />
<TextContextMenu />
<DropdownLayer />
<TooltipLayer />

<style>
  .content.focus-content {
    background: var(--surface);
  }
  .shortcut-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .shortcut-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    background: var(--card);
    border: 1px solid transparent;
  }
  .shortcut-keys {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex: 0 0 auto;
  }
  .plus {
    font-size: 12px;
    color: var(--muted);
  }
  .shortcut-label {
    font-size: 13px;
    color: var(--sub);
    line-height: 1.4;
  }
  .dialog-foot.embedded {
    margin: 14px -20px -18px;
    padding: 12px 20px 16px;
  }
  .dialog-foot.embedded .grow {
    flex: 1 1 auto;
  }
</style>
