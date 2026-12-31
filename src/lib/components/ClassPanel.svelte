<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { clamp, fmtShortDate, todayISO } from '$lib/date';
  import {
    classStateForDate, getPeriodsForDate, isHolidayOn, nextClassDateForSubject, taskDueLabel
  } from '$lib/timetable';
  import { isTauri } from '$lib/platform';
  import { subjectColor } from '$lib/colors';
  import type { CalendarChange, Occurrence, WeekType } from '$lib/types';
  import { t } from '$lib/i18n';
  import Icon from './Icon.svelte';
  import HelpTip from './HelpTip.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  interface Props { occurrenceKey: string; }
  let { occurrenceKey }: Props = $props();

  let occ = $derived(app.occurrenceByKey(occurrenceKey));
  let subject = $derived(occ ? app.subject(occ.subjectId) : undefined);
  let holiday = $derived(occ ? isHolidayOn(app.data, occ.date) : undefined);
  let note = $derived.by(() => {
    if (!occ) return undefined;
    return app.data.lessonNotes.find((n) => n.date === occ!.date && n.subjectId === occ!.subjectId && (occ!.slotId ? n.slotId === occ!.slotId : !n.slotId));
  });
  let slot = $derived(occ?.slotId ? app.data.slots.find((s) => s.id === occ!.slotId) : undefined);
  let relatedTasks = $derived.by(() => {
    if (!occ) return [];
    return app.data.tasks
      .filter((t) => t.subjectId === occ!.subjectId && !t.done)
      .sort((a, b) => (a.dueDate + a.dueTime).localeCompare(b.dueDate + b.dueTime)).slice(0, 5);
  });
  let nextClass = $derived(occ ? nextClassDateForSubject(app.data, occ.subjectId, occ.date) : null);
  let live = $derived(occ ? classStateForDate(app.data, occ.date, app.nowMinutes, app.today) : null);
  let isCurrent = $derived(!!occ && live?.current?.key === occ.key);
  let isNext = $derived(!!occ && live?.next?.key === occ.key);
  let progress = $derived(isCurrent && live ? clamp((app.nowMinutes - live.currentStart) / Math.max(1, live.currentEnd - live.currentStart), 0, 1) : 0);

  let roomDraft = $state('');
  let teacherDraft = $state('');
  let noteDraft = $state('');
  let noteSaved = $state(false);
  let loadedKey = '';

  $effect(() => {
    if (occ && loadedKey !== occ.key) {
      loadedKey = occ.key;
      roomDraft = occ.room;
      teacherDraft = occ.teacher;
      noteDraft = note?.text ?? '';
      noteSaved = false;
    }
  });

  function timeRange(o: Occurrence): string {
    const periods = getPeriodsForDate(app.data, o.date);
    const start = periods[o.periodIndex]?.start ?? '';
    const end = periods[Math.min(periods.length - 1, o.periodIndex + o.span - 1)]?.end ?? '';
    const label = periods[o.periodIndex]?.label ?? '';
    return `${start}–${end}${label ? ' · ' + label : ''}${o.span > 1 ? ` · ${tr('{n} periods', { n: o.span })}` : ''}`;
  }

  function changeLabel(c: CalendarChange): string {
    if (c.type === 'cancel') return tr('Canceled for this date');
    if (c.type === 'room') return c.room ? tr('Room changed to {room}', { room: c.room }) : tr('Room reset to the subject room');
    if (c.type === 'substitute') return c.teacher ? tr('Teacher changed to {teacher}', { teacher: c.teacher }) : tr('Teacher reset to the subject teacher');
    if (c.type === 'extend') return tr('Length changed to {n} periods', { n: c.span ?? 1 });
    if (c.type === 'move') return tr('Moved from {date}', { date: fmtShortDate(c.date) });
    if (c.type === 'swap') return tr('Swapped with another class on {date}', { date: fmtShortDate(c.swapDate ?? c.date) });
    if (c.type === 'extra') return c.note || tr('Extra class for this date');
    return tr('Changed');
  }

  function canEditDetails(): boolean {
    return !!occ && occ.source === 'base' && !occ.canceled;
  }

  function saveNote() {
    if (!occ) return;
    app.saveLessonNote(occ.date, occ.slotId, occ.subjectId, noteDraft);
    noteSaved = true;
    app.notify(noteDraft.trim() ? tr('Lesson note saved.') : tr('Lesson note removed.'));
  }

  function openLink(url: string) {
    let clean = url.trim();
    if (!clean) return;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(clean)) clean = 'https://' + clean;
    if (isTauri()) {
      import('@tauri-apps/plugin-opener').then((m) => m.openUrl(clean)).catch(() => app.notify('Could not open that link.'));
    } else {
      window.open(clean, '_blank', 'noopener,noreferrer');
    }
  }

  function newTask() {
    if (!occ || !subject) return;
    const id = app.addTask({ title: tr('Study {name}', { name: subject.name }), subjectId: subject.id, dueDate: todayISO(), dueTime: '17:00', priority: 'medium', estimateMinutes: 25 });
    app.openTask(id);
  }

  async function onWeeksChange(e: Event) {
    if (!occ?.slotId) return;
    const value = (e.currentTarget as HTMLSelectElement).value as WeekType;
    app.setSlotWeekType(occ.slotId, value);
    app.notify(tr('Class weeks updated.'));
  }
</script>

{#if !occ || !subject}
  <div class="side-panel-head">
    <div><h2>{tr('Class not found')}</h2><p class="hint">{tr('This class was deleted or changed.')}</p></div>
    <button class="btn icon ghost sm" onclick={() => app.closePanel()} aria-label={tr('Close panel')}><Icon name="x" size={18} /></button>
  </div>
  <div class="side-panel-body">
    <div class="empty"><Icon name="calendar" size={20} /><span>{tr('Close this panel and pick the class again.')}</span></div>
  </div>
{:else}
  <div class="side-panel-head">
    <div class="class-heading">
      <span class="avatar class-avatar" style={`--sc: ${subjectColor(subject.color)};`}><Icon name={subject.icon} size={20} /></span>
      <div class="class-head-text">
        <span class="section-title">{tr('Class')}</span>
        <h2>{subject.name}</h2>
        <div class="class-badges">
          {#if isCurrent}<span class="chip accent">{tr('Now')} · {tr('{n} min left', { n: Math.max(0, Math.round(live!.currentEnd - app.nowMinutes)) })}</span>{/if}
          {#if isNext}<span class="chip outline">{tr('Next class')}</span>{/if}
          {#if occ.canceled}
            <span class="chip warn">{occ.changeType === 'move' ? tr('Moved') : occ.changeType === 'swap' ? tr('Swapped') : tr('Canceled')}</span>
          {:else if occ.paused}
            <span class="chip warn">{tr('Paused · day off')}</span>
          {:else if occ.source === 'extra'}
            <span class="chip accent">{tr('Extra class')}</span>
          {:else if occ.changes.length}
            <span class="chip accent"><Icon name="edit" size={18} /> {tr('Changed')}</span>
          {/if}
        </div>
      </div>
    </div>
    <button class="btn icon ghost sm" onclick={() => app.closePanel()} aria-label={tr('Close panel')} title={tr('Close panel (Esc)')}><Icon name="x" size={18} /></button>
  </div>

  <div class="side-panel-body">
    {#if isCurrent}
      <div class="progress"><span style={`transform: scaleX(${progress});`}></span></div>
    {/if}
    {#if holiday && !occ.canceled}
      <div class="banner off"><Icon name="coffee" size={18} /><span><strong>{holiday.name}</strong> {tr('is a day off. Classes and reminders are paused.')}</span></div>
    {/if}

    <div class="class-when">
      <span class="when-date"><Icon name="calendar" size={18} /> {fmtShortDate(occ.date)}</span>
      <span class="when-time"><Icon name="clock" size={18} /> {timeRange(occ)}</span>
    </div>

    {#if occ.source !== 'base' && !occ.canceled}
      <div class="banner info"><Icon name="info" size={18} /><span>{tr('This is a one-off class. To edit its room or teacher, revert the change, make the edit, then apply it again.')}</span></div>
    {/if}

    <section class="stack tight">
      <div class="row between">
        <span class="section-title title-line">{tr('Room and teacher')}<HelpTip text={tr('When you change the room or teacher you will be asked: only this date, from this date on, or every week.')} /></span>
        <button class="btn xs ghost" onclick={() => app.openSubjectEditor(subject!.id)} title={tr('Open this subject in Settings')}><Icon name="edit" size={18} /> {tr('Subject')}</button>
      </div>
      <div class="field">
        <label for="cp-room">{tr('Room')}</label>
        <div class="input-group">
          <input id="cp-room" class="input sm" bind:value={roomDraft} placeholder={tr('Room')} disabled={!canEditDetails()} onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); app.requestRoomChange(occ!, roomDraft); } }} />
          <button class="btn sm" disabled={!canEditDetails() || roomDraft.trim() === occ.room} onclick={() => app.requestRoomChange(occ!, roomDraft)} title={tr('Change the room for this date, from this date on, or every week')}>{tr('Change…')}</button>
        </div>
      </div>
      <div class="field">
        <label for="cp-teacher">{tr('Teacher')}</label>
        <div class="input-group">
          <input id="cp-teacher" class="input sm" bind:value={teacherDraft} placeholder={tr('Teacher')} disabled={!canEditDetails()} onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); app.requestTeacherChange(occ!, teacherDraft); } }} />
          <button class="btn sm" disabled={!canEditDetails() || teacherDraft.trim() === occ.teacher} onclick={() => app.requestTeacherChange(occ!, teacherDraft)} title={tr('Substitute teacher for this date, from this date on, or every week')}>{tr('Change…')}</button>
        </div>
      </div>

      {#if app.activeTerm.weekMode === 'ab' && occ.source === 'base' && slot}
        <div class="field">
          <label for="cp-weeks">{tr('Weeks')}</label>
          <select id="cp-weeks" class="select sm" value={slot.weekType} onchange={onWeeksChange} title={tr('Which weeks this class appears in')}>
            <option value="all">{tr('Every week (A and B)')}</option>
            <option value="A">{tr('Week A only')}</option>
            <option value="B">{tr('Week B only')}</option>
          </select>
        </div>
      {/if}
    </section>

    {#if subject.notes || subject.bring.length || subject.links.length}
      <section class="stack tight">
        <span class="section-title">{tr('About {name}', { name: subject.name })}</span>
        {#if subject.notes}<p class="subject-notes selectable">{subject.notes}</p>{/if}
        {#if subject.bring.length}
          <div class="bring-row"><Icon name="briefcase" size={18} /><span class="bring-label">{tr('Bring')}</span>
            <div class="bring-chips">{#each subject.bring as item (item)}<span class="chip">{item}</span>{/each}</div>
          </div>
        {/if}
        {#if subject.links.length}
          <div class="link-list">
            {#each subject.links.filter((l) => l.url) as link (link.id)}
              <button class="link-btn" onclick={() => openLink(link.url)} title={link.url}><Icon name="link" size={18} /><span class="truncate">{link.label || link.url}</span><Icon name="external-link" size={18} /></button>
            {/each}
          </div>
        {/if}
      </section>
    {/if}

    <section class="stack tight">
      <div class="row between">
        <span class="section-title title-line">{tr('Lesson note')}<HelpTip text={tr('Shown on the class block in the timetable.')} /></span>
        {#if noteSaved}<span class="chip ok" style="min-height: 24px; height: auto; font-size: 12px; padding: 2px 8px;">{tr('Saved')}</span>{/if}
      </div>
      <textarea class="textarea note-area" rows="3" bind:value={noteDraft} placeholder={tr('Test next week, bring calculator…')} oninput={() => (noteSaved = false)} aria-label={tr('Lesson note')}></textarea>
      <div class="row end">
        <button class="btn sm soft" onclick={saveNote}><Icon name="check" size={18} /> {tr('Save note')}</button>
      </div>
    </section>

    <section class="stack tight">
      <div class="row between">
        <span class="section-title">{tr('Tasks for {name}', { name: subject.shortName })}</span>
        <span class="hint">{relatedTasks.length ? tr('{n} open', { n: relatedTasks.length }) : tr('None open')}</span>
      </div>
      {#if relatedTasks.length}
        <div class="related-list">
          {#each relatedTasks as task (task.id)}
            <button class="related-task" onclick={() => app.openTask(task.id)} title={tr('Open task')}>
              <span class="prio-dot priority-{task.priority}"></span>
              <span class="truncate related-title">{task.title}</span>
              <span class="hint related-due">{taskDueLabel(task, todayISO(), app.lang)}</span>
            </button>
          {/each}
        </div>
      {/if}
      <button class="btn sm soft block" onclick={() => app.addHomeworkForOccurrence(occ!)} title={nextClass ? tr('Due at the next class: {date}, {time}', { date: fmtShortDate(nextClass.date), time: nextClass.start }) : tr('No later class this term')}>
        <Icon name="book-open" size={18} /> {tr('Homework · due at next class')}
      </button>
      {#if nextClass}<span class="hint">{tr('Next {name} class: {date} at {time}.', { name: subject.shortName, date: fmtShortDate(nextClass.date), time: nextClass.start })}</span>{/if}
      <button class="btn sm ghost block" onclick={newTask}><Icon name="plus" size={18} /> {tr('New task for {name}', { name: subject.shortName })}</button>
    </section>

    {#if occ.changes.length}
      <section class="stack tight">
        <span class="section-title">{tr('Changes on this date')}</span>
        <div class="change-list">
          {#each occ.changes as change (change.id)}
            <div class="change-row">
              <Icon name="edit" size={18} />
              <span class="change-text">{changeLabel(change)}</span>
              <button class="btn xs ghost" onclick={() => app.revertChange(change.id)} title={tr('Undo this one-off change')}>{tr('Revert')}</button>
            </div>
          {/each}
        </div>
      </section>
    {/if}
  </div>

  <div class="side-panel-foot">
    {#if occ.canceled || occ.source !== 'base'}
      <button class="btn sm primary" onclick={() => occ && app.revertOccurrence(occ)}><Icon name="rotate-ccw" size={18} /> {tr('Revert change')}</button>
      {#if occ.source !== 'base' && !occ.canceled}
        <button class="btn sm danger" onclick={() => occ && app.requestDeleteOccurrences([occ])}><Icon name="trash" size={18} /> {tr('Delete…')}</button>
      {/if}
    {:else}
      <button class="btn sm" onclick={() => occ && app.cancelOccurrence(occ)} title={tr('Cancel only this date')}><Icon name="x" size={18} /> {tr('Cancel this date')}</button>
      <button class="btn sm" onclick={() => occ && app.openSwap(occ)} title={tr('Swap this class with another class on the timetable')}><Icon name="swap" size={18} /> {tr('Swap with…')}</button>
      <button class="btn sm danger" onclick={() => occ && app.requestDeleteOccurrences([occ])} title={tr('Delete this class')}><Icon name="trash" size={18} /> {tr('Delete…')}</button>
    {/if}
  </div>
{/if}

<style>
  .title-line {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .class-heading {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-width: 0;
  }
  .class-avatar {
    width: 42px;
    height: 42px;
    flex-basis: 42px;
    border-radius: 10px;
  }
  .class-head-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .class-head-text h2 {
    font-size: 19px;
    font-weight: 700;
    line-height: 1.2;
  }
  .class-badges {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 2px;
  }
  .class-badges .chip {
    height: auto;
    min-height: 26px;
    font-size: 12px;
    padding: 2px 8px;
  }
  .class-when {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px 12px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ink-2);
  }
  .when-date, .when-time {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .banner {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    padding: 8px 10px;
    border-radius: var(--radius);
    font-size: 12px;
    line-height: 1.4;
  }
  .banner.off {
    background: var(--warn-soft);
    color: var(--warn);
  }
  .banner.info {
    background: var(--surface-3);
    color: var(--ink-2);
  }
  .subject-notes {
    font-size: 12.5px;
    line-height: 1.5;
    color: var(--ink-2);
    padding: 8px 10px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius);
  }
  .bring-row {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    font-size: 12px;
    color: var(--ink-2);
  }
  .bring-label {
    font-weight: 700;
    padding-top: 3px;
    flex: 0 0 auto;
  }
  .bring-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .link-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .link-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 28px;
    padding: 4px 8px;
    border-radius: var(--radius-sm);
    background: var(--surface);
    border: 1px solid var(--line);
    color: var(--accent);
    font-size: 12px;
    font-weight: 600;
    text-align: left;
  }
  .link-btn:hover {
    background: var(--accent-soft);
  }
  .link-btn .truncate {
    flex: 1 1 auto;
  }
  .note-area {
    min-height: 66px;
  }
  .related-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .related-task {
    display: flex;
    align-items: center;
    gap: 7px;
    min-height: 30px;
    padding: 4px 8px;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--line);
    text-align: left;
    color: var(--ink);
  }
  .related-task:hover {
    background: var(--surface-3);
  }
  .prio-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex: 0 0 7px;
    background: var(--ink-3);
  }
  .prio-dot.priority-high { background: var(--danger); }
  .prio-dot.priority-medium { background: var(--warn); }
  .prio-dot.priority-low { background: var(--ink-3); }
  .related-title {
    flex: 1 1 auto;
    font-size: 12.5px;
    font-weight: 600;
  }
  .related-due {
    flex: 0 0 auto;
    font-size: 12px;
    white-space: nowrap;
  }
  .change-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .change-row {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 6px 5px 8px;
    border-radius: var(--radius-sm);
    background: var(--surface);
    border: 1px solid var(--line);
    font-size: 12px;
    color: var(--ink-2);
  }
  .change-text {
    flex: 1 1 auto;
    min-width: 0;
  }
  .foot-note {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
    font-size: 12px;
    color: var(--ink-3);
  }
</style>
