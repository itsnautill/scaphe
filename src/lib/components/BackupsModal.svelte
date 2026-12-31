<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { fmtBytes } from '$lib/date';
  import { exportStateJSON } from '$lib/io';
  import type { BackupInfo } from '$lib/state.svelte';
  import { t } from '$lib/i18n';
  import Modal from './Modal.svelte';
  import Icon from './Icon.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  let confirmId = $state<number | null>(null);
  let busyId = $state<number | null>(null);
  let exporting = $state(false);

  function when(b: BackupInfo): string {
    const ms = /^\d+$/.test(b.createdAt) ? Number(b.createdAt) * (String(b.createdAt).length <= 10 ? 1000 : 1) : Date.parse(b.createdAt);
    if (!Number.isFinite(ms)) return b.createdAt;
    return new Date(ms).toLocaleString(app.lang === 'vi' ? 'vi-VN' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function kindLabel(kind: string): string {
    if (kind === 'auto') return tr('Automatic');
    if (kind === 'manual') return tr('Manual');
    if (kind === 'before-restore') return tr('Before restore');
    if (kind === 'before-import') return tr('Before import');
    return kind;
  }

  function kindTone(kind: string): string {
    if (kind === 'auto') return 'outline';
    if (kind === 'manual') return 'accent';
    return 'warn';
  }

  async function restore(id: number) {
    if (confirmId !== id) { confirmId = id; return; }
    busyId = id;
    try { await app.restoreBackup(id); }
    finally { busyId = null; confirmId = null; }
  }

  async function exportFile() {
    if (exporting) return;
    exporting = true;
    try { await exportStateJSON(); }
    catch (err) { app.notify(tr('Export failed:') + ' ' + String(err)); }
    finally { exporting = false; }
  }
</script>

<Modal
  title={tr('Backups and data')}
  subtitle={tr('Your data lives on this PC. Scaphe keeps daily automatic backups and lets you save or import a file.')}
  size="normal"
  onclose={() => app.closeModal()}
>
  <div class="stack">
    <div class="banner info">
      <Icon name="info" size={18} />
      <span>{tr('One automatic backup is made on the first change each day. The 21 newest automatic backups are kept. Manual backups stay until you delete them in the data folder.')}</span>
    </div>

    <div class="row wrap">
      <button class="btn sm primary" onclick={() => app.createBackup()}><Icon name="plus" size={18} /> {tr('Create backup now')}</button>
      <button class="btn sm" onclick={exportFile} disabled={exporting}><Icon name="download" size={18} /> {exporting ? tr('Exporting…') : tr('Export JSON file')}</button>
      <button class="btn sm" onclick={() => app.openModal('import')}><Icon name="upload" size={18} /> {tr('Import a file…')}</button>
      <span class="grow"></span>
      <button class="btn icon sm ghost" onclick={() => app.loadBackups()} title={tr('Refresh list')} aria-label={tr('Refresh backup list')}><Icon name="repeat" size={18} /></button>
    </div>

    {#if app.backupsLoading}
      <div class="empty"><span>{tr('Loading backups…')}</span></div>
    {:else if app.backups.length === 0}
      <div class="empty">
        <Icon name="archive" size={20} />
        <strong>{tr('No backups yet')}</strong>
        <span>{tr('Press “Create backup now” to save your first snapshot. Automatic backups start with your first change each day.')}</span>
      </div>
    {:else}
      <div class="backup-list">
        {#each app.backups as b (b.id)}
          <div class="backup-row" class:confirming={confirmId === b.id}>
            <div class="backup-main">
              <div class="backup-when">{when(b)}</div>
              <div class="backup-meta">
                <span class="chip {kindTone(b.kind)}">{kindLabel(b.kind)}</span>
                <span class="hint">{fmtBytes(b.size)}</span>
                {#if confirmId === b.id}
                  <span class="confirm-text">{tr('Replaces all current data. A safety backup is made first.')}</span>
                {/if}
              </div>
            </div>
            {#if confirmId === b.id}
              <button class="btn xs ghost" onclick={() => (confirmId = null)} disabled={busyId === b.id}>{tr('Cancel')}</button>
              <button class="btn xs danger" onclick={() => restore(b.id)} disabled={busyId === b.id}>{busyId === b.id ? tr('Restoring…') : tr('Restore this backup')}</button>
            {:else}
              <button class="btn xs" onclick={() => restore(b.id)} title={tr('Restore this backup')}><Icon name="rotate-ccw" size={18} /> {tr('Restore…')}</button>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
    <p class="hint">{tr('The data folder holds the SQLite file and backup files. Open it from the data folder path in Settings → Preferences.')}</p>
  </div>

  <div class="dialog-foot embedded">
    <span class="hint grow">{tr('Undo (Ctrl+Z) works after a restore.')}</span>
    <button class="btn sm ghost" onclick={() => app.closeModal()}>{tr('Close')}</button>
  </div>
</Modal>

<style>
  .banner.info {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    padding: 8px 10px;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--line);
    color: var(--ink-2);
    font-size: 12px;
    line-height: 1.4;
  }
  .backup-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
    max-height: 330px;
    overflow-y: auto;
    padding-right: 2px;
  }
  .backup-row {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
    padding: 8px 10px;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .backup-row.confirming {
    border-color: var(--warn);
    background: var(--warn-soft);
  }
  .backup-main {
    flex: 1 1 220px;
    min-width: 0;
  }
  .backup-when {
    font-size: 12.5px;
    font-weight: 700;
    color: var(--ink);
  }
  .backup-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 3px;
  }
  .backup-meta .chip {
    min-height: 24px;
    height: auto;
    font-size: 12px;
    padding: 2px 8px;
  }
  .confirm-text {
    font-size: 12px;
    font-weight: 600;
    color: var(--warn);
  }
  .dialog-foot.embedded {
    margin: 14px -20px -18px;
    padding: 12px 20px 16px;
  }
  .dialog-foot.embedded .grow {
    flex: 1 1 auto;
  }
</style>
