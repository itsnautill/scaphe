<script lang="ts">
  import { app } from '$lib/state.svelte';
  import ClassPanel from './ClassPanel.svelte';
  import TaskPanel from './TaskPanel.svelte';
  import SubjectPanel from './SubjectPanel.svelte';
</script>

{#if app.panel}
  <aside class="side-panel" aria-label="Details panel">
    {#if app.panel.type === 'class'}
      <ClassPanel occurrenceKey={app.panel.occurrenceKey} />
    {:else if app.panel.type === 'task'}
      <TaskPanel taskId={app.panel.taskId} />
    {:else if app.panel.type === 'subject'}
      <SubjectPanel subjectId={app.panel.subjectId} />
    {/if}
  </aside>
{/if}
