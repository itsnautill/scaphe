<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { SUBJECT_COLORS, ICON_OPTIONS } from '$lib/sample';
  import { uid } from '$lib/date';
  import { subjectColor } from '$lib/colors';
  import type { Subject, SubjectLink } from '$lib/types';
  import { t } from '$lib/i18n';
  import Icon from './Icon.svelte';
  import HelpTip from './HelpTip.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  interface Props {
    subjectId?: string | null;
    onSaved?: (id: string) => void;
    onDeleted?: () => void;
    onclose?: () => void;
  }
  let { subjectId = null, onSaved, onDeleted, onclose }: Props = $props();

  let name = $state('');
  let shortName = $state('');
  let color = $state(SUBJECT_COLORS[0].hex);
  let icon = $state('book');
  let teacher = $state('');
  let room = $state('');
  let notes = $state('');
  let bringText = $state('');
  let links = $state<SubjectLink[]>([]);
  let reminder = $state<'global' | 'off' | string>('global');
  let error = $state('');
  let confirmDelete = $state(false);
  let loadedKey: string | null | undefined = undefined;

  $effect(() => {
    if (loadedKey === subjectId) return;
    loadedKey = subjectId;
    const s = subjectId ? app.subject(subjectId) : undefined;
    if (s) {
      name = s.name; shortName = s.shortName; color = s.color; icon = s.icon; teacher = s.teacher; room = s.room;
      notes = s.notes; bringText = s.bring.join(', '); links = s.links.map((l) => ({ ...l }));
      reminder = s.reminderMinutes === null ? 'global' : s.reminderMinutes < 0 ? 'off' : String(s.reminderMinutes);
    } else {
      name = ''; shortName = ''; color = SUBJECT_COLORS[app.data.subjects.length % SUBJECT_COLORS.length].hex; icon = 'book';
      teacher = ''; room = ''; notes = ''; bringText = ''; links = []; reminder = 'global';
    }
    error = '';
    confirmDelete = false;
  });

  function reminderValue(): number | null {
    if (reminder === 'global') return null;
    if (reminder === 'off') return -1;
    const n = Number(reminder);
    return Number.isFinite(n) ? n : null;
  }

  function addLink() {
    links = [...links, { id: uid('link'), label: '', url: '' }];
  }

  function removeLink(id: string) {
    links = links.filter((l) => l.id !== id);
  }

  function save() {
    if (!name.trim()) { error = tr('Give the subject a name first.'); return; }
    if (!color) color = SUBJECT_COLORS[0].hex;
    const payload: Omit<Subject, 'id'> & { id?: string } = {
      ...(subjectId ? { id: subjectId } : {}),
      name: name.trim(), shortName: shortName.trim(), color, icon, teacher: teacher.trim(), room: room.trim(), notes: notes.trim(),
      links: links.map((l) => ({ ...l })), bring: bringText.split(/[,\n;]+/).map((s) => s.trim()).filter(Boolean),
      reminderMinutes: reminderValue()
    };
    const id = app.saveSubject(payload);
    error = '';
    if (onSaved) {
      app.closePanel();
      onSaved(id);
    }
  }

  function remove() {
    if (!subjectId) return;
    if (!confirmDelete) { confirmDelete = true; return; }
    app.deleteSubject(subjectId);
    if (onDeleted) onDeleted();
  }
</script>

<div class="subject-editor">
  <div class="preview-row">
    <div class="preview-card" style={`--sc: ${subjectColor(color)};`}>
      <span class="preview-icon"><Icon name={icon} size={18} /></span>
      <div class="preview-text">
        <div class="preview-name truncate">{name.trim() || tr('Subject name')}</div>
        <div class="preview-meta truncate">{shortName.trim() || tr('Short')} {teacher.trim() ? '· ' + teacher.trim() : ''} {room.trim() ? '· ' + room.trim() : ''}</div>
      </div>
    </div>
  </div>

  <div class="grid-2">
    <div class="field">
      <label for="se-name">{tr('Name')}</label>
      <input id="se-name" class="input" bind:value={name} placeholder="Toán học" maxlength="60" />
    </div>
    <div class="field">
      <label for="se-short">{tr('Short name')}</label>
      <input id="se-short" class="input" bind:value={shortName} placeholder="Toán" maxlength="14" />
    </div>
  </div>

  <div class="field">
    <label>{tr('Color')}</label>
    <div class="swatches" role="group" aria-label={tr('Subject color')}>
      {#each SUBJECT_COLORS as option (option.hex)}
        <button
          class="swatch" class:active={color === option.hex}
          style={`--sc: ${subjectColor(option.hex)};`}
          onclick={() => (color = option.hex)}
          title={option.name}
          aria-label={option.name}
          aria-pressed={color === option.hex}
        ></button>
      {/each}
    </div>
  </div>

  <div class="field">
    <label>{tr('Icon')}</label>
    <div class="icon-grid" role="group" aria-label={tr('Subject icon')}>
      {#each ICON_OPTIONS as option (option)}
        <button class="icon-option" class:active={icon === option} onclick={() => (icon = option)} title={option} aria-label={option} aria-pressed={icon === option}>
          <Icon name={option} size={18} />
        </button>
      {/each}
    </div>
  </div>

  <div class="grid-2">
    <div class="field">
      <label for="se-teacher">{tr('Teacher')}</label>
      <input id="se-teacher" class="input" bind:value={teacher} placeholder="Cô Lan" maxlength="60" />
    </div>
    <div class="field">
      <label for="se-room">{tr('Room')}</label>
      <input id="se-room" class="input" bind:value={room} placeholder="A201" maxlength="40" />
    </div>
  </div>

  <div class="field">
    <div class="field-label-row">
      <label class="field-label" for="se-bring">{tr('What to bring')}</label>
      <HelpTip text={tr('Separate items with commas. They appear in reminders and in “Pack for tomorrow”.')} />
    </div>
    <input id="se-bring" class="input" bind:value={bringText} placeholder={tr('Calculator, Ruler, Notebook')} />
  </div>

  <div class="field">
    <label for="se-reminder">{tr('Class reminder')}</label>
    <select id="se-reminder" class="select" bind:value={reminder}>
      <option value="global">{tr('Use the global reminder ({n} min before)', { n: app.data.settings.reminderLeadMinutes })}</option>
      <option value="off">{tr('No reminder for this subject')}</option>
      <option value="5">{tr('{n} minutes before', { n: 5 })}</option>
      <option value="10">{tr('{n} minutes before', { n: 10 })}</option>
      <option value="15">{tr('{n} minutes before', { n: 15 })}</option>
      <option value="30">{tr('{n} minutes before', { n: 30 })}</option>
      <option value="60">{tr('1 hour before')}</option>
    </select>
  </div>

  <div class="field">
    <label for="se-notes">{tr('Notes')}</label>
    <textarea id="se-notes" class="textarea" rows="3" bind:value={notes} placeholder={tr('How to study, what the teacher expects…')}></textarea>
  </div>

  <div class="field">
    <div class="row between">
      <span class="field-label-row">
        <span class="field-label">{tr('Links')}</span>
        <HelpTip text={tr('Add a website, quiz or document link for this subject.')} />
      </span>
      <button class="btn xs ghost" onclick={addLink}><Icon name="plus" size={18} /> {tr('Add link')}</button>
    </div>
    {#if links.length === 0}
      <span class="hint">{tr('No links yet.')}</span>
    {:else}
      <div class="link-editor">
        {#each links as link (link.id)}
          <div class="link-row">
            <input class="input sm" bind:value={link.label} placeholder={tr('Label')} aria-label={tr('Link label')} />
            <input class="input sm" bind:value={link.url} placeholder="https://…" aria-label={tr('Link address')} />
            <button class="btn icon sm ghost" onclick={() => removeLink(link.id)} aria-label={tr('Remove link')} title={tr('Remove link')}><Icon name="x" size={18} /></button>
          </div>
        {/each}
      </div>
    {/if}
  </div>

  {#if error}<div class="error-text" role="alert">{error}</div>{/if}

  <div class="editor-actions">
    {#if subjectId}
      <button class="btn sm danger" onclick={remove} title={tr('Delete this subject and all its classes')}>
        <Icon name="trash" size={18} /> {confirmDelete ? tr('Click again to delete') : tr('Delete subject')}
      </button>
    {/if}
    <span class="grow"></span>
    {#if onclose}<button class="btn sm ghost" onclick={onclose}>{tr('Cancel')}</button>{/if}
    <button class="btn sm primary" onclick={save}><Icon name="check" size={18} /> {subjectId ? tr('Save subject') : tr('Add subject')}</button>
  </div>
</div>

<style>
  .subject-editor {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .preview-row {
    display: flex;
  }
  .preview-card {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    max-width: 300px;
    padding: 9px 12px;
    border-radius: 8px;
    background: var(--card);
    color: var(--text);
    border: 1px solid var(--line);
    border-left: 3px solid var(--sc, var(--line-strong));
  }
  .preview-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border-radius: 8px;
    background: var(--raised);
    color: var(--sc, var(--text));
    flex: 0 0 32px;
  }
  .preview-text {
    min-width: 0;
  }
  .preview-name {
    font-size: 14px;
    font-weight: 600;
  }
  .preview-meta {
    font-size: 12px;
    font-weight: 400;
    color: var(--muted);
  }
  .swatches {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .swatch {
    width: 32px;
    height: 32px;
    border-radius: 8px;
    background: var(--sc);
    border: 2px solid transparent;
    background-clip: padding-box;
  }
  .swatch:hover {
    border-color: var(--line-strong);
  }
  .swatch.active {
    border-color: var(--text);
  }
  .field-label-row {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
  }
  .icon-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .icon-option {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: var(--card);
    color: var(--sub);
  }
  .icon-option:hover {
    background: var(--raised);
    color: var(--text);
  }
  .icon-option.active {
    background: var(--raised);
    color: var(--text);
    border-color: var(--text);
  }
  .link-editor {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .link-row {
    display: grid;
    grid-template-columns: 0.8fr 1.2fr auto;
    gap: 6px;
    align-items: center;
  }
  .link-row .btn.icon {
    width: 36px;
    min-width: 36px;
    flex-basis: 36px;
    min-height: 36px;
  }
  .editor-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }
  .editor-actions .grow {
    flex: 1 1 auto;
  }
  .editor-actions .btn {
    min-height: 40px;
  }
</style>
