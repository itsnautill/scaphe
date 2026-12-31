<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { fmtDuration, fmtShortDate, relativeDay, todayISO, uid } from '$lib/date';
  import type { Priority, RepeatMode, Subtask } from '$lib/types';
  import { t } from '$lib/i18n';
  import Icon from './Icon.svelte';
  import HelpTip from './HelpTip.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  interface Props { taskId: string; }
  let { taskId }: Props = $props();

  let task = $derived(app.task(taskId));

  let title = $state('');
  let subjectId = $state('');
  let dueDate = $state(todayISO());
  let dueTime = $state('17:00');
  let priority = $state<Priority>('medium');
  let estimateMinutes = $state(25);
  let repeat = $state<RepeatMode>('none');
  let remind = $state<'global' | 'off' | string>('global');
  let notes = $state('');
  let subtasks = $state<Subtask[]>([]);
  let newSubtask = $state('');
  let error = $state('');
  let loadedFor = '';

  $effect(() => {
    if (task && loadedFor !== taskId) {
      loadedFor = taskId;
      title = task.title;
      subjectId = task.subjectId;
      dueDate = task.dueDate;
      dueTime = task.dueTime;
      priority = task.priority;
      estimateMinutes = task.estimateMinutes;
      repeat = task.repeat;
      remind = task.remindMinutes === null ? 'global' : task.remindMinutes < 0 ? 'off' : String(task.remindMinutes);
      notes = task.notes;
      subtasks = task.subtasks.map((s) => ({ ...s }));
      error = '';
    }
  });

  let suggestions = $derived(task && !task.done && !task.scheduledDate ? app.suggestionsForTask(taskId) : []);

  function remindMinutes(): number | null {
    if (remind === 'global') return null;
    if (remind === 'off') return -1;
    const n = Number(remind);
    return Number.isFinite(n) ? n : null;
  }

  function addSubtask() {
    const clean = newSubtask.trim();
    if (!clean) return;
    subtasks = [...subtasks, { id: uid('sub'), title: clean, done: false }];
    newSubtask = '';
  }

  function removeSubtask(id: string) {
    subtasks = subtasks.filter((s) => s.id !== id);
  }

  function save() {
    if (!title.trim()) { error = tr('Give the task a title first.'); return; }
    if (!dueDate) { error = tr('Pick a due date.'); return; }
    error = '';
    app.updateTask(taskId, {
      title: title.trim(), subjectId, dueDate, dueTime: dueTime || '17:00', priority,
      estimateMinutes: Math.max(5, Math.round(Number(estimateMinutes) || 25)), repeat,
      remindMinutes: remindMinutes(), notes, subtasks: subtasks.map((s) => ({ ...s, title: s.title.trim() || 'Step' }))
    });
    app.notify(tr('Task saved.'));
  }

  function focusTask() {
    app.setTimerTask(taskId);
    app.go('focus');
  }
</script>

{#if !task}
  <div class="side-panel-head">
    <div><h2>{tr('Task not found')}</h2><p class="hint">{tr('It may have been deleted.')}</p></div>
    <button class="btn icon ghost sm" onclick={() => app.closePanel()} aria-label={tr('Close panel')}><Icon name="x" size={18} /></button>
  </div>
  <div class="side-panel-body"><div class="empty"><Icon name="tasks" size={20} /><span>{tr('This task is no longer on your list.')}</span></div></div>
{:else}
  <div class="side-panel-head">
    <div class="panel-heading">
      <span class="section-title">{tr('Task')}</span>
      <h2>{task.done ? tr('Completed task') : tr('Edit task')}</h2>
      {#if task.done}
        <span class="chip ok"><Icon name="check" size={18} /> {tr('Done')}</span>
      {:else if task.scheduledDate && task.scheduledStart}
        <span class="chip accent"><Icon name="calendar-clock" size={18} /> {tr('Planned')} {relativeDay(task.scheduledDate, todayISO(), app.lang)} {task.scheduledStart}</span>
      {/if}
    </div>
    <button class="btn icon ghost sm" onclick={() => app.closePanel()} aria-label={tr('Close panel')} title={tr('Close panel (Esc)')}><Icon name="x" size={18} /></button>
  </div>

  <div class="side-panel-body">
    {#if task.done}
      <div class="done-banner">
        <Icon name="check-circle" size={18} />
        <span>{task.completedAt ? tr('Finished on {date}. You can reopen it if you need to.', { date: fmtShortDate(task.completedAt.slice(0, 10)) }) : tr('Finished. You can reopen it if you need to.')}</span>
        <button class="btn xs" onclick={() => app.toggleTaskDone(taskId)}>{tr('Reopen')}</button>
      </div>
    {/if}

    <div class="field">
      <label for="tp-title">{tr('Title')}</label>
      <input id="tp-title" class="input" bind:value={title} maxlength="160" placeholder={tr('What needs to be done?')} />
    </div>

    <div class="grid-2">
      <div class="field">
        <label for="tp-subject">{tr('Subject')}</label>
        <select id="tp-subject" class="select" bind:value={subjectId}>
          <option value="">{tr('No subject')}</option>
          {#each app.data.subjects as subject (subject.id)}
            <option value={subject.id}>{subject.name}</option>
          {/each}
        </select>
      </div>
      <div class="field">
        <label for="tp-priority">{tr('Priority')}</label>
        <select id="tp-priority" class="select" bind:value={priority}>
          <option value="low">{tr('Low')}</option>
          <option value="medium">{tr('Medium')}</option>
          <option value="high">{tr('High')}</option>
        </select>
      </div>
    </div>

    <div class="grid-2">
      <div class="field">
        <label for="tp-due-date">{tr('Due date')}</label>
        <input id="tp-due-date" class="input" type="date" bind:value={dueDate} />
      </div>
      <div class="field">
        <label for="tp-due-time">{tr('Due time')}</label>
        <input id="tp-due-time" class="input" type="time" bind:value={dueTime} />
      </div>
    </div>

    <div class="grid-2">
      <div class="field">
        <label for="tp-estimate">{tr('Estimate (minutes)')}</label>
        <input id="tp-estimate" class="input" type="number" min="5" max="600" step="5" bind:value={estimateMinutes} />
      </div>
      <div class="field">
        <label for="tp-repeat">{tr('Repeat')}</label>
        <select id="tp-repeat" class="select" bind:value={repeat}>
          <option value="none">{tr('Does not repeat')}</option>
          <option value="daily">{tr('Every day')}</option>
          <option value="weekdays">{tr('Every weekday (Mon–Fri)')}</option>
          <option value="weekly">{tr('Every week')}</option>
          <option value="monthly">{tr('Every month')}</option>
        </select>
      </div>
    </div>

    <div class="field">
      <div class="field-label-row">
        <label class="field-label" for="tp-remind">{tr('Task reminder')}</label>
        <HelpTip text={tr('Task reminders are quiet during quiet hours and when reminders are muted.')} />
      </div>
      <select id="tp-remind" class="select" bind:value={remind}>
        <option value="global">{tr('Use the global reminder ({n} min before)', { n: app.data.settings.reminderLeadMinutes })}</option>
        <option value="off">{tr('No reminder for this task')}</option>
        <option value="5">{tr('{n} minutes before', { n: 5 })}</option>
        <option value="10">{tr('{n} minutes before', { n: 10 })}</option>
        <option value="15">{tr('{n} minutes before', { n: 15 })}</option>
        <option value="30">{tr('{n} minutes before', { n: 30 })}</option>
        <option value="60">{tr('1 hour before')}</option>
      </select>
    </div>

    <hr class="divider" />

    <section class="stack tight">
      <div class="row between">
        <span class="section-title title-line">{tr('Plan on the timetable')}<HelpTip text={tr('Suggested free slots before the due date never overlap a class or another planned task. Drag the task onto the Week grid to pick any other free cell.')} /></span>
        {#if task.scheduledDate && task.scheduledStart && !task.done}
          <button class="btn xs ghost" onclick={() => app.unscheduleTask(taskId)}><Icon name="x" size={18} /> {tr('Unschedule')}</button>
        {/if}
      </div>
      {#if task.scheduledDate && task.scheduledStart}
        <div class="planned-box">
          <Icon name="calendar-clock" size={18} />
          <div>
            <div class="strong small">{relativeDay(task.scheduledDate, todayISO(), app.lang)}, {fmtShortDate(task.scheduledDate)} · {task.scheduledStart}</div>
            <div class="hint">{tr('{duration} planned. Drag it in Week view to move it, or unschedule it here.', { duration: fmtDuration(task.scheduledMinutes ?? task.estimateMinutes) })}</div>
          </div>
        </div>
      {:else if task.done}
        <p class="hint">{tr('This task is done. No need to plan it.')}</p>
      {:else}
        {#if suggestions.length === 0}
          <div class="hint no-slot"><Icon name="info" size={18} /> {tr('No free slot fits before the due date. Try a shorter estimate or a later due date.')}</div>
        {:else}
          <div class="slot-list">
            {#each suggestions as slot (slot.date + slot.start)}
              <div class="slot-row">
                <span class="slot-when"><strong>{relativeDay(slot.date, todayISO(), app.lang)}</strong> · {fmtShortDate(slot.date)}</span>
                <span class="slot-time">{slot.start}–{slot.end}</span>
                <span class="slot-len">{tr('{n} min', { n: slot.minutes })}</span>
                <button class="btn xs soft" onclick={() => app.scheduleTaskFromSuggestion(taskId, slot)}><Icon name="plus" size={18} /> {tr('Plan here')}</button>
              </div>
            {/each}
          </div>
        {/if}
      {/if}
    </section>

    <hr class="divider" />

    <section class="stack tight">
      <div class="row between">
        <span class="section-title">{tr('Subtasks')}</span>
        <span class="hint">{subtasks.filter((s) => s.done).length}/{subtasks.length} {tr('done')}</span>
      </div>
      {#if subtasks.length}
        <div class="subtask-list">
          {#each subtasks as sub (sub.id)}
            <div class="subtask-row" class:is-done={sub.done}>
              <input type="checkbox" bind:checked={sub.done} aria-label={tr('Mark {name} done', { name: sub.title })} />
              <input class="subtask-input" value={sub.title} oninput={(e) => (sub.title = e.currentTarget.value)} aria-label={tr('Subtask title')} />
              <button class="btn icon xs ghost" onclick={() => removeSubtask(sub.id)} aria-label={tr('Remove subtask {name}', { name: sub.title })} title={tr('Remove subtask')}><Icon name="x" size={18} /></button>
            </div>
          {/each}
        </div>
      {/if}
      <div class="input-group">
        <input class="input sm" placeholder={tr('Add a small step…')} bind:value={newSubtask} onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addSubtask(); } }} aria-label={tr('New subtask')} />
        <button class="btn sm" onclick={addSubtask} disabled={!newSubtask.trim()}><Icon name="plus" size={18} /> {tr('Add')}</button>
      </div>
    </section>

    <hr class="divider" />

    <div class="field">
      <label for="tp-notes">{tr('Notes')}</label>
      <textarea id="tp-notes" class="textarea" rows="3" bind:value={notes} placeholder={tr('Page numbers, questions to ask, links…')}></textarea>
    </div>

    {#if task.spentMinutes > 0}
      <div class="hint"><Icon name="focus" size={18} /> {tr('Focus time recorded:')} <strong>{fmtDuration(task.spentMinutes)}</strong></div>
    {/if}
    {#if error}<div class="error-text" role="alert">{error}</div>{/if}
  </div>

  <div class="side-panel-foot">
    <button class="btn sm danger" onclick={() => app.deleteTask(taskId)} title={tr('Delete task')}><Icon name="trash" size={18} /> {tr('Delete')}</button>
    {#if !task.done}
      <button class="btn sm ghost" onclick={focusTask} title={tr('Link this task to the focus timer')}><Icon name="focus" size={18} /> {tr('Focus')}</button>
      <button class="btn sm ghost" onclick={() => app.toggleTaskDone(taskId)} title={tr('Mark as done')}><Icon name="check" size={18} /> {tr('Done')}</button>
    {/if}
    <span class="grow"></span>
    <button class="btn sm primary" onclick={save}><Icon name="check" size={18} /> {tr('Save changes')}</button>
  </div>
{/if}

<style>
  .panel-heading {
    display: flex;
    flex-direction: column;
    gap: 3px;
    align-items: flex-start;
    min-width: 0;
  }
  .panel-heading h2 {
    font-size: 18px;
    font-weight: 700;
    line-height: 1.2;
  }
  .panel-heading .chip {
    margin-top: 1px;
  }
  .done-banner {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    padding: 8px 10px;
    border-radius: var(--radius);
    background: var(--ok-soft);
    color: var(--ok);
    font-size: 12px;
  }
  .done-banner span {
    flex: 1 1 160px;
  }
  .field-label-row,
  .title-line {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .planned-box {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 9px 10px;
    border-radius: var(--radius);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .planned-box .hint {
    color: inherit;
    opacity: 0.82;
  }
  .no-slot {
    display: flex;
    align-items: flex-start;
    gap: 5px;
    padding: 8px 9px;
    border-radius: var(--radius);
    background: var(--warn-soft);
    color: var(--warn);
  }
  .slot-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .slot-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 6px;
    padding: 6px 8px;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--line);
    font-size: 12px;
  }
  .slot-when {
    flex: 1 1 100%;
    color: var(--ink-2);
  }
  .slot-when strong {
    color: var(--ink);
  }
  .slot-time {
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .slot-len {
    color: var(--ink-3);
    margin-right: auto;
  }
  .subtask-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .subtask-row {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 3px 4px 3px 7px;
    border-radius: var(--radius-sm);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .subtask-input {
    flex: 1 1 auto;
    min-width: 0;
    border: 0;
    outline: 0;
    background: transparent;
    padding: 3px 2px;
    font-size: 12.5px;
    color: var(--ink);
  }
  .subtask-row.is-done .subtask-input {
    text-decoration: line-through;
    color: var(--ink-3);
  }
  .side-panel-foot .grow {
    flex: 1 1 auto;
  }
</style>
