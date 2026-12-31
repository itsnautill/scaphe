<script lang="ts">
  import { tick } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { fmtShortDate, todayISO, weekdayOf } from '$lib/date';
  import { getPeriodsForDate } from '$lib/timetable';
  import type { Priority } from '$lib/types';
  import { t } from '$lib/i18n';
  import Modal from './Modal.svelte';
  import Icon from './Icon.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);
  const q = app.quickAdd!;
  const mode = q.mode;
  const today = todayISO();

  let title = $state('');
  let subjectId = $state(app.data.subjects[0]?.id ?? '');
  let dueDate = $state(today);
  let dueTime = $state('17:00');
  let priority = $state<Priority>('medium');
  let estimate = $state(25);
  let error = $state('');
  let titleInput: HTMLInputElement | undefined = $state();

  $effect(() => {
    void tick().then(() => titleInput?.focus());
  });

  let targetDate = $derived(q.date ?? app.selectedDate);
  let periods = $derived(getPeriodsForDate(app.data, targetDate));
  let period = $derived(q.periodIndex !== undefined ? periods[q.periodIndex] : undefined);
  let extra = mode === 'extra';

  function addTask() {
    if (!title.trim()) { error = tr('Type what you need to do.'); return; }
    app.addTask({
      title, subjectId, dueDate: dueDate || today, dueTime: dueTime || '17:00', priority,
      estimateMinutes: Math.max(5, Math.round(Number(estimate) || 25))
    });
    app.closeQuickAdd();
  }

  function addClass() {
    if (!subjectId) { error = tr('Pick a subject first.'); return; }
    if (q.periodIndex === undefined) { error = tr('Pick a period cell in the timetable.'); return; }
    const ok = extra ? app.addExtraAt(subjectId, targetDate, q.periodIndex, q.span ?? 1) : app.addClassAt(subjectId, targetDate, q.periodIndex, q.span ?? 1);
    if (!ok) { error = tr('That cell cannot take a class.'); return; }
    app.closeQuickAdd();
    app.notify(extra ? tr('Extra class added for this date.') : tr('Class added.'));
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (mode === 'task') addTask(); else addClass();
  }
</script>

<Modal
  title={mode === 'task' ? tr('Quick add task') : extra ? tr('Add extra class') : tr('Add class')}
  subtitle={mode === 'task' ? tr('Press Enter to add it. You can fill in subtasks and notes later.') : `${fmtShortDate(targetDate)} · ${tr('period')} ${(q.periodIndex ?? 0) + 1}${period ? ' · ' + period.start + '–' + period.end : ''}`}
  size="narrow"
  onclose={() => app.closeQuickAdd()}
>
  <form class="stack" onsubmit={submit}>
    {#if mode === 'task'}
      <div class="field">
        <label for="qam-title">{tr('What needs to be done?')}</label>
        <input id="qam-title" bind:this={titleInput} class="input" bind:value={title} maxlength="160" placeholder={tr('e.g. Finish math worksheet')} autocomplete="off" />
      </div>
      <div class="grid-2">
        <div class="field">
          <label for="qam-subject">{tr('Subject')}</label>
          <select id="qam-subject" class="select" bind:value={subjectId}>
            <option value="">{tr('No subject')}</option>
            {#each app.data.subjects as subject (subject.id)}
              <option value={subject.id}>{subject.name}</option>
            {/each}
          </select>
        </div>
        <div class="field">
          <label for="qam-priority">{tr('Priority')}</label>
          <select id="qam-priority" class="select" bind:value={priority}>
            <option value="low">{tr('Low')}</option>
            <option value="medium">{tr('Medium')}</option>
            <option value="high">{tr('High')}</option>
          </select>
        </div>
      </div>
      <div class="grid-3">
        <div class="field">
          <label for="qam-date">{tr('Due date')}</label>
          <input id="qam-date" class="input" type="date" bind:value={dueDate} />
        </div>
        <div class="field">
          <label for="qam-time">{tr('Due time')}</label>
          <input id="qam-time" class="input" type="time" bind:value={dueTime} />
        </div>
        <div class="field">
          <label for="qam-est">{tr('Minutes')}</label>
          <input id="qam-est" class="input" type="number" min="5" max="600" step="5" bind:value={estimate} />
        </div>
      </div>
      {#if error}<div class="error-text" role="alert">{error}</div>{/if}
    {:else}
      <div class="field">
        <label for="qam-class-subject">{tr('Subject')}</label>
        {#if app.data.subjects.length === 0}
          <div class="hint">{tr('No subjects yet. Add one in Settings → Subjects first.')}</div>
        {:else}
          <select id="qam-class-subject" class="select" bind:value={subjectId}>
            {#each app.data.subjects as subject (subject.id)}
              <option value={subject.id}>{subject.name} {subject.teacher ? '· ' + subject.teacher : ''}</option>
            {/each}
          </select>
        {/if}
      </div>
      <div class="hint class-target">
        <Icon name={extra ? 'calendar-clock' : 'repeat'} size={18} />
        {#if extra}
          {tr('This adds one extra class on {date}. It does not repeat.', { date: fmtShortDate(targetDate) })}
        {:else}
          {tr('This adds a weekly class every {day}. You can limit it to week A or B later in the class panel.', { day: tr(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][weekdayOf(targetDate) - 1]) })}
        {/if}
      </div>
      {#if error}<div class="error-text" role="alert">{error}</div>{/if}
    {/if}

    <div class="dialog-foot embedded">
      <button type="button" class="btn sm ghost" onclick={() => app.closeQuickAdd()}>{tr('Cancel')}</button>
      <button type="submit" class="btn sm primary" disabled={mode !== 'task' && app.data.subjects.length === 0}>
        <Icon name={mode === 'task' ? 'plus' : extra ? 'calendar-clock' : 'plus'} size={18} /> {mode === 'task' ? tr('Add task') : extra ? tr('Add extra class') : tr('Add class')}
      </button>
    </div>
  </form>
</Modal>

<style>
  .dialog-foot.embedded {
    margin: 4px -18px -16px;
    padding: 12px 18px 16px;
  }
  .class-target {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    padding: 9px 10px;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--line);
  }
</style>
