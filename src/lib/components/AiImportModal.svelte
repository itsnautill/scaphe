<script lang="ts">
  import { onMount } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { app } from '$lib/state.svelte';
  import { t } from '$lib/i18n';
  import { isTauri } from '$lib/platform';
  import { aiErrorMessage, parseAiTimetableReply } from '$lib/ai-import';
  import { validateTimetableImportDraft, type TimetableImportDraft } from '$lib/timetable-import';
  import Icon from './Icon.svelte';
  import HelpTip from './HelpTip.svelte';
  import Modal from './Modal.svelte';
  import TimetableImportPreview from './TimetableImportPreview.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  let mode = $state<'text' | 'image'>('text');
  let text = $state('');
  let imageName = $state('');
  let imageMime = $state('');
  let imageBase64 = $state('');
  let imageUrl = $state('');
  let hasKey = $state<boolean | null>(null);
  let busy = $state(false);
  let error = $state('');
  let draft = $state<TimetableImportDraft | null>(null);
  let importing = $state(false);
  let importError = $state('');

  onMount(() => {
    if (!isTauri()) { hasKey = false; return; }
    invoke<boolean>('ai_key_status').then((value) => { hasKey = value; }).catch(() => { hasKey = false; });
  });

  function onFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    error = '';
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      error = 'Choose a PNG, JPEG or WebP image.';
      input.value = '';
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      error = 'That image is larger than 8 MB. Use a smaller screenshot or photo.';
      input.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || '');
      const comma = url.indexOf(',');
      if (comma < 0) { error = 'This image could not be read. Try another file.'; return; }
      imageUrl = url;
      imageBase64 = url.slice(comma + 1);
      imageMime = file.type;
      imageName = file.name;
    };
    reader.onerror = () => { error = 'This image could not be read. Try another file.'; };
    reader.readAsDataURL(file);
  }

  function clearImage() {
    imageName = '';
    imageMime = '';
    imageBase64 = '';
    imageUrl = '';
  }

  function openSettings() {
    app.closeModal();
    app.go('settings');
    app.setSettingsTab('aiImport');
  }

  async function readTimetable() {
    error = '';
    if (!isTauri()) { error = 'AI import works in the Windows app.'; return; }
    if (mode === 'text' && !text.trim()) { error = 'Paste some timetable text first.'; return; }
    if (mode === 'image' && !imageBase64) { error = 'Choose a timetable photo or screenshot first.'; return; }
    busy = true;
    try {
      const raw = await invoke<string>('ai_import_timetable', {
        baseUrl: app.data.settings.aiBaseUrl,
        model: app.data.settings.aiModel,
        text: mode === 'text' ? text : null,
        imageBase64: mode === 'image' ? imageBase64 : null,
        imageMime: mode === 'image' ? imageMime : null
      });
      importError = '';
      draft = parseAiTimetableReply(raw);
    } catch (err) {
      error = aiErrorMessage(err);
    } finally {
      busy = false;
    }
  }

  async function applyImport(next: TimetableImportDraft) {
    const invalid = validateTimetableImportDraft(next);
    if (invalid) { importError = `${invalid} Your timetable is unchanged.`; return; }
    importing = true;
    importError = '';
    try {
      await app.createTimetableImportBackup();
      app.applyTimetableImport(next);
      app.closeModal();
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Scaphe could not create a safety backup.';
      importError = `Import was not applied. Your timetable is unchanged. ${detail}`;
    } finally {
      importing = false;
    }
  }

  function cancelPreview() {
    if (importing) return;
    draft = null;
    importError = '';
  }
</script>

{#if draft}
  <TimetableImportPreview draft={draft} busy={importing} error={importError} oncancel={cancelPreview} onimport={applyImport} />
{:else}
  <Modal
    title={tr('Import timetable with AI')}
    subtitle={tr('Use a timetable photo, screenshot or pasted text. You check and edit the result before anything changes.')}
    size="wide"
    onclose={() => { if (!busy) app.closeModal(); }}
  >
    <div class="ai-import">
      <div class="provider-row">
        <span class="provider-note">
          <Icon name="info" size={18} />
          <span>{tr('Your photo or text is sent to your AI provider ({model}) only when you press Read timetable. Nothing is saved until you press Import.', { model: app.data.settings.aiModel || 'gemini-helium' })}</span>
        </span>
        <button class="btn xs ghost" onclick={openSettings}><Icon name="settings" size={18} /> {tr('AI import settings')}</button>
      </div>

      {#if hasKey === false}
        <div class="no-key" role="note">
          <div>
            <strong>{tr('No API key is saved.')}</strong>
            <p>{tr('Add your key in Settings > AI import first. It is stored in Windows Credential Manager.')}</p>
          </div>
          <button class="btn sm soft" onclick={openSettings}>{tr('Open AI import settings')}</button>
        </div>
      {/if}

      <div class="mode-row">
        <div class="mode-seg seg" role="tablist" aria-label={tr('Timetable input')}>
          <button class:active={mode === 'text'} role="tab" aria-selected={mode === 'text'} onclick={() => { mode = 'text'; error = ''; }}>
            <Icon name="file" size={18} /> {tr('Paste text')}
          </button>
          <button class:active={mode === 'image'} role="tab" aria-selected={mode === 'image'} onclick={() => { mode = 'image'; error = ''; }}>
            <Icon name="image" size={18} /> {tr('Photo or screenshot')}
          </button>
        </div>
        <HelpTip text={tr('The AI is asked to return only what it can read: days, period times, subjects and lessons. It must not invent missing lessons or times. You can edit everything in the next step.')} />
      </div>

      {#if mode === 'text'}
        <label class="field-block">
          <span class="field-label">{tr('Timetable text')}</span>
          <textarea
            class="textarea ai-text"
            rows="9"
            bind:value={text}
            placeholder={tr('Paste your timetable here, for example from a school portal, email or message.')}
            spellcheck="false"
          ></textarea>
        </label>
      {:else}
        <div class="image-box">
          {#if imageUrl}
            <img class="image-thumb" src={imageUrl} alt={tr('Timetable image preview')} />
            <div class="image-meta">
              <span class="truncate">{imageName}</span>
              <button class="btn xs ghost" onclick={clearImage}><Icon name="x" size={18} /> {tr('Remove image')}</button>
            </div>
          {:else}
            <label class="image-pick">
              <Icon name="image" size={20} />
              <span>{tr('Choose a photo or screenshot (PNG, JPEG or WebP, up to 8 MB)')}</span>
              <input class="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp" onchange={onFile} />
            </label>
          {/if}
        </div>
      {/if}

      {#if error}<div class="error-text" role="alert">{error}</div>{/if}
    </div>

    {#snippet footer()}
      <span class="grow"></span>
      <HelpTip text={tr('Replaces only the active term timetable. A backup is made first.')} />
      <button class="btn sm ghost" onclick={() => app.closeModal()} disabled={busy}>{tr('Cancel')}</button>
      <button class="btn sm primary" onclick={readTimetable} disabled={busy || hasKey === false}>
        <Icon name={busy ? 'clock' : 'sparkles'} size={18} /> {busy ? tr('Reading timetable…') : tr('Read timetable')}
      </button>
    {/snippet}
  </Modal>
{/if}

<style>
  .ai-import {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }
  .mode-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .provider-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .provider-note {
    display: inline-flex;
    align-items: flex-start;
    gap: 7px;
    flex: 1 1 320px;
    min-width: 0;
    padding: 8px 10px;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--line);
    color: var(--ink-2);
    font-size: 12.5px;
    line-height: 1.45;
  }
  .provider-note :global(svg) {
    flex: 0 0 auto;
    margin-top: 1px;
    color: var(--accent);
  }
  .no-key {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    padding: 10px 12px;
    border-radius: var(--radius);
    background: var(--warn-soft);
    color: var(--warn);
    font-size: 12.5px;
    line-height: 1.45;
  }
  .no-key strong { display: block; }
  .no-key p { margin: 2px 0 0; color: var(--ink-2); }
  .mode-seg {
    display: inline-flex;
    align-self: flex-start;
    gap: 4px;
  }
  .mode-seg button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 34px;
    padding: 0 11px;
    font-size: 13px;
  }
  .field-block {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .field-label {
    font-size: 12px;
    color: var(--ink-3);
  }
  .ai-text {
    width: 100%;
    min-height: 170px;
    resize: vertical;
    font-size: 13px;
    line-height: 1.5;
  }
  .image-box {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .image-pick {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 110px;
    padding: 14px;
    border-radius: var(--radius);
    border: 1px dashed var(--line-strong);
    background: var(--surface);
    color: var(--ink-2);
    font-size: 13px;
    text-align: center;
    cursor: pointer;
  }
  .image-pick:hover {
    background: var(--surface-3);
    color: var(--text);
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }
  .image-thumb {
    display: block;
    max-width: 100%;
    max-height: 220px;
    object-fit: contain;
    align-self: flex-start;
    border-radius: var(--radius);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .image-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12.5px;
    color: var(--ink-2);
    min-width: 0;
  }
</style>
