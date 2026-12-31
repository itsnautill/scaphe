<script lang="ts">
  import { untrack } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { DAY_SHORT } from '$lib/date';
  import type { TimetableImportDraft } from '$lib/timetable-import';
  import { t } from '$lib/i18n';
  import Icon from './Icon.svelte';
  import HelpTip from './HelpTip.svelte';
  import Modal from './Modal.svelte';

  interface Props {
    draft: TimetableImportDraft;
    busy?: boolean;
    error?: string;
    oncancel: () => void;
    onimport: (draft: TimetableImportDraft) => void | Promise<void>;
  }
  let { draft, busy = false, error = '', oncancel, onimport }: Props = $props();
  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  let periods = $state(untrack(() => draft.periods.map((p) => ({ ...p }))));
  let subjects = $state(untrack(() => draft.subjects.map((s) => ({ ...s }))));
  let cells = $state(untrack(() => draft.cells.map((c) => ({ ...c }))));
  let lessons = $derived(cells.length);
  let skipped = $derived(draft.skippedCells + draft.skippedBreakCells);

  function removeCell(index: number) {
    if (busy) return;
    cells.splice(index, 1);
  }
  let subjectFor = (id: string) => subjects.find((subject) => subject.sourceId === id);
  let periodFor = (id: string) => periods.find((period) => period.sourceId === id);

  function warningText(warning: string): string {
    let match = warning.match(/^(\d+) lessons? pointing to a missing or repeated day, period or subject will be skipped\.$/);
    if (match) return tr(Number(match[1]) === 1 ? '{n} lesson pointing to a missing or repeated day, period or subject will be skipped.' : '{n} lessons pointing to a missing or repeated day, period or subject will be skipped.', { n: Number(match[1]) });
    match = warning.match(/^(\d+) lessons? placed in a row marked as a break will not be imported\.$/);
    if (match) return tr(Number(match[1]) === 1 ? '{n} lesson placed in a row marked as a break will not be imported.' : '{n} lessons placed in a row marked as a break will not be imported.', { n: Number(match[1]) });
    match = warning.match(/^(\d+) marked break rows? will be kept as empty timetable rows; Scaphe does not store a separate break marker\.$/);
    if (match) return tr(Number(match[1]) === 1 ? '{n} marked break row will be kept as an empty timetable row; Scaphe does not store a separate break marker.' : '{n} marked break rows will be kept as empty timetable rows; Scaphe does not store a separate break marker.', { n: Number(match[1]) });
    match = warning.match(/^Ignored an invalid weekday \((.*)\)\.$/);
    if (match) return tr('Ignored an invalid weekday ({day}).', { day: match[1] });
    match = warning.match(/^The repeated (.*) column was counted once\.$/);
    if (match) return tr('The repeated {day} column was counted once.', { day: match[1] });
    return tr(warning);
  }

  function commit() {
    if (busy) return;
    void onimport({
      ...draft,
      periods: periods.map((p) => ({ ...p })),
      subjects: subjects.map((s) => ({ ...s })),
      cells: cells.map((c) => ({ ...c }))
    });
  }
</script>

<Modal
  title={tr('Review timetable import')}
  subtitle={tr('Check the imported days, periods and subjects before replacing your timetable.')}
  size="wide"
  onclose={oncancel}
>
  <div class="import-preview">
    <div class="preview-banner warn">
      <Icon name="alert-triangle" size={18} />
      <div>
        <strong>{tr('This replaces the timetable for {term}.', { term: app.activeTerm.name })}</strong>
        <p>{tr('Nothing changes until you press Import. Scaphe creates a backup first. Tasks, focus sessions, events, settings and other terms are kept. You can Undo this import.')}</p>
      </div>
    </div>

    <div class="preview-summary">
      <span><strong>{draft.days.length}</strong> {tr('days')}</span>
      <span><strong>{lessons}</strong> {tr('lessons')}</span>
      <span><strong>{draft.subjects.length}</strong> {tr('subjects')}</span>
      <span><strong>{draft.periods.length}</strong> {tr('periods')}</span>
      <span><strong>{skipped}</strong> {tr('cells skipped')}</span>
      <span class="source-chip"><Icon name="file" size={16} /> {draft.sourceName}</span>
    </div>

    {#if draft.warnings.length}
      <div class="preview-notes" role="note">
        {#each draft.warnings as warning, i (`${i}-${warning}`)}
          <p><Icon name="info" size={16} /> <span>{warningText(warning)}</span></p>
        {/each}
      </div>
    {/if}

    {#if Object.keys(draft.dayLabels).length}
      <div class="day-labels">
        <strong>{tr('Flip day headings')}:</strong>
        {#each Object.entries(draft.dayLabels) as [day, label] (day)}
          <span class="chip">{day}: {label}</span>
        {/each}
      </div>
    {/if}

    <div class="edit-grid">
    <section class="preview-section" aria-labelledby="periods-heading">
      <div class="section-head">
        <span class="heading-line">
          <h3 id="periods-heading">{tr('Periods and breaks')}</h3>
          <HelpTip text={tr('Adjust labels or times before importing.')} />
        </span>
      </div>
      {#if periods.length}
        <div class="period-list">
          {#each periods as period, index (period.sourceId)}
            <div class="period-row">
              <span class="row-number">{index + 1}</span>
              <label class="field period-label"><span>{tr('Period')}</span><input class="input sm" bind:value={period.label} maxlength="40" /></label>
              <label class="field time-field"><span>{tr('Starts')}</span><input class="input sm" type="time" bind:value={period.start} /></label>
              <label class="field time-field"><span>{tr('Ends')}</span><input class="input sm" type="time" bind:value={period.end} /></label>
              {#if period.isBreak}<span class="chip break-chip">{tr('Break · kept as an empty row')}</span>{/if}
            </div>
          {/each}
        </div>
      {:else}
        <p class="empty-note">{tr('This Flip board has no periods.')}</p>
      {/if}
    </section>

    <section class="preview-section" aria-labelledby="subjects-heading">
      <div class="section-head">
        <span class="heading-line">
          <h3 id="subjects-heading">{tr('Subjects')}</h3>
          <HelpTip text={tr('Names and rooms are editable.')} />
        </span>
      </div>
      {#if subjects.length}
        <div class="subject-list">
          {#each subjects as subject (subject.sourceId)}
            <div class="subject-row">
              <span class="swatch" style={`--import-color: ${subject.color}`} aria-label={tr('Subject colour')}></span>
              <label class="field subject-name"><span>{tr('Name')}</span><input class="input sm" bind:value={subject.name} maxlength="80" /></label>
              <label class="field subject-room"><span>{tr('Room')}</span><input class="input sm" bind:value={subject.room} maxlength="80" /></label>
            </div>
          {/each}
        </div>
      {:else}
        <p class="empty-note">{tr('This Flip board has no subjects.')}</p>
      {/if}
    </section>
    </div>

    <section class="preview-section lessons-section" aria-labelledby="lessons-heading">
      <div class="section-head">
        <span class="heading-line">
          <h3 id="lessons-heading">{tr('Lessons')}</h3>
          <HelpTip text={tr('Change the subject or remove a lesson before importing.')} />
        </span>
      </div>
      {#if cells.length}
        <div class="lesson-list" role="table" aria-label={tr('Lessons to import')}>
          {#each cells as cell, i (`${cell.day}-${cell.periodId}-${i}`)}
            <div class="lesson-row" role="row">
              <span class="lesson-day" role="cell">{cell.day}</span>
              <span class="lesson-period" role="cell">{periodFor(cell.periodId)?.label ?? tr('Period')} · {periodFor(cell.periodId)?.start ?? '—'}–{periodFor(cell.periodId)?.end ?? '—'}</span>
              <select class="select sm lesson-select" bind:value={cell.subjectId} aria-label={tr('Subject')} disabled={busy}>
                {#each subjects as subject (subject.sourceId)}
                  <option value={subject.sourceId}>{subject.name || tr('Unnamed subject')}</option>
                {/each}
              </select>
              <span class="lesson-room" role="cell">{subjectFor(cell.subjectId)?.room || '—'}</span>
              <button class="btn icon xs ghost lesson-remove" onclick={() => removeCell(i)} disabled={busy} aria-label={tr('Remove lesson')} title={tr('Remove lesson')}><Icon name="x" size={18} /></button>
            </div>
          {/each}
        </div>
      {:else}
        <p class="empty-note">{tr('There are no lessons to import. You can still import the days and periods.')}</p>
      {/if}
    </section>

    {#if error}<div class="error-text" role="alert">{error}</div>{/if}
  </div>

  {#snippet footer()}
    <span class="grow"></span>
    <HelpTip text={tr('Your existing subjects are kept so linked tasks and history stay intact.')} />
    <button class="btn sm ghost" onclick={oncancel} disabled={busy}>{tr('Cancel')}</button>
    <button class="btn sm primary" onclick={commit} disabled={busy}>
      <Icon name={busy ? 'clock' : 'upload'} size={18} /> {busy ? tr('Creating backup…') : tr('Import timetable')}
    </button>
  {/snippet}
</Modal>

<style>
  .import-preview { display: flex; flex-direction: column; gap: 13px; min-width: 0; }
  .preview-banner {
    display: flex; align-items: flex-start; gap: 9px; padding: 10px 12px;
    border-radius: var(--radius); background: var(--warn-soft); color: var(--warn);
    font-size: 12.5px; line-height: 1.45;
  }
  .preview-banner :global(svg) { flex: 0 0 auto; margin-top: 1px; }
  .preview-banner strong { display: block; margin-bottom: 2px; }
  .preview-banner p { margin: 0; color: var(--ink-2); }
  .preview-summary { display: flex; align-items: center; gap: 8px 16px; flex-wrap: wrap; color: var(--ink-2); font-size: 12px; }
  .preview-summary strong { color: var(--ink); font-variant-numeric: tabular-nums; }
  .source-chip { display: inline-flex; align-items: center; gap: 5px; margin-left: auto; color: var(--ink-3); }
  .preview-notes { display: grid; gap: 4px; padding: 8px 10px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); }
  .preview-notes p { display: flex; align-items: flex-start; gap: 7px; margin: 0; color: var(--ink-2); font-size: 12px; line-height: 1.4; }
  .preview-notes :global(svg) { flex: 0 0 auto; color: var(--accent); margin-top: 1px; }
  .day-labels { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 12px; color: var(--ink-2); }
  .edit-grid { display: grid; grid-template-columns: minmax(0, 1.05fr) minmax(0, .95fr); gap: 12px; align-items: start; min-width: 0; }
  .preview-section { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
  .section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .section-head h3 { margin: 0; color: var(--ink); font-size: 13px; font-weight: 650; }
  .heading-line { display: inline-flex; align-items: center; gap: 2px; min-width: 0; }
  .period-list, .subject-list { display: grid; gap: 5px; max-height: 190px; overflow: auto; padding-right: 3px; }
  .period-row, .subject-row { display: flex; align-items: end; gap: 7px; padding: 6px 8px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-sm); }
  .row-number { width: 22px; align-self: center; color: var(--ink-3); font-size: 11px; font-variant-numeric: tabular-nums; text-align: center; }
  .field { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .field > span { color: var(--ink-3); font-size: 10.5px; }
  .period-label { flex: 1 1 140px; }
  .time-field { flex: 0 0 106px; }
  .time-field input { font-variant-numeric: tabular-nums; }
  .break-chip { align-self: center; white-space: nowrap; color: var(--ink-2); }
  .subject-row { align-items: center; }
  .swatch { flex: 0 0 14px; width: 14px; height: 14px; border-radius: 4px; background: var(--import-color); border: 1px solid color-mix(in srgb, var(--import-color), var(--line) 35%); }
  .subject-name { flex: 1 1 180px; }
  .subject-room { flex: 0 1 150px; }
  .lesson-list { display: grid; max-height: 170px; overflow: auto; border: 1px solid var(--line); border-radius: var(--radius); }
  .lesson-row { display: grid; grid-template-columns: 40px minmax(130px, 1fr) minmax(110px, 1.2fr) minmax(60px, .5fr) 28px; gap: 6px; align-items: center; min-height: 36px; padding: 4px 6px 4px 9px; border-bottom: 1px solid var(--line); background: var(--surface); font-size: 11.5px; }
  .lesson-select { min-height: 28px; height: 28px; padding: 0 6px; font-size: 11.5px; min-width: 0; width: 100%; }
  .lesson-remove { width: 28px; height: 28px; min-height: 28px; flex: 0 0 28px; }
  .lesson-row:last-child { border-bottom: 0; }
  .lesson-day { color: var(--ink-3); font-weight: 600; }
  .lesson-period { color: var(--ink-2); font-variant-numeric: tabular-nums; }
  .lesson-subject { color: var(--ink); font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .lesson-room { color: var(--ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .empty-note { margin: 0; color: var(--ink-3); font-size: 12px; }
  @media (max-width: 740px) {
    .edit-grid { grid-template-columns: 1fr; }
    .time-field { flex-basis: 92px; }
    .period-row { flex-wrap: wrap; }
    .period-label { flex-basis: calc(100% - 36px); }
    .period-row .row-number { align-self: end; margin-bottom: 8px; }
    .break-chip { margin-left: 30px; }
    .lesson-row { grid-template-columns: 34px minmax(95px, 1fr) minmax(95px, 1fr) 28px; }
    .lesson-room { display: none; }
  }
</style>
