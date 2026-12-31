<script lang="ts">
  import { app } from '$lib/state.svelte';
  import Icon from './Icon.svelte';

  function runAction() {
    const action = app.toast?.action;
    app.dismissToast();
    action?.();
  }
</script>

{#if app.toast}
  {#key app.toast.id}
    <div class="toast" role="status" aria-live="polite">
      <span>{app.toast.text}</span>
      {#if app.toast.actionLabel && app.toast.action}
        <button class="toast-action" onclick={runAction}>{app.toast.actionLabel}</button>
      {/if}
      <button class="toast-x" onclick={() => app.dismissToast()} aria-label="Dismiss message"><Icon name="x" size={18} /></button>
    </div>
  {/key}
{/if}

<style>
  .toast-action {
    font-weight: 700;
    color: var(--accent-2);
    padding: 2px 5px;
    border-radius: 4px;
    white-space: nowrap;
  }
</style>
