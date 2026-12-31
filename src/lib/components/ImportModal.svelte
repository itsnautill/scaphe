<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { openTextFile, parseImportText, summarizePayload } from '$lib/io';
  import { t } from '$lib/i18n';
  import Modal from './Modal.svelte';
  import Icon from './Icon.svelte';
  import HelpTip from './HelpTip.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  let text = $state('');
  let fileName = $state('');
  let busy = $state(false);
  let error = $state('');

  let parsed = $derived(parseImportText(text));
  let summary = $derived(parsed.payload ? summarizePayload(parsed.payload) : null);
  let hasSomething = $derived(!!summary && (summary.subjects > 0 || summary.slots > 0 || summary.exams > 0 || summary.changes > 0));
  let canApply = $derived(parsed.kind === 'state' || (!!parsed.payload && hasSomething));

  async function chooseFile() {
    if (busy) return;
    busy = true;
    error = '';
    try {
      const file = await openTextFile({
        title: tr('Choose a file to import'),
        filters: [
          { name: tr('Timetable or backup'), extensions: ['json', 'csv', 'ics', 'txt'] },
          { name: tr('All files'), extensions: ['*'] }
        ]
      });
      if (file) {
        fileName = file.name;
        text = file.text;
      }
    } catch (err) {
      error = tr('Could not open the file:') + ' ' + String(err);
    } finally {
      busy = false;
    }
  }

  function loadExample() {
    fileName = '';
    text = [
      '\tThứ 2\tThứ 3\tThứ 4\tThứ 5\tThứ 6',
      '07:30\tToán học\tNgữ văn\tTiếng Anh\tVật lí\tHóa học',
      '08:20\tToán học\tLịch sử\tTiếng Anh\tVật lí\tSinh học',
      '09:20\tTin học\tĐịa lí\tToán học\tNgữ văn\tÂm nhạc'
    ].join('\n');
  }

  function apply() {
    if (!canApply) return;
    if (parsed.kind === 'state' && parsed.stateJson) {
      app.replaceStateFromJson(parsed.stateJson, tr('Restore from file'));
      app.closeModal();
      return;
    }
    if (!parsed.payload || !summary) return;
    const count = summary.slots;
    app.applyImport(parsed.payload);
    app.closeModal();
    app.notify(count > 0 ? tr('Imported {n} classes and {s} new subjects.', { n: count, s: summary.subjects }) : tr('Imported data.'));
  }
</script>

<Modal
  title={tr('Import timetable')}
  subtitle={tr('Add classes from a CSV file, an ICS calendar, a pasted table or a Scaphe data file.')}
  size="wide"
  onclose={() => app.closeModal()}
>
  <div class="import-grid">
    <div class="stack">
      <div class="row wrap">
        <button class="btn sm soft" onclick={chooseFile} disabled={busy}>
          <Icon name="upload" size={18} /> {busy ? tr('Opening…') : tr('Choose file…')}
        </button>
        {#if fileName}<span class="chip file-chip"><Icon name="file" size={18} /> {fileName}</span>{/if}
        {#if text}<button class="btn xs ghost" onclick={() => { text = ''; fileName = ''; error = ''; }}>{tr('Clear')}</button>{/if}
      </div>

      <div class="field">
        <div class="field-label-row">
          <label class="field-label" for="import-text">{tr('Or paste a table, CSV, ICS or JSON here')}</label>
          <HelpTip text={tr('Nothing is changed until you press Import.')} />
        </div>
        <textarea id="import-text" class="textarea paste-area" rows="10" bind:value={text} spellcheck="false" placeholder={tr('Paste a timetable from Excel or Google Sheets. The first row must hold day names (Mon, Tue… or Thứ 2, Thứ 3…). Each next row starts with a period time or label.')}></textarea>
        <div class="row end">
          <button class="btn xs ghost" onclick={loadExample}>{tr('Paste an example')}</button>
        </div>
      </div>

      {#if error}<div class="error-text" role="alert">{error}</div>{/if}

      {#if !text.trim()}
        <div class="formats">
          <div class="format"><Icon name="file" size={18} /><div><strong>{tr('CSV class list')}</strong><span>{tr('Exported from Scaphe with columns Subject, Day, Start, Periods…')}</span></div></div>
          <div class="format"><Icon name="calendar" size={18} /><div><strong>{tr('ICS calendar')}</strong><span>{tr('Events are matched to your bell schedule by day and start time.')}</span></div></div>
          <div class="format"><Icon name="grid" size={18} /><div><strong>{tr('Pasted table')}</strong><span>{tr('Copy cells from a spreadsheet. Day names go in the first row.')}</span></div></div>
          <div class="format"><Icon name="database" size={18} /><div><strong>{tr('JSON backup')}</strong><span>{tr('A full Scaphe backup replaces all current data. A class-only JSON adds classes.')}</span></div></div>
        </div>
      {:else if parsed.kind === 'state'}
        <div class="preview-banner warn">
          <Icon name="alert-triangle" size={18} />
          <div>
            <strong>{tr('This is a full Scaphe backup.')}</strong>
            <p>{tr('Importing it replaces your subjects, classes, tasks, timer settings and preferences. A backup of your current data is kept, and you can undo with Ctrl+Z.')}</p>
          </div>
        </div>
      {:else if parsed.error}
        <div class="preview-banner danger"><Icon name="alert-circle" size={18} /><div><strong>{tr('Could not read this.')}</strong><p>{parsed.error}</p></div></div>
      {:else if summary}
        <div class="preview-banner ok" class:empty={!hasSomething}>
          <Icon name={hasSomething ? 'check-circle' : 'info'} size={18} />
          <div>
            <strong>{hasSomething ? tr('Ready to import: {label}', { label: parsed.label }) : tr('No classes found in this file')}</strong>
            {#if hasSomething}
              <p>{tr('{c} classes in {s} subjects.', { c: summary.slots, s: summary.subjects })}{summary.exams ? ' ' + tr('{n} exams', { n: summary.exams }) : ''}{summary.days ? ` · ${summary.days}` : ''}</p>
            {:else}
              <p>{tr('Check that each row has a day and a period that exists in your bell schedule.')}</p>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  </div>

  <div class="dialog-foot embedded">
    <button class="btn sm ghost" onclick={() => app.openModal('backup')}><Icon name="database" size={18} /> {tr('Backups')}</button>
    <span class="grow"></span>
    <HelpTip text={tr('Classes that already exist are skipped. Existing subjects are reused by name. Everything is added to {term}.', { term: app.activeTerm.name })} />
    <button class="btn sm ghost" onclick={() => app.closeModal()}>{tr('Cancel')}</button>
    <button class="btn sm primary" onclick={apply} disabled={!canApply}>
      <Icon name={parsed.kind === 'state' ? 'alert-triangle' : 'upload'} size={18} />
      {parsed.kind === 'state' ? tr('Replace all data') : tr('Import')}
    </button>
  </div>
</Modal>

<style>
  .field-label-row {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .import-grid {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .file-chip {
    max-width: 260px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .paste-area {
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.5;
    min-height: 150px;
    white-space: pre;
    overflow: auto;
  }
  .formats {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 7px;
  }
  .format {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 8px 10px;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--line);
    color: var(--ink-2);
  }
  .format strong {
    display: block;
    font-size: 12.5px;
    color: var(--ink);
  }
  .format span {
    display: block;
    font-size: 12px;
    line-height: 1.35;
    color: var(--ink-3);
  }
  .preview-banner {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    padding: 10px 12px;
    border-radius: var(--radius);
    font-size: 12.5px;
    line-height: 1.45;
  }
  .preview-banner strong {
    display: block;
    margin-bottom: 1px;
  }
  .preview-banner p {
    margin: 0;
  }
  .preview-banner.ok {
    background: var(--ok-soft);
    color: var(--ok);
  }
  .preview-banner.ok.empty {
    background: var(--surface-3);
    color: var(--ink-2);
  }
  .preview-banner.warn {
    background: var(--warn-soft);
    color: var(--warn);
  }
  .preview-banner.danger {
    background: var(--danger-soft);
    color: var(--danger);
  }
  .dialog-foot.embedded {
    margin: 14px -20px -18px;
    padding: 12px 20px 16px;
  }
</style>
