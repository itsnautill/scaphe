<script lang="ts">
  import { tick } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { fmtDuration, relativeDay, todayISO } from '$lib/date';
  import { isTaskOverdue, taskDueLabel } from '$lib/timetable';
  import { subjectColor } from '$lib/colors';
  import { t } from '$lib/i18n';
  import type { Priority, Task } from '$lib/types';
  import Icon from './Icon.svelte';
  import HelpTip from './HelpTip.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  let title = $state('');
  let quickSubject = $state('');
  let quickDue = $state(todayISO());
  let quickPriority = $state<Priority>('medium');
  let mode = $state<'open' | 'done'>('open');
  let filterSubject = $state('');
  let dragId = $state<string | null>(null);
  let titleInput: HTMLInputElement | undefined = $state();

  interface Group { key: string; label: string; tone: string; tasks: Task[]; }

  let groups = $derived.by<Group[]>(() => {
    const today = todayISO();
    const base = app.data.tasks.filter((t) => (mode === 'done' ? t.done : !t.done) && (!filterSubject || t.subjectId === filterSubject));
    if (mode === 'done') {
      const done = base.slice().sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? '') || b.dueDate.localeCompare(a.dueDate));
      return done.length ? [{ key: 'done', label: 'Completed', tone: 'muted', tasks: done }] : [];
    }
    const overdue = base.filter((t) => isTaskOverdue(t, app.now)).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.dueTime.localeCompare(b.dueTime));
    const todayTasks = base.filter((t) => t.dueDate === today && !isTaskOverdue(t, app.now)).sort((a, b) => a.dueTime.localeCompare(b.dueTime));
    const upcoming = base.filter((t) => t.dueDate > today).sort((a, b) => (a.dueDate + a.dueTime).localeCompare(b.dueDate + b.dueTime));
    const out: Group[] = [];
    if (overdue.length) out.push({ key: 'overdue', label: 'Overdue', tone: 'danger', tasks: overdue });
    if (todayTasks.length) out.push({ key: 'today', label: 'Due today', tone: 'muted', tasks: todayTasks });
    if (upcoming.length) out.push({ key: 'upcoming', label: 'Upcoming', tone: 'muted', tasks: upcoming });
    return out;
  });

  let counts = $derived.by(() => {
    const now = app.now;
    const today = todayISO();
    const open = app.data.tasks.filter((t) => !t.done);
    return {
      open: open.length,
      overdue: open.filter((t) => isTaskOverdue(t, now)).length,
      today: open.filter((t) => t.dueDate === today && !isTaskOverdue(t, now)).length,
      done: app.data.tasks.filter((t) => t.done).length
    };
  });

  function addQuick() {
    if (!title.trim()) return;
    const id = app.addTask({
      title, subjectId: quickSubject || app.data.subjects[0]?.id || '', dueDate: quickDue || todayISO(), dueTime: '17:00',
      priority: quickPriority, estimateMinutes: 25
    });
    title = '';
    if (mode === 'done') mode = 'open';
    void tick().then(() => titleInput?.focus());
    return id;
  }

  function onQuickSubmit(e: SubmitEvent) {
    e.preventDefault();
    addQuick();
  }

  function onDragStart(e: DragEvent, task: Task) {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData('application/x-scaphe-task', task.id);
    e.dataTransfer.setData('text/plain', task.id);
    e.dataTransfer.effectAllowed = 'copy';
    dragId = task.id;
  }

  function focusTask(task: Task) {
    app.setTimerTask(task.id);
    if (app.data.timer.status === 'idle') {
      const preferred = app.data.timer.phase === 'focus' ? app.currentPreset() : null;
      if (!preferred) app.setTimerPreset(app.data.timerPresets[0].id);
    }
    app.go('focus');
  }

  function priorityLabel(p: Priority): string {
    return tr(p === 'high' ? 'High' : p === 'low' ? 'Low' : 'Medium');
  }

  function diffDaysLocal(a: string, b: string): number {
    const da = new Date(a + 'T00:00:00').getTime();
    const db = new Date(b + 'T00:00:00').getTime();
    return Math.round((da - db) / 86400000);
  }

  function dueClass(task: Task): string {
    if (task.done) return 'done';
    if (isTaskOverdue(task, app.now)) return 'overdue';
    const diff = diffDaysLocal(task.dueDate, todayISO());
    if (task.dueDate === todayISO()) return 'today';
    if (diff <= 1) return 'soon';
    return 'later';
  }

  function subProgress(task: Task): string {
    const total = task.subtasks.length;
    const done = task.subtasks.filter((s) => s.done).length;
    return `${done}/${total}`;
  }
</script>

<div class="tasks-view">
  <header class="tasks-head">
    <h1>{tr('Tasks')}</h1>
  </header>

  <div class="tasks-scroll">
    <div class="tasks-col">
      <form class="add-row" onsubmit={onQuickSubmit} aria-label={tr('Add a task')}>
        <label class="add-field add-title">
          <span>{tr('Task')}</span>
          <input bind:this={titleInput} class="input" placeholder={tr('Type and press Enter')} aria-label={tr('New task title')} bind:value={title} maxlength="160" autocomplete="off" />
        </label>
        <label class="add-field add-subject">
          <span>{tr('Subject')}</span>
          <select class="select" bind:value={quickSubject} aria-label={tr('Subject for the new task')}>
            <option value="">{tr('No subject')}</option>
            {#each app.data.subjects as subject (subject.id)}
              <option value={subject.id}>{subject.name}</option>
            {/each}
          </select>
        </label>
        <label class="add-field add-due">
          <span>{tr('Due')}</span>
          <input class="input" type="date" bind:value={quickDue} aria-label={tr('Due date for the new task')} />
        </label>
        <label class="add-field add-priority">
          <span>{tr('Priority')}</span>
          <select class="select" bind:value={quickPriority} aria-label={tr('Priority for the new task')}>
            <option value="low">{tr('Low')}</option>
            <option value="medium">{tr('Medium')}</option>
            <option value="high">{tr('High')}</option>
          </select>
        </label>
        <button class="btn primary add-btn" type="submit" disabled={!title.trim()} title={tr('Add task')}>
          <Icon name="plus" size={18} /> {tr('Add')}
        </button>
      </form>

      <div class="tasks-bar">
        <div class="tabs" role="tablist" aria-label={tr('Task status')}>
          <button class="tab" class:active={mode === 'open'} role="tab" aria-selected={mode === 'open'} onclick={() => (mode = 'open')}>{tr('Open')} <span class="tab-count">{counts.open}</span></button>
          <button class="tab" class:active={mode === 'done'} role="tab" aria-selected={mode === 'done'} onclick={() => (mode = 'done')}>{tr('Done')} <span class="tab-count">{counts.done}</span></button>
        </div>
        <HelpTip text={tr('Drag a task onto a free cell in Week view, or open a task to see free slots.')} />
        {#if mode === 'open' && (counts.overdue > 0 || counts.today > 0)}
          <span class="due-summary">
            {#if counts.overdue > 0}{tr('{n} overdue', { n: counts.overdue })}{/if}{#if counts.overdue > 0 && counts.today > 0} · {/if}{#if counts.today > 0}{tr('{n} due today', { n: counts.today })}{/if}
          </span>
        {/if}
        <span class="grow"></span>
        {#if app.data.subjects.length > 0}
          <select class="select sm filter-select" bind:value={filterSubject} aria-label={tr('Filter tasks by subject')}>
            <option value="">{tr('All subjects')}</option>
            {#each app.data.subjects as subject (subject.id)}
              <option value={subject.id}>{subject.name}</option>
            {/each}
          </select>
        {/if}
      </div>

      <div class="tasks-body">
        {#if groups.length === 0}
          {#if mode === 'done'}
            <div class="task-empty">
              <strong>{tr('No completed tasks yet')}</strong>
              <p>{tr('Finished tasks will collect here.')}</p>
            </div>
          {:else if counts.open === 0}
            <div class="task-empty all-done">
              <h2>{tr('All done')}</h2>
              <p>{counts.done === 0 ? tr('Your task list is empty. Add one above to get started.') : tr('{n} tasks finished. New ones can be planned from the Week page.', { n: counts.done })}</p>
              <button class="btn" onclick={() => (mode = 'done')}>{tr('View done')}</button>
            </div>
          {:else}
            <div class="task-empty">
              <strong>{tr('No tasks match this filter')}</strong>
              <p>{tr('Your open tasks are hidden by the subject filter.')}</p>
              <button class="btn" onclick={() => { filterSubject = ''; }}>{tr('Clear filter')}</button>
            </div>
          {/if}
        {:else}
          {#each groups as group (group.key)}
            <section class="task-group">
              <div class="group-head">
                <span class="group-title" class:overdue={group.tone === 'danger'}>{tr(group.label)}</span>
                <span class="group-count">{group.tasks.length}</span>
              </div>
              <div class="task-list">
                {#each group.tasks as task (task.id)}
                  {@const subject = app.subject(task.subjectId)}
                  {@const overdue = isTaskOverdue(task, app.now)}
                  <article
                    class="task-card"
                    class:done={task.done}
                    class:overdue={overdue}
                    class:dragging={dragId === task.id}
                    draggable="true"
                    ondragstart={(e) => onDragStart(e, task)}
                    ondragend={() => (dragId = null)}
                    onclick={() => app.openTask(task.id)}
                    onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); app.openTask(task.id); } }}
                    role="button"
                    tabindex="0"
                    aria-label={`${task.title}${overdue ? ', overdue' : ''}`}
                    title={tr('Click to edit. Drag onto a free cell in Week view to plan it.')}
                  >
                    <span class="drag-handle" aria-hidden="true"><Icon name="move" size={18} /></span>
                    <button
                      class="task-check"
                      class:checked={task.done}
                      onclick={(e) => { e.stopPropagation(); app.toggleTaskDone(task.id); }}
                      title={task.done ? tr('Reopen task') : tr('Mark as done')}
                      aria-label={task.done ? tr('Reopen task') : tr('Mark as done')}
                      aria-pressed={task.done}
                    >
                      {#if task.done}<Icon name="check" size={18} strokeWidth={2.4} />{/if}
                    </button>
                    <div class="task-main">
                      <div class="task-title-row">
                        <span class="task-title">{task.title}</span>
                        {#if task.repeat !== 'none'}<span class="icon-chip" title={`Repeats ${task.repeat}`}><Icon name="repeat" size={18} /></span>{/if}
                        {#if task.notes}<span class="icon-chip" title="Has notes"><Icon name="edit" size={18} /></span>{/if}
                      </div>
                      <div class="task-meta">
                        {#if subject}
                          <span class="subject-chip" style={`--sc: ${subjectColor(subject.color)};`}>{subject.shortName}</span>
                        {/if}
                        <span class="due {dueClass(task)}" title={`${tr('Due')} ${task.dueDate}, ${task.dueTime}`}>
                          {#if dueClass(task) === 'overdue'}<Icon name="alert-circle" size={18} />{/if}{taskDueLabel(task, todayISO(), app.lang)}
                        </span>
                        <span class="meta-chip priority-{task.priority}" title={`${priorityLabel(task.priority)} · ${tr('Priority')}`}>{priorityLabel(task.priority)}</span>
                        <span class="meta-chip" title={tr('Estimate')}><Icon name="clock" size={18} /> {fmtDuration(task.estimateMinutes)}</span>
                        {#if task.subtasks.length}
                          <span class="meta-chip" title={tr('Subtasks done')}><Icon name="tasks" size={18} /> {subProgress(task)}</span>
                        {/if}
                        {#if task.spentMinutes > 0}
                          <span class="meta-chip" title={tr('Focus time recorded')}><Icon name="focus" size={18} /> {fmtDuration(task.spentMinutes)}</span>
                        {/if}
                        {#if task.scheduledDate && task.scheduledStart}
                          <span class="meta-chip planned" title={tr('Planned on the timetable')}><Icon name="calendar-clock" size={18} /> {relativeDay(task.scheduledDate, todayISO(), app.lang)} {task.scheduledStart}</span>
                        {/if}
                      </div>
                    </div>
                    <div class="task-actions">
                      {#if !task.done}
                        <button class="btn icon sm ghost" onclick={(e) => { e.stopPropagation(); focusTask(task); }} title={tr('Focus on this task')} aria-label={`${tr('Focus on this task')}: ${task.title}`}><Icon name="focus" size={18} /></button>
                      {/if}
                      <button class="btn icon sm ghost" onclick={(e) => { e.stopPropagation(); app.openTask(task.id); }} title={tr('Edit task')} aria-label={`${tr('Edit task')}: ${task.title}`}><Icon name="chevron-right" size={18} /></button>
                    </div>
                  </article>
                {/each}
              </div>
            </section>
          {/each}
        {/if}
      </div>
    </div>
  </div>
</div>

<style>
  .tasks-bar :global(.help-tip) {
    margin-left: 4px;
  }
  .tasks-view {
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .tasks-head {
    flex: 0 0 auto;
    width: 100%;
    max-width: 816px;
    margin: 0 auto;
    padding: 24px 28px 8px;
  }
  .tasks-head h1 {
    font-size: 24px;
    font-weight: 600;
    line-height: 1.2;
  }
  .tasks-scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 8px 28px 36px;
  }
  .tasks-col {
    width: 100%;
    max-width: 760px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .add-row {
    display: grid;
    grid-template-columns: minmax(150px, 1fr) 142px 142px 104px auto;
    gap: 8px;
    align-items: end;
    padding: 12px;
    border-radius: 12px;
    background: var(--card);
    border: 1px solid var(--line);
  }
  .add-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .add-field > span {
    font-size: 12px;
    color: var(--muted);
    font-weight: 400;
  }
  .add-btn {
    padding: 0 14px;
    min-height: 40px;
  }
  .tasks-bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    min-height: 44px;
    border-bottom: 1px solid var(--line);
    padding-bottom: 10px;
  }
  .tabs {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 40px;
    padding: 0 12px;
    border-radius: 8px;
    font-size: 14px;
    font-weight: 500;
    color: var(--muted);
  }
  .tab:hover {
    color: var(--text);
  }
  .tab.active {
    background: var(--accent-subtle);
    color: var(--accent);
    font-weight: 600;
  }
  .tab-count {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 12px;
    font-weight: 400;
    opacity: 0.85;
  }
  .due-summary {
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
  }
  .filter-select {
    width: 152px;
    min-height: 36px;
  }
  .tasks-body {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding-bottom: 8px;
  }
  .task-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .group-head {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 2px;
  }
  .group-title {
    font-size: 12px;
    font-weight: 500;
    color: var(--muted);
  }
  .group-title.overdue {
    color: var(--text);
    font-weight: 600;
  }
  .group-count {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 12px;
    color: var(--muted);
  }
  .task-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .task-card {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 60px;
    padding: 8px 8px 8px 4px;
    border-radius: 8px;
    background: var(--card);
    border: 1px solid transparent;
    cursor: pointer;
    content-visibility: auto;
    contain-intrinsic-size: auto 62px;
    transition: opacity 150ms var(--ease), transform 150ms var(--ease);
  }
  .task-card:hover {
    border-color: var(--line-strong);
  }
  .task-card.overdue {
    padding-left: 7px;
    border-left: 3px solid var(--text);
  }
  .task-card.dragging {
    opacity: 0.45;
  }
  .task-card.done {
    opacity: 0.72;
  }
  .drag-handle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 36px;
    flex: 0 0 24px;
    color: var(--sub);
    opacity: 0.7;
    cursor: grab;
  }
  .task-check {
    width: 32px;
    height: 32px;
    flex: 0 0 32px;
    border-radius: 8px;
    border: 1.5px solid var(--line-strong);
    background: transparent;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--on-primary);
  }
  .task-check:hover {
    border-color: var(--text);
  }
  .task-check.checked {
    background: var(--primary);
    border-color: var(--primary);
    color: var(--on-primary);
  }
  .task-main {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding-left: 3px;
  }
  .task-title-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .task-title {
    font-size: 14px;
    font-weight: 500;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .task-card.done .task-title {
    text-decoration: line-through;
    color: var(--muted);
  }
  .icon-chip {
    display: inline-flex;
    align-items: center;
    color: var(--sub);
    flex: 0 0 auto;
  }
  .task-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px 10px;
    min-width: 0;
    font-size: 12px;
    color: var(--sub);
  }
  .due {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 12px;
    font-weight: 500;
    color: var(--sub);
    white-space: nowrap;
  }
  .due.overdue {
    color: var(--text);
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .due.today {
    color: var(--text);
    font-weight: 600;
  }
  .due.soon,
  .due.done {
    color: var(--sub);
  }
  .meta-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 12px;
    font-weight: 400;
    color: var(--sub);
    white-space: nowrap;
  }
  .meta-chip.priority-high {
    color: var(--text);
    font-weight: 600;
  }
  .meta-chip.priority-medium,
  .meta-chip.priority-low {
    color: var(--sub);
  }
  .meta-chip.planned {
    color: var(--text);
  }
  .task-actions {
    display: inline-flex;
    align-items: center;
    gap: 0;
    flex: 0 0 auto;
  }
  .task-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 8px;
    padding: 44px 16px 32px;
    color: var(--muted);
    border: 1px dashed var(--line-strong);
    border-radius: 12px;
  }
  .task-empty strong {
    font-size: 16px;
    font-weight: 600;
    color: var(--text);
  }
  .task-empty h2 {
    font-size: 20px;
    font-weight: 600;
    color: var(--text);
  }
  .task-empty p {
    font-size: 14px;
    max-width: 400px;
    margin: 0 0 8px;
  }
  .drag-hint {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 2px 0;
    font-size: 12px;
    color: var(--muted);
  }
  @media (max-width: 1060px) {
    .tasks-head {
      padding: 20px 24px 6px;
    }
    .tasks-scroll {
      padding-left: 24px;
      padding-right: 24px;
    }
    .add-row {
      grid-template-columns: minmax(140px, 1fr) 138px 140px 102px auto;
    }
  }
</style>
