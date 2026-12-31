<script lang="ts">
  import { app } from '$lib/state.svelte';
  import Icon from './Icon.svelte';
  import SubjectEditor from './SubjectEditor.svelte';

  interface Props { subjectId?: string; }
  let { subjectId }: Props = $props();

  let subject = $derived(subjectId ? app.subject(subjectId) : undefined);
</script>

<div class="side-panel-head">
  <div class="stack tight">
    <span class="section-title">Subject</span>
    <h2>{subjectId ? 'Edit subject' : 'New subject'}</h2>
    {#if subject}
      <span class="hint">{subject.name} · used by {app.data.slots.filter((s) => s.subjectId === subjectId).length} weekly classes</span>
    {/if}
  </div>
  <button class="btn icon ghost sm" onclick={() => app.closePanel()} aria-label="Close panel" title="Close panel (Esc)"><Icon name="x" size={18} /></button>
</div>
<div class="side-panel-body">
  {#if subjectId && !subject}
    <div class="empty"><Icon name="book" size={20} /><span>This subject was deleted.</span><button class="btn sm" onclick={() => app.closePanel()}>Close</button></div>
  {:else}
    <SubjectEditor {subjectId} />
  {/if}
</div>
