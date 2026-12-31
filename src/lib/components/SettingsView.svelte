<script lang="ts">
  import { onMount } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { app, IDLE_TIMEOUT_OPTIONS } from '$lib/state.svelte';
  import { isTauri } from '$lib/platform';
  import { AI_DEFAULT_BASE_URL, AI_DEFAULT_MODEL, aiErrorMessage } from '$lib/ai-import';
  import type { SettingsTab } from '$lib/state.svelte';
  import { DAY_NAMES, addDays, clamp, fmtBytes, todayISO, uid } from '$lib/date';
  import { exportClassesCSV, exportStateJSON, exportTimetableICS } from '$lib/io';
  import { subjectColor } from '$lib/colors';
  import { t } from '$lib/i18n';
  import type { BellSchedule, Exam, Holiday, Period, Term, TimetableView, ToggleMode, ThemeMode, Weekday } from '$lib/types';
  import Icon from './Icon.svelte';
  import SubjectEditor from './SubjectEditor.svelte';
  import Modal from './Modal.svelte';

  const settingsPages: { id: SettingsTab; group: 'School' | 'App'; label: string; description: string }[] = [
    { id: 'schedule', group: 'School', label: 'Terms & bells', description: 'Manage terms, period times and which schedules run each day.' },
    { id: 'subjects', group: 'School', label: 'Subjects', description: 'Set names, colours, teachers, rooms, reminders and study notes.' },
    { id: 'planner', group: 'School', label: 'Exams & holidays', description: 'Track upcoming exams and dates when classes pause.' },
    { id: 'appearance', group: 'App', label: 'Appearance', description: 'Choose Scaphe’s language, theme, accent and timetable layout.' },
    { id: 'reminders', group: 'App', label: 'Reminders', description: 'Choose class notifications and quiet hours.' },
    { id: 'focus', group: 'App', label: 'Focus', description: 'Manage focus messages and rotation.' },
    { id: 'general', group: 'App', label: 'General', description: 'Set startup, tray behavior and the global quick-add shortcut.' },
    { id: 'performance', group: 'App', label: 'Background & Performance', description: 'Choose when Scaphe releases a hidden WebView.' },
    { id: 'aiImport', group: 'App', label: 'AI import', description: 'Configure the provider used only when you request an AI timetable import.' },
    { id: 'data', group: 'App', label: 'Data', description: 'Backups, imports, exports and local storage.' }
  ];
  const settingsGroups = ['School', 'App'] as const;
  let currentSettingsPage = $derived(settingsPages.find((page) => page.id === app.settingsTab) ?? settingsPages[0]);
  let s = $derived(app.data.settings);
  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  const DEFAULT_ACCENT_HUE = 305;
  let accentDraft = $state(app.data.settings.accentHue ?? DEFAULT_ACCENT_HUE);
  $effect(() => {
    accentDraft = app.data.settings.accentHue ?? DEFAULT_ACCENT_HUE;
  });
  // Put the saved hue back if the user leaves the page with an unsaved preview.
  $effect(() => () => app.previewAccent(app.data.settings.accentHue ?? DEFAULT_ACCENT_HUE));

  // ---------------- Subjects ----------------
  let selectedSubjectId = $state<string | null>(app.data.subjects[0]?.id ?? null);
  let subjectDialogOpen = $state(false);
  let dialogSubjectId = $state<string | null>(null);

  $effect(() => {
    const req = app.subjectEditorRequest;
    if (!req) return;
    dialogSubjectId = req.subjectId ?? null;
    if (dialogSubjectId) selectedSubjectId = dialogSubjectId;
    subjectDialogOpen = true;
    app.subjectEditorRequest = null;
  });

  function openNewSubject() {
    dialogSubjectId = null;
    subjectDialogOpen = true;
  }
  function editSubject(id: string) {
    selectedSubjectId = id;
    dialogSubjectId = id;
    subjectDialogOpen = true;
  }
  function closeSubjectDialog() {
    subjectDialogOpen = false;
    app.subjectEditorRequest = null;
  }
  function subjectSaved(id: string) {
    selectedSubjectId = id;
    closeSubjectDialog();
    app.notify('Subject saved.');
  }
  function subjectDeleted() {
    selectedSubjectId = app.data.subjects[0]?.id ?? null;
    closeSubjectDialog();
  }

  // ---------------- Terms ----------------
  let termEditor = $state<string | 'new' | null>(null);
  let termName = $state('');
  let termStart = $state('');
  let termEnd = $state('');
  let termWeekMode = $state<'every' | 'ab'>('every');
  let termAbStart = $state<'A' | 'B'>('A');

  function openNewTerm() {
    const active = app.activeTerm;
    termEditor = 'new';
    termName = `Term ${app.data.terms.length + 1}`;
    termStart = active ? addDays(active.endDate, 1) : todayISO();
    termEnd = active ? addDays(active.endDate, 7 * 18) : addDays(todayISO(), 7 * 18);
    termWeekMode = 'every';
    termAbStart = 'A';
  }
  function openEditTerm(t: Term) {
    termEditor = t.id;
    termName = t.name; termStart = t.startDate; termEnd = t.endDate; termWeekMode = t.weekMode; termAbStart = t.abStart;
  }
  function saveTerm() {
    if (!termName.trim()) { app.notify('Give the term a name.'); return; }
    if (!termStart || !termEnd) { app.notify('Pick a start and end date for the term.'); return; }
    if (termEnd < termStart) { app.notify('The end date must be after the start date.'); return; }
    if (termEditor === 'new') app.addTerm({ name: termName.trim(), startDate: termStart, endDate: termEnd, weekMode: termWeekMode, abStart: termAbStart });
    else if (termEditor) {
      app.updateTerm(termEditor, { name: termName.trim(), startDate: termStart, endDate: termEnd, weekMode: termWeekMode, abStart: termAbStart });
      app.notify('Term saved.');
    }
    termEditor = null;
  }

  // ---------------- Bell schedules ----------------
  let editScheduleId = $state<string | null>(null);
  let deleteSchedArmed = $state(false);
  let sched = $derived.by<BellSchedule | undefined>(() => {
    return app.data.bellSchedules.find((b) => b.id === editScheduleId) ??
      app.data.bellSchedules.find((b) => b.id === s.defaultScheduleId) ?? app.data.bellSchedules[0];
  });
  let schedDays = $derived(sched ? DAY_NAMES.filter((_, i) => (app.data.scheduleAssignments.weekdays[String(i + 1)] ?? '') === sched!.id) : []);

  let genStart = $state('07:30');
  let genClassMin = $state(45);
  let genShort = $state(5);
  let genLongAfter = $state(4);
  let genLong = $state(15);
  let genCount = $state(10);
  let genError = $state('');

  function chooseSchedule(e: Event) {
    editScheduleId = (e.currentTarget as HTMLSelectElement).value;
    deleteSchedArmed = false;
    genError = '';
  }
  function addSchedule() {
    const id = app.addBellSchedule();
    editScheduleId = id;
    deleteSchedArmed = false;
    app.notify('Bell schedule added. Rename it and adjust its periods.');
  }
  function removeSchedule() {
    if (!sched) return;
    if (!deleteSchedArmed) { deleteSchedArmed = true; return; }
    const id = sched.id;
    app.deleteBellSchedule(id);
    deleteSchedArmed = false;
    editScheduleId = null;
  }
  function updatePeriodField(p: Period, field: 'label' | 'start' | 'end', value: string) {
    if (!sched) return;
    app.updatePeriod(sched.id, p.id, { [field]: value });
  }
  function generate() {
    if (!sched) return;
    if (genClassMin < 20 || genClassMin > 120 || genShort < 0 || genLong < 0 || genLongAfter < 1 || genCount < 1 || genCount > 16) {
      genError = 'Check the values: class 20–120 min, breaks 0–45 min, long break after 1–8 periods, 1–16 periods.';
      return;
    }
    genError = '';
    app.generatePeriods(sched.id, { start: genStart || '07:30', classMin: genClassMin, shortBreak: genShort, longAfter: genLongAfter, longBreak: genLong, count: genCount });
    app.notify('Periods generated. Check the times and labels.');
  }

  // ---------------- Weekday and date schedule assignments ----------------
  let overrideDate = $state(addDays(todayISO(), 1));
  let overrideScheduleId = $state('');
  let overrideError = $state('');
  let dateOverrides = $derived(Object.entries(app.data.scheduleAssignments.dates).sort(([a], [b]) => a.localeCompare(b)));

  function setWeekday(day: Weekday, value: string) {
    app.setWeekdaySchedule(day, value || null);
  }
  function addOverride() {
    if (!overrideDate) { overrideError = 'Pick a date.'; return; }
    if (!overrideScheduleId) { overrideError = 'Pick a bell schedule for that date.'; return; }
    overrideError = '';
    app.setDateSchedule(overrideDate, overrideScheduleId);
    app.notify('Date schedule saved.');
  }
  function scheduleName(id: string): string {
    return app.data.bellSchedules.find((b) => b.id === id)?.name ?? 'Missing schedule';
  }

  // ---------------- Holidays ----------------
  let holidayEditor = $state<string | 'new' | null>(null);
  let hName = $state('');
  let hStart = $state('');
  let hEnd = $state('');
  let hNoReminders = $state(true);
  let holidaysSorted = $derived(app.data.holidays.slice().sort((a, b) => a.startDate.localeCompare(b.startDate)));

  function startHoliday(h: Holiday | null) {
    holidayEditor = h ? h.id : 'new';
    hName = h?.name ?? '';
    hStart = h?.startDate ?? todayISO();
    hEnd = h?.endDate ?? todayISO();
    hNoReminders = h?.noReminders ?? true;
  }
  function saveHoliday() {
    if (!hName.trim()) { app.notify('Give the day off a name.'); return; }
    if (!hStart || !hEnd) { app.notify('Pick the first and last day of the break.'); return; }
    app.saveHoliday({
      id: holidayEditor === 'new' || !holidayEditor ? uid('hol') : holidayEditor,
      name: hName.trim(), startDate: hStart, endDate: hEnd, noReminders: hNoReminders
    });
    holidayEditor = null;
  }

  // ---------------- Exams ----------------
  let examEditor = $state<string | 'new' | null>(null);
  let eTitle = $state('');
  let eSubjectId = $state('');
  let eDate = $state('');
  let eTime = $state('08:00');
  let eRoom = $state('');
  let eNotes = $state('');
  let examsSorted = $derived(app.data.exams.slice().sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)));

  function startExam(exam: Exam | null) {
    examEditor = exam ? exam.id : 'new';
    eTitle = exam?.title ?? '';
    eSubjectId = exam?.subjectId ?? app.data.subjects[0]?.id ?? '';
    eDate = exam?.date ?? addDays(todayISO(), 7);
    eTime = exam?.time ?? '08:00';
    eRoom = exam?.room ?? '';
    eNotes = exam?.notes ?? '';
  }
  function saveExam() {
    if (!eTitle.trim()) { app.notify('Give the exam a title.'); return; }
    if (!eDate) { app.notify('Pick the exam date.'); return; }
    app.saveExam({
      id: examEditor === 'new' || !examEditor ? uid('exam') : examEditor,
      title: eTitle.trim(), subjectId: eSubjectId, date: eDate, time: eTime || '08:00', room: eRoom.trim(), notes: eNotes.trim()
    });
    examEditor = null;
  }

  // ---------------- Preferences ----------------
  let hotkeyDraft = $state(app.data.settings.quickAddHotkey);
  let hotkeyMessage = $state('');
  let exporting = $state(false);

  function saveHotkey() {
    const value = hotkeyDraft.trim() || 'CommandOrControl+Shift+Space';
    hotkeyDraft = value;
    app.updateSettings({ quickAddHotkey: value });
    hotkeyMessage = 'Saved. Press it from any app to open Quick add.';
  }

  async function runExport(fn: () => Promise<void>) {
    if (exporting) return;
    exporting = true;
    try { await fn(); }
    catch (err) { app.notify('Export failed: ' + String(err)); }
    finally { exporting = false; }
  }

  // ---------------- AI import settings ----------------
  let apiKeyDraft = $state('');
  let keyStatus = $state(false);
  let keyBusy = $state(false);
  let testing = $state(false);
  let testMessage = $state('');
  let testOk = $state(false);

  async function refreshKeyStatus(): Promise<void> {
    if (!isTauri()) { keyStatus = false; return; }
    try { keyStatus = await invoke<boolean>('ai_key_status'); } catch { keyStatus = false; }
  }
  onMount(() => { void refreshKeyStatus(); });

  async function saveAiKey(): Promise<void> {
    const key = apiKeyDraft.trim();
    if (!key || keyBusy) return;
    if (!isTauri()) { app.notify('AI import works in the Windows app.'); return; }
    keyBusy = true;
    testMessage = '';
    testOk = false;
    try {
      await invoke('ai_save_key', { key });
      apiKeyDraft = '';
      await refreshKeyStatus();
      app.notify('API key saved in Windows Credential Manager.');
    } catch (err) {
      app.notify('Could not save the key: ' + aiErrorMessage(err));
    } finally {
      keyBusy = false;
    }
  }

  async function clearAiKey(): Promise<void> {
    if (keyBusy || !isTauri()) return;
    keyBusy = true;
    testMessage = '';
    testOk = false;
    try {
      await invoke('ai_clear_key');
      await refreshKeyStatus();
      app.notify('API key removed from Windows Credential Manager.');
    } catch (err) {
      app.notify('Could not remove the key: ' + aiErrorMessage(err));
    } finally {
      keyBusy = false;
    }
  }

  async function testAiConnection(): Promise<void> {
    if (testing || keyBusy) return;
    if (!isTauri()) { testOk = false; testMessage = 'AI import works in the Windows app.'; return; }
    testing = true;
    testMessage = '';
    testOk = false;
    try {
      await invoke('ai_test_connection', { baseUrl: s.aiBaseUrl, model: s.aiModel });
      testOk = true;
      testMessage = 'Connection works.';
    } catch (err) {
      testOk = false;
      testMessage = aiErrorMessage(err);
    } finally {
      testing = false;
    }
  }

  const viewOptions: { id: TimetableView; label: string }[] = [
    { id: 'week', label: 'Week' }, { id: 'day', label: 'Day' }, { id: 'twoweek', label: '2 weeks' }, { id: 'month', label: 'Month' }
  ];
  const themeOptions: { id: ThemeMode; label: string }[] = [
    { id: 'system', label: 'Follow Windows' }, { id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }
  ];
  const toggleOptions: { id: ToggleMode; label: string }[] = [
    { id: 'system', label: 'Follow Windows' }, { id: 'on', label: 'On' }, { id: 'off', label: 'Off' }
  ];
</script>

<div class="settings-view">
  <aside class="settings-nav" aria-label={tr('Settings sections')}>
    <h1>{tr('Settings')}</h1>
    <div class="settings-nav-list">
      {#each settingsGroups as group (group)}
        <section class="settings-nav-group" aria-label={tr(group)}>
          <h2>{tr(group)}</h2>
          {#each settingsPages.filter((page) => page.group === group) as page (page.id)}
            <button
              class="settings-tab"
              class:active={app.settingsTab === page.id}
              aria-current={app.settingsTab === page.id ? 'page' : undefined}
              onclick={() => app.setSettingsTab(page.id)}
            >
              {tr(page.label)}
            </button>
          {/each}
        </section>
      {/each}
    </div>
  </aside>
  <main class="settings-content">
    <div class="settings-inner">
      <header class="settings-page-head">
        <h2>{tr(currentSettingsPage.label)}</h2>
        <p class="hint">{tr(currentSettingsPage.description)}</p>
      </header>

    {#if app.settingsTab === 'schedule'}
      <div class="tab-body">
        <!-- TERMS -->
        <section class="settings-section">
          <div class="section-head">
            <div class="section-titles">
              <h3>{tr('Terms')}</h3>
              <p class="hint">{tr('Each term has its own timetable. Week A / Week B terms alternate every week from the term start.')}</p>
            </div>
            <button class="btn sm soft" onclick={openNewTerm}><Icon name="plus" size={18} /> {tr('New term')}</button>
          </div>

          <div class="item-list">
            {#each app.data.terms as t (t.id)}
              <div class="item-row" class:selected={t.id === app.data.activeTermId}>
                <div class="row-main">
                  <div class="row-title">
                    {t.name}
                    {#if t.id === app.data.activeTermId}<span class="chip accent">{tr('Active')}</span>{/if}
                    {#if t.archived}<span class="chip outline">{tr('Archived')}</span>{/if}
                    {#if t.weekMode === 'ab'}<span class="chip">A/B {tr('weeks')}</span>{/if}
                  </div>
                  <div class="hint"><span class="mono">{t.startDate} → {t.endDate}</span>{t.weekMode === 'ab' ? ` · ${t.abStart === 'A' ? tr('Week A starts first') : tr('Week B starts first')}` : ''}</div>
                </div>
                <div class="row-actions">
                  <button class="btn xs ghost" onclick={() => openEditTerm(t)} title={tr('Edit term name, dates and week mode')}><Icon name="edit" size={18} /> {tr('Edit')}</button>
                  {#if t.id !== app.data.activeTermId}
                    <button class="btn xs" onclick={() => app.setActiveTerm(t.id)} title={t.archived ? tr('View this archived term') : tr('Switch to this term')}>{t.archived ? tr('View') : tr('Use')}</button>
                  {/if}
                  <button class="btn xs ghost" onclick={() => app.archiveTerm(t.id, !t.archived)} title={t.archived ? tr('Restore term') : tr('Archive term and keep it')}>
                    <Icon name={t.archived ? 'rotate-ccw' : 'archive'} size={18} /> {t.archived ? tr('Restore') : tr('Archive')}
                  </button>
                </div>
              </div>
            {/each}
          </div>

          {#if termEditor !== null}
            <div class="editor-panel">
              <div class="row between">
                <span class="editor-title">{termEditor === 'new' ? tr('New term') : tr('Edit term')}</span>
                <button class="btn icon xs ghost" onclick={() => (termEditor = null)} aria-label={tr('Close term editor')}><Icon name="x" size={18} /></button>
              </div>
              <div class="form-grid three">
                <div class="field span-2"><label for="te-name">{tr('Name')}</label><input id="te-name" class="input sm" bind:value={termName} maxlength="40" placeholder={tr('e.g. Term 2')} /></div>
                <div class="field"><label for="te-start">{tr('First day')}</label><input id="te-start" class="input sm" type="date" bind:value={termStart} /></div>
                <div class="field"><label for="te-end">{tr('Last day')}</label><input id="te-end" class="input sm" type="date" bind:value={termEnd} /></div>
                <div class="field"><label for="te-mode">{tr('Weeks')}</label><select id="te-mode" class="select sm" bind:value={termWeekMode}><option value="every">{tr('Same every week')}</option><option value="ab">{tr('Alternate A / B weeks')}</option></select></div>
                {#if termWeekMode === 'ab'}
                  <div class="field"><label for="te-ab">{tr('First week')}</label><select id="te-ab" class="select sm" bind:value={termAbStart}><option value="A">{tr('Week A')}</option><option value="B">{tr('Week B')}</option></select></div>
                {/if}
              </div>
              {#if termEditor === 'new'}<p class="hint">{tr('A new term starts with an empty timetable. Your subjects are shared across terms.')}</p>{/if}
              <div class="row end">
                <button class="btn sm ghost" onclick={() => (termEditor = null)}>{tr('Cancel')}</button>
                <button class="btn sm primary" onclick={saveTerm}><Icon name="check" size={18} /> {termEditor === 'new' ? tr('Add term') : tr('Save term')}</button>
              </div>
            </div>
          {/if}
        </section>

        <!-- BELL SCHEDULES -->
        <section class="settings-section">
          <div class="section-head">
            <div class="section-titles">
              <h3>{tr('Bell schedules and periods')}</h3>
              <p class="hint">{tr('A schedule is a list of periods with start and end times. Use “Short day” for early-finish days.')}</p>
            </div>
            <button class="btn sm soft" onclick={addSchedule}><Icon name="plus" size={18} /> {tr('New schedule')}</button>
          </div>

          {#if sched}
            <div class="row wrap sched-top">
              <div class="field sched-select">
                <label for="sched-pick">{tr('Schedule to edit')}</label>
                <select id="sched-pick" class="select sm" value={sched.id} onchange={chooseSchedule}>
                  {#each app.data.bellSchedules as b (b.id)}
                    <option value={b.id}>{b.name}{b.id === s.defaultScheduleId ? ' · ' + tr('default') : ''}</option>
                  {/each}
                </select>
              </div>
              <div class="field grow">
                <label for="sched-name">{tr('Name')}</label>
                <input id="sched-name" class="input sm" value={sched.name} maxlength="40" onchange={(e) => app.renameBellSchedule(sched!.id, e.currentTarget.value)} placeholder={tr('e.g. Normal day')} />
              </div>
              <button class="btn sm danger sched-delete" onclick={removeSchedule} disabled={app.data.bellSchedules.length <= 1} title={app.data.bellSchedules.length <= 1 ? tr('Keep at least one schedule') : tr('Delete this bell schedule')}>
                <Icon name="trash" size={18} /> {deleteSchedArmed ? tr('Click again to delete') : tr('Delete schedule')}
              </button>
            </div>
            <p class="hint">{sched.id === s.defaultScheduleId ? tr('This is the default schedule for days without their own setting.') : tr('Used on:') + ' '}{schedDays.length && sched.id === s.defaultScheduleId ? tr('Set for {days}. Other days use it as the default.', { days: schedDays.join(', ') }) : schedDays.length ? schedDays.join(', ') : sched.id === s.defaultScheduleId ? '' : tr('No weekday uses it yet — set it below.')}</p>

            <div class="periods">
              <div class="period-row period-head">
                <span>{tr('Label')}</span><span>{tr('Starts')}</span><span>{tr('Ends')}</span><span>{tr('Duration')}</span><span></span>
              </div>
              {#each sched.periods as p, i (p.id)}
                <div class="period-row">
                  <input class="input sm" value={p.label} maxlength="10" aria-label={tr('Period {n} label', { n: i + 1 })} onchange={(e) => updatePeriodField(p, 'label', e.currentTarget.value)} />
                  <input class="input sm" type="time" value={p.start} aria-label={tr('Period {n} start time', { n: i + 1 })} onchange={(e) => updatePeriodField(p, 'start', e.currentTarget.value)} />
                  <input class="input sm" type="time" value={p.end} aria-label={tr('Period {n} end time', { n: i + 1 })} onchange={(e) => updatePeriodField(p, 'end', e.currentTarget.value)} />
                  <span class="period-dur">{(() => { const a = p.start.split(':').map(Number); const b = p.end.split(':').map(Number); const m = (b[0] * 60 + b[1]) - (a[0] * 60 + a[1]); return m > 0 ? `${m} ${tr('min')}` : '—'; })()}</span>
                  <span class="row-actions tight">
                    <button class="btn icon xs ghost" onclick={() => app.reorderPeriod(sched!.id, i, i - 1)} disabled={i === 0} title={tr('Move period up')} aria-label={tr('Move period up')}><Icon name="arrow-up" size={18} /></button>
                    <button class="btn icon xs ghost" onclick={() => app.reorderPeriod(sched!.id, i, i + 1)} disabled={i === sched.periods.length - 1} title={tr('Move period down')} aria-label={tr('Move period down')}><Icon name="arrow-down" size={18} /></button>
                    <button class="btn icon xs ghost" onclick={() => app.deletePeriod(sched!.id, i)} title={tr('Delete period')} aria-label={tr('Delete period {p}', { p: p.label })}><Icon name="trash" size={18} /></button>
                  </span>
                </div>
              {/each}
              {#if sched.periods.length === 0}
                <div class="empty small-empty"><span>{tr('No periods yet. Add one by one, or generate a full day below.')}</span></div>
              {/if}
            </div>
            <div class="row wrap">
              <button class="btn sm" onclick={() => { if (sched) app.addPeriod(sched.id); }}><Icon name="plus" size={18} /> {tr('Add period')}</button>
            </div>

            <div class="editor-panel">
              <span class="editor-title">{tr('Generate a day of periods')}</span>
              <div class="gen-grid">
                <div class="field"><label for="gen-start">{tr('First start')}</label><input id="gen-start" class="input sm" type="time" bind:value={genStart} /></div>
                <div class="field"><label for="gen-class">{tr('Class min')}</label><input id="gen-class" class="input sm" type="number" min="20" max="120" bind:value={genClassMin} /></div>
                <div class="field"><label for="gen-short">{tr('Short break')}</label><input id="gen-short" class="input sm" type="number" min="0" max="45" bind:value={genShort} /></div>
                <div class="field"><label for="gen-long-after">{tr('Long break after')}</label><input id="gen-long-after" class="input sm" type="number" min="1" max="8" bind:value={genLongAfter} /></div>
                <div class="field"><label for="gen-long">{tr('Long break min')}</label><input id="gen-long" class="input sm" type="number" min="0" max="90" bind:value={genLong} /></div>
                <div class="field"><label for="gen-count">{tr('Periods')}</label><input id="gen-count" class="input sm" type="number" min="1" max="16" bind:value={genCount} /></div>
              </div>
              {#if genError}<div class="error-text" role="alert">{genError}</div>{/if}
              <div class="row between wrap">
                <span class="hint">{tr('This replaces the periods in “{name}”. You can undo with Ctrl+Z.', { name: sched.name })}</span>
                <button class="btn sm soft" onclick={generate}><Icon name="sparkles" size={18} /> {tr('Generate periods')}</button>
              </div>
            </div>
          {/if}
        </section>

        <!-- ASSIGNMENTS -->
        <section class="settings-section">
          <div class="section-head">
            <div class="section-titles">
              <h3>{tr('Which schedule runs each day')}</h3>
              <p class="hint">{tr('Pick a schedule per weekday. Add a date override for a single short day or exam day.')}</p>
            </div>
          </div>
          <div class="assign-grid">
            <div class="stack tight">
              <span class="section-title">{tr('Weekdays')}</span>
              {#each DAY_NAMES as dayName, i (dayName)}
                <div class="assign-row">
                  <span class="assign-day">{app.lang === 'vi' ? ['Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy', 'Chủ Nhật'][i] : dayName}</span>
                  <select
                    class="select sm assign-select"
                    aria-label={tr('Bell schedule for {day}', { day: app.lang === 'vi' ? ['Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy', 'Chủ Nhật'][i] : dayName })}
                    value={app.data.scheduleAssignments.weekdays[String(i + 1)] ?? ''}
                    onchange={(e) => setWeekday((i + 1) as Weekday, e.currentTarget.value)}
                  >
                    <option value="">{tr('Default')} ({scheduleName(s.defaultScheduleId)})</option>
                    {#each app.data.bellSchedules as b (b.id)}
                      <option value={b.id}>{b.name}</option>
                    {/each}
                  </select>
                </div>
              {/each}
            </div>
            <div class="stack tight">
              <span class="section-title">{tr('Date overrides')}</span>
              <div class="override-add">
                <input class="input sm" type="date" bind:value={overrideDate} aria-label={tr('Override date')} />
                <select class="select sm" bind:value={overrideScheduleId} aria-label={tr('Schedule for this date')}>
                  <option value="">{tr('Pick a schedule…')}</option>
                  {#each app.data.bellSchedules as b (b.id)}
                    <option value={b.id}>{b.name}</option>
                  {/each}
                </select>
                <button class="btn sm soft" onclick={addOverride}><Icon name="plus" size={18} /> {tr('Add')}</button>
              </div>
              {#if overrideError}<div class="error-text" role="alert">{overrideError}</div>{/if}
              {#if dateOverrides.length === 0}
                <p class="hint">{tr('No date overrides. Every date follows its weekday setting or the default schedule.')}</p>
              {:else}
                <div class="override-list">
                  {#each dateOverrides as [date, id] (date)}
                    <div class="override-row">
                      <span class="strong small">{date}</span>
                      <span class="hint grow truncate">{scheduleName(id)}</span>
                      <button class="btn icon xs ghost" onclick={() => app.setDateSchedule(date, null)} title={tr('Remove override')} aria-label={tr('Remove override for {date}', { date })}><Icon name="x" size={18} /></button>
                    </div>
                  {/each}
                </div>
              {/if}
            </div>
          </div>
        </section>
      </div>

    {:else if app.settingsTab === 'subjects'}
      <div class="tab-body">
        <section class="settings-section">
          <div class="section-head">
            <div class="section-titles">
              <h3>{tr('Your subjects')}</h3>
              <p class="hint">{tr('Subject names can be in any language, including Vietnamese with full accents. Color, teacher, room, what to bring and links apply to every class of that subject.')}</p>
            </div>
            <button class="btn sm soft" onclick={openNewSubject}><Icon name="plus" size={18} /> {tr('Add subject')}</button>
          </div>
          {#if app.data.subjects.length === 0}
            <div class="empty small-empty"><span>{tr('No subjects yet. Add one to start building your timetable.')}</span></div>
          {:else}
            <div class="item-list">
              {#each app.data.subjects as subject (subject.id)}
                <div class="item-row" class:selected={selectedSubjectId === subject.id}>
                  <span class="subject-avatar" style={`--sc: ${subjectColor(subject.color)};`}><Icon name={subject.icon} size={18} /></span>
                  <div class="row-main">
                    <div class="row-title">{subject.name}{#if subject.shortName}<span class="short-name">{subject.shortName}</span>{/if}</div>
                    <div class="hint truncate">
                      {tr('{n} classes this term', { n: app.data.slots.filter((sl) => sl.subjectId === subject.id && sl.termId === app.activeTerm.id).length })}{subject.teacher ? ' · ' + subject.teacher : ''}{subject.room ? ' · ' + subject.room : ''}
                    </div>
                  </div>
                  <div class="row-actions">
                    <button class="btn xs ghost" onclick={() => editSubject(subject.id)} title={tr('Edit {name}', { name: subject.name })}><Icon name="edit" size={18} /> {tr('Edit')}</button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </section>
      </div>

    {:else if app.settingsTab === 'planner'}
      <div class="tab-body">
        <!-- HOLIDAYS -->
        <section class="settings-section">
          <div class="section-head">
            <div class="section-titles">
              <h3>{tr('Days off and holidays')}</h3>
              <p class="hint">{tr('Classes and reminders pause on these dates. Add a date range for a break.')}</p>
            </div>
            <button class="btn sm soft" onclick={() => startHoliday(null)}><Icon name="plus" size={18} /> {tr('Add day off')}</button>
          </div>
          {#if holidaysSorted.length === 0}
            <div class="empty small-empty"><span>{tr('No days off added yet. Use this for public holidays, school trips and exam days.')}</span></div>
          {:else}
            <div class="item-list">
              {#each holidaysSorted as h (h.id)}
                <div class="item-row">
                  <div class="row-main">
                    <div class="row-title">{h.name} {#if h.noReminders}<span class="chip outline">{tr('No reminders')}</span>{/if}</div>
                    <div class="hint mono">{h.startDate === h.endDate ? h.startDate : `${h.startDate} → ${h.endDate}`}</div>
                  </div>
                  <div class="row-actions">
                    <button class="btn xs ghost" onclick={() => startHoliday(h)}><Icon name="edit" size={18} /> {tr('Edit')}</button>
                    <button class="btn icon xs ghost" onclick={() => app.deleteHoliday(h.id)} title={tr('Delete day off')} aria-label={tr('Delete {name}', { name: h.name })}><Icon name="trash" size={18} /></button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
          {#if holidayEditor !== null}
            <div class="editor-panel">
              <div class="row between">
                <span class="editor-title">{holidayEditor === 'new' ? tr('New day off') : tr('Edit day off')}</span>
                <button class="btn icon xs ghost" onclick={() => (holidayEditor = null)} aria-label={tr('Close day off editor')}><Icon name="x" size={18} /></button>
              </div>
              <div class="form-grid three">
                <div class="field span-2"><label for="he-name">{tr('Name')}</label><input id="he-name" class="input sm" bind:value={hName} placeholder={tr('e.g. Mid-autumn break')} maxlength="60" /></div>
                <div class="field"><label for="he-start">{tr('First day')}</label><input id="he-start" class="input sm" type="date" bind:value={hStart} /></div>
                <div class="field"><label for="he-end">{tr('Last day')}</label><input id="he-end" class="input sm" type="date" bind:value={hEnd} /></div>
                <label class="checkbox span-2"><input type="checkbox" bind:checked={hNoReminders} /> {tr('Pause reminders on these dates')}</label>
              </div>
              <div class="row end">
                <button class="btn sm ghost" onclick={() => (holidayEditor = null)}>{tr('Cancel')}</button>
                <button class="btn sm primary" onclick={saveHoliday}><Icon name="check" size={18} /> {tr('Save day off')}</button>
              </div>
            </div>
          {/if}
        </section>

        <!-- EXAMS -->
        <section class="settings-section">
          <div class="section-head">
            <div class="section-titles">
              <h3>{tr('Exams')}</h3>
              <p class="hint">{tr('Exams show in Today and can be found with the search bar. Study tasks stay separate.')}</p>
            </div>
            <button class="btn sm soft" onclick={() => startExam(null)}><Icon name="plus" size={18} /> {tr('Add exam')}</button>
          </div>
          {#if examsSorted.length === 0}
            <div class="empty small-empty"><span>{tr('No exams added yet. Add one to see a countdown in Today.')}</span></div>
          {:else}
            <div class="item-list">
              {#each examsSorted as exam (exam.id)}
                <div class="item-row">
                  <div class="row-main">
                    <div class="row-title">
                      {exam.title}
                      {#if exam.subjectId}
                        <span class="subject-chip" style={`--sc: ${subjectColor(app.subject(exam.subjectId)?.color)};`}>
                          {app.subject(exam.subjectId)?.shortName ?? tr('Subject')}
                        </span>
                      {/if}
                    </div>
                    <div class="hint"><span class="mono">{exam.date} · {exam.time}</span>{exam.room ? ` · ${tr('Room')} ${exam.room}` : ''}{exam.notes ? ` · ${exam.notes}` : ''}</div>
                  </div>
                  <div class="row-actions">
                    <button class="btn xs ghost" onclick={() => startExam(exam)}><Icon name="edit" size={18} /> {tr('Edit')}</button>
                    <button class="btn icon xs ghost" onclick={() => app.deleteExam(exam.id)} title={tr('Delete exam')} aria-label={tr('Delete {name}', { name: exam.title })}><Icon name="trash" size={18} /></button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
          {#if examEditor !== null}
            <div class="editor-panel">
              <div class="row between">
                <span class="editor-title">{examEditor === 'new' ? tr('New exam') : tr('Edit exam')}</span>
                <button class="btn icon xs ghost" onclick={() => (examEditor = null)} aria-label={tr('Close exam editor')}><Icon name="x" size={18} /></button>
              </div>
              <div class="form-grid three">
                <div class="field span-2"><label for="ee-title">{tr('Title')}</label><input id="ee-title" class="input sm" bind:value={eTitle} placeholder={tr('e.g. Mid-term test')} maxlength="80" /></div>
                <div class="field"><label for="ee-subject">{tr('Subject')}</label><select id="ee-subject" class="select sm" bind:value={eSubjectId}><option value="">{tr('No subject')}</option>{#each app.data.subjects as subject (subject.id)}<option value={subject.id}>{subject.name}</option>{/each}</select></div>
                <div class="field"><label for="ee-date">{tr('Date')}</label><input id="ee-date" class="input sm" type="date" bind:value={eDate} /></div>
                <div class="field"><label for="ee-time">{tr('Time')}</label><input id="ee-time" class="input sm" type="time" bind:value={eTime} /></div>
                <div class="field"><label for="ee-room">{tr('Room')}</label><input id="ee-room" class="input sm" bind:value={eRoom} placeholder="A201" maxlength="30" /></div>
                <div class="field span-3"><label for="ee-notes">{tr('Notes')}</label><input id="ee-notes" class="input sm" bind:value={eNotes} placeholder={tr('Chapters 1–3, bring calculator')} maxlength="140" /></div>
              </div>
              <div class="row end">
                <button class="btn sm ghost" onclick={() => (examEditor = null)}>{tr('Cancel')}</button>
                <button class="btn sm primary" onclick={saveExam}><Icon name="check" size={18} /> {tr('Save exam')}</button>
              </div>
            </div>
          {/if}
        </section>
      </div>

    {:else}
      <div class="tab-body">
        <!-- LANGUAGE -->
        {#if app.settingsTab === 'general'}
        <section class="settings-section">
          <div class="section-head">
            <div class="section-titles">
              <h3>{tr('Language')}</h3>
              <p class="hint">{tr('App language and sample timetable')}</p>
            </div>
          </div>
          <div class="pref-rows">
            <div class="pref-row">
              <div class="pref-label"><span class="pref-name">{tr('Language')}</span><span class="hint">{tr('Choose the language for the app and the sample timetable. Switching on a sample timetable loads the matching template; your own timetable is kept.')}</span></div>
              <div class="seg theme-seg" role="group" aria-label={tr('Language')}>
                <button class={app.lang === 'en' ? 'active' : ''} onclick={() => void app.setLanguage('en')} aria-pressed={app.lang === 'en'}>{tr('English')}</button>
                <button class={app.lang === 'vi' ? 'active' : ''} onclick={() => void app.setLanguage('vi')} aria-pressed={app.lang === 'vi'}>{tr('Vietnamese')}</button>
              </div>
            </div>
          </div>
        </section>
        {/if}
 
        <!-- APPEARANCE -->
        {#if app.settingsTab === 'appearance'}
        <section class="settings-section">
          <div class="section-head">
            <div class="section-titles">
              <h3>{tr('Appearance and motion')}</h3>
              <p class="hint">{tr('Scaphe follows Windows for theme, transparency and motion unless you choose otherwise.')}</p>
            </div>
          </div>
          <div class="pref-rows">
            <div class="pref-row accent-row">
              <div class="pref-label"><span class="pref-name">{tr('Accent color')}</span><span class="hint">{tr('Slide to pick the accent hue. The preview changes at once. Click Apply to save it.')}</span></div>
              <div class="accent-control">
                <input
                  class="accent-slider"
                  type="range"
                  min="0"
                  max="359"
                  step="1"
                  value={accentDraft}
                  aria-label={tr('Accent hue')}
                  aria-valuetext={`${accentDraft}°`}
                  oninput={(e) => { accentDraft = Number(e.currentTarget.value); app.previewAccent(accentDraft); }}
                />
                <span class="accent-swatch" style={`--swatch-h:${accentDraft}`} aria-hidden="true"></span>
                <span class="accent-value">{accentDraft}°</span>
                <button class="btn sm soft" onclick={() => app.applyAccent(accentDraft)}>{tr('Apply')}</button>
                <button class="btn sm ghost" onclick={() => { accentDraft = DEFAULT_ACCENT_HUE; app.resetAccent(); }}>{tr('Reset')}</button>
              </div>
            </div>
            <div class="pref-row">
              <div class="pref-label"><span class="pref-name">{tr('Theme')}</span><span class="hint">{tr('Follow Windows, or pin Light or Dark.')}</span></div>
              <div class="seg theme-seg" role="group" aria-label={tr('Theme')}>
                {#each themeOptions as opt (opt.id)}
                  <button class={s.theme === opt.id ? 'active' : ''} onclick={() => app.updateSettings({ theme: opt.id })} aria-pressed={s.theme === opt.id}>{tr(opt.label)}</button>
                {/each}
              </div>
            </div>
            <div class="pref-row">
              <div class="pref-label"><label class="pref-name" for="pref-density">{tr('Timetable density')}</label><span class="hint">{tr('Comfortable rows or tighter compact rows.')}</span></div>
              <select id="pref-density" class="select sm pref-control" value={s.density} onchange={(e) => app.updateSettings({ density: (e.currentTarget as HTMLSelectElement).value as 'comfortable' | 'compact' })}>
                <option value="comfortable">{tr('Comfortable')}</option><option value="compact">{tr('Compact')}</option>
              </select>
            </div>
            <div class="pref-row">
              <div class="pref-label"><label class="pref-name" for="pref-transparency">{tr('Reduce transparency')}</label><span class="hint">{tr('Kept for older saves. The flat design always uses solid panels.')}</span></div>
              <select id="pref-transparency" class="select sm pref-control" value={s.reduceTransparency} onchange={(e) => app.updateSettings({ reduceTransparency: (e.currentTarget as HTMLSelectElement).value as ToggleMode })}>
                {#each toggleOptions as opt (opt.id)}<option value={opt.id}>{tr(opt.label)}</option>{/each}
              </select>
            </div>
            <div class="pref-row">
              <div class="pref-label"><label class="pref-name" for="pref-motion">{tr('Reduce motion')}</label><span class="hint">{tr('Shortens or removes panel and menu animation.')}</span></div>
              <select id="pref-motion" class="select sm pref-control" value={s.reduceMotion} onchange={(e) => app.updateSettings({ reduceMotion: (e.currentTarget as HTMLSelectElement).value as ToggleMode })}>
                {#each toggleOptions as opt (opt.id)}<option value={opt.id}>{tr(opt.label)}</option>{/each}
              </select>
            </div>
            <div class="pref-row">
              <div class="pref-label"><label class="pref-name" for="pref-view">{tr('Default timetable view')}</label><span class="hint">{tr('The view Week opens with.')}</span></div>
              <select id="pref-view" class="select sm pref-control" value={s.defaultView} onchange={(e) => app.updateSettings({ defaultView: (e.currentTarget as HTMLSelectElement).value as TimetableView })}>
                {#each viewOptions as opt (opt.id)}<option value={opt.id}>{tr(opt.label)}</option>{/each}
              </select>
            </div>
            <div class="pref-row">
              <div class="pref-label"><span class="pref-name">{tr('Window background')}</span><span class="hint window-note"><Icon name="info" size={18} /> {tr('The window always uses a solid background.')}</span></div>
              <span class="chip outline">{tr('Solid')}</span>
            </div>
            <label class="pref-row check-row"><span class="pref-label"><span class="pref-name">{tr('Show Saturday and Sunday')}</span><span class="hint">{tr('Include the weekend in the Week view.')}</span></span><input type="checkbox" checked={s.showWeekends} onchange={(e) => app.updateSettings({ showWeekends: e.currentTarget.checked })} /></label>
            <label class="pref-row check-row"><span class="pref-label"><span class="pref-name">{tr('Hide empty period rows')}</span><span class="hint">{tr('Fold away periods with no class all week.')}</span></span><input type="checkbox" checked={s.hideEmptyPeriods} onchange={(e) => app.updateSettings({ hideEmptyPeriods: e.currentTarget.checked })} /></label>
          </div>
        </section>
        {/if}
 
        <!-- REMINDERS -->
        {#if app.settingsTab === 'reminders'}
        <section class="settings-section">
          <div class="section-head">
            <div class="section-titles">
              <h3>{tr('Class reminders')}</h3>
              <p class="hint">{tr('A Windows notification shows the subject, room, start time and what to bring. Each subject can use its own lead time.')}</p>
            </div>
            <button class="btn sm" onclick={() => app.testNotification()}><Icon name="bell" size={18} /> {tr('Send test')}</button>
          </div>
          <div class="pref-rows">
            <div class="pref-row">
              <div class="pref-label"><label class="pref-name" for="pref-lead">{tr('Remind me before class')}</label><span class="hint">{tr('Global lead time for reminders.')}</span></div>
              <select id="pref-lead" class="select sm pref-control" value={s.reminderLeadMinutes} onchange={(e) => app.updateSettings({ reminderLeadMinutes: clamp(Number((e.currentTarget as HTMLSelectElement).value) || 10, 0, 120) })}>
                <option value="0">{tr('At the start of class')}</option>
                <option value="5">{tr('{n} minutes before', { n: 5 })}</option>
                <option value="10">{tr('{n} minutes before', { n: 10 })}</option>
                <option value="15">{tr('{n} minutes before', { n: 15 })}</option>
                <option value="20">{tr('{n} minutes before', { n: 20 })}</option>
                <option value="30">{tr('{n} minutes before', { n: 30 })}</option>
                <option value="45">{tr('{n} minutes before', { n: 45 })}</option>
                <option value="60">{tr('{n} minutes before', { n: 60 })}</option>
              </select>
            </div>
            <div class="pref-row">
              <div class="pref-label"><span class="pref-name">{tr('Today')}</span><span class="hint">{app.data.mutedDate === todayISO() ? tr('Reminders are muted until tomorrow.') : tr('Reminders are on for today.')}</span></div>
              {#if app.data.mutedDate === todayISO()}
                <div class="row"><span class="chip outline">{tr('Muted for today')}</span><button class="btn sm soft" onclick={() => app.unmuteReminders()}>{tr('Turn back on')}</button></div>
              {:else}
                <div class="row"><span class="chip outline">{tr('Reminders are on')}</span><button class="btn sm" onclick={() => app.muteRemindersToday()}>{tr('Mute for today')}</button></div>
              {/if}
            </div>
            <label class="pref-row check-row"><span class="pref-label"><span class="pref-name">{tr('Show class reminders')}</span><span class="hint">{tr('Turn all class notifications on or off.')}</span></span><input type="checkbox" checked={s.remindersEnabled} onchange={(e) => app.updateSettings({ remindersEnabled: e.currentTarget.checked })} /></label>
            <label class="pref-row check-row"><span class="pref-label"><span class="pref-name">{tr('Quiet hours')}</span><span class="hint">{tr('Reminders during quiet hours are skipped.')}</span></span><input type="checkbox" checked={s.quietEnabled} onchange={(e) => app.updateSettings({ quietEnabled: e.currentTarget.checked })} /></label>
            {#if s.quietEnabled}
              <div class="pref-row">
                <div class="pref-label"><label class="pref-name" for="pref-quiet-start">{tr('Quiet from')}</label><span class="hint">{tr('Start of quiet hours.')}</span></div>
                <input id="pref-quiet-start" class="input sm pref-control" type="time" value={s.quietStart} onchange={(e) => app.updateSettings({ quietStart: e.currentTarget.value })} />
              </div>
              <div class="pref-row">
                <div class="pref-label"><label class="pref-name" for="pref-quiet-end">{tr('Quiet until')}</label><span class="hint">{tr('End of quiet hours.')}</span></div>
                <input id="pref-quiet-end" class="input sm pref-control" type="time" value={s.quietEnd} onchange={(e) => app.updateSettings({ quietEnd: e.currentTarget.value })} />
              </div>
            {/if}
          </div>
          <p class="hint">{tr('Quiet hours cross midnight safely. Reminders missed while the PC was asleep or off are skipped, never sent in a pile. Per-subject lead time is in the Subjects tab.')}</p>
        </section>
        {/if}
 
        <!-- FOCUS AND MOTIVATION -->
        {#if app.settingsTab === 'focus'}
        <section class="settings-section">
          <div class="section-head">
            <div class="section-titles">
              <h3>{tr('Focus and motivation lines')}</h3>
              <p class="hint">{tr('The line on the Focus screen changes every few minutes. Edit the sets for focus, breaks and finished sessions.')}</p>
            </div>
            <button class="btn sm soft" onclick={() => app.openModal('motivation')}><Icon name="edit" size={18} /> {tr('Manage lines')}</button>
          </div>
          <div class="pref-rows">
            <div class="pref-row">
              <div class="pref-label"><label class="pref-name" for="pref-mot-interval">{tr('Change line every')}</label><span class="hint">{tr('How often the message on Focus rotates.')}</span></div>
              <select id="pref-mot-interval" class="select sm pref-control" value={s.motivationIntervalMinutes} onchange={(e) => app.updateSettings({ motivationIntervalMinutes: clamp(Number((e.currentTarget as HTMLSelectElement).value) || 3, 1, 60) })}>
                {#each [1, 2, 3, 5, 10, 15] as m (m)}<option value={m}>{m === 1 ? tr('1 minute') : tr('{n} minutes', { n: m })}</option>{/each}
              </select>
            </div>
            <div class="pref-row">
              <div class="pref-label"><span class="pref-name">{tr('Lines turned on')}</span><span class="hint">{tr('Only lines that are on and not blank show on Focus.')}</span></div>
              <span class="hint">{tr('Focus')} {app.data.motivation.focus.filter((l) => l.enabled && l.text.trim()).length} · {tr('Break')} {app.data.motivation.break.filter((l) => l.enabled && l.text.trim()).length} · {tr('Finished')} {app.data.motivation.finished.filter((l) => l.enabled && l.text.trim()).length}</span>
            </div>
          </div>
          <p class="hint">{tr('Timer presets (25/5, 50/10 and custom) are on the Focus screen under “Custom”.')}</p>
        </section>
        {/if}
 
        <!-- TRAY, HOTKEY, LOGIN -->
        {#if app.settingsTab === 'general'}
        <section class="settings-section">
          <div class="section-head">
            <div class="section-titles">
              <h3>{tr('Tray, quick add and startup')}</h3>
              <p class="hint">{tr('Scaphe stays in the tray so reminders still arrive. Closing the window hides it to the tray.')}</p>
            </div>
          </div>
          <div class="pref-rows">
            <label class="pref-row check-row"><span class="pref-label"><span class="pref-name">{tr('Keep Scaphe in the tray')}</span><span class="hint">{tr('Closing the window hides it to the tray.')}</span></span><input type="checkbox" checked={s.keepInTray} onchange={(e) => app.updateSettings({ keepInTray: e.currentTarget.checked })} /></label>
            <label class="pref-row check-row"><span class="pref-label"><span class="pref-name">{tr('Start Scaphe when I sign in to Windows')}</span><span class="hint">{tr('Launches Scaphe quietly at sign-in.')}</span></span><input type="checkbox" checked={s.startOnLogin} onchange={(e) => app.setStartOnLogin(e.currentTarget.checked)} /></label>
            <div class="pref-row hotkey-pref">
              <div class="pref-label"><label class="pref-name" for="pref-hotkey">{tr('Global quick add hotkey')}</label><span class="hint">{tr('Use names like CommandOrControl+Shift+Space. Leave empty to turn the global hotkey off. The hotkey opens Quick add task from any app.')}</span></div>
              <div class="hotkey-control">
                <div class="input-group hotkey-row">
                  <input id="pref-hotkey" class="input sm" bind:value={hotkeyDraft} placeholder="CommandOrControl+Shift+Space" maxlength="80" spellcheck="false" />
                  <button class="btn sm soft" onclick={saveHotkey}><Icon name="check" size={18} /> {tr('Save hotkey')}</button>
                </div>
                {#if hotkeyMessage}<span class="hint ok-text">{hotkeyMessage}</span>{/if}
              </div>
            </div>
          </div>
        </section>
        {/if}
 
        <!-- BACKGROUND & PERFORMANCE -->
        {#if app.settingsTab === 'performance'}
        <section class="settings-section">
          <div class="section-head">
            <div class="section-titles">
              <h3>{tr('Background & Performance')}</h3>
              <p class="hint">{tr('Controls how Scaphe behaves while it is hidden in the system tray.')}</p>
            </div>
          </div>
          <div class="pref-rows">
            <div class="pref-row">
              <div class="pref-label">
                <label class="pref-name" for="pref-idle-timeout">{tr('Destroy WebView after inactivity')}</label>
                <span class="hint">{tr('Automatically release WebView resources after Scaphe has remained minimized to the system tray for a specified amount of time.')}</span>
              </div>
              <select
                id="pref-idle-timeout"
                class="select sm pref-control"
                value={s.webViewIdleTimeoutMin}
                onchange={(e) => app.setWebViewIdleTimeout(Number((e.currentTarget as HTMLSelectElement).value))}
              >
                {#each IDLE_TIMEOUT_OPTIONS as m (m)}
                  {#if m === 0}
                    <option value={0}>{tr('Never')}</option>
                  {:else}
                    <option value={m}>{m === 1 ? tr('1 minute') : tr('{n} minutes', { n: m })}</option>
                  {/if}
                {/each}
              </select>
            </div>
          </div>
        </section>
        {/if}
 
        <!-- AI IMPORT -->
        {#if app.settingsTab === 'aiImport'}
        <section class="settings-section">
          <div class="section-head">
            <div class="section-titles">
              <h3>{tr('AI provider')}</h3>
              <p class="hint">{tr('Used only when you run Import with AI from the timetable menu. Nothing is sent until then.')}</p>
            </div>
          </div>
          <div class="pref-rows">
            <div class="pref-row">
              <div class="pref-label">
                <label class="pref-name" for="pref-ai-base">{tr('Base URL')}</label>
                <span class="hint">{tr('OpenAI-compatible address of your provider.')}</span>
              </div>
              <input
                id="pref-ai-base"
                class="input sm pref-control"
                value={s.aiBaseUrl}
                placeholder={AI_DEFAULT_BASE_URL}
                spellcheck="false"
                onchange={(e) => app.updateSettings({ aiBaseUrl: e.currentTarget.value.trim() || AI_DEFAULT_BASE_URL })}
              />
            </div>
            <div class="pref-row">
              <div class="pref-label">
                <label class="pref-name" for="pref-ai-model">{tr('Model')}</label>
                <span class="hint">{tr('Model name your provider offers.')}</span>
              </div>
              <input
                id="pref-ai-model"
                class="input sm pref-control"
                value={s.aiModel}
                placeholder={AI_DEFAULT_MODEL}
                spellcheck="false"
                onchange={(e) => app.updateSettings({ aiModel: e.currentTarget.value.trim() || AI_DEFAULT_MODEL })}
              />
            </div>
            <div class="pref-row hotkey-pref">
              <div class="pref-label">
                <label class="pref-name" for="pref-ai-key">{tr('API key')}</label>
                <span class="hint">{tr('Saved in Windows Credential Manager. It is never shown, logged or exported.')}</span>
              </div>
              <div class="ai-key-control">
                <div class="input-group hotkey-row">
                  <input
                    id="pref-ai-key"
                    class="input sm"
                    type="password"
                    bind:value={apiKeyDraft}
                    placeholder={keyStatus ? tr('Saved — type to replace') : tr('Paste your API key')}
                    autocomplete="off"
                    spellcheck="false"
                    onkeydown={(e) => { if (e.key === 'Enter') void saveAiKey(); }}
                  />
                  <button class="btn sm soft" onclick={() => void saveAiKey()} disabled={keyBusy || !apiKeyDraft.trim()}><Icon name="check" size={18} /> {tr('Save key')}</button>
                  {#if keyStatus}<button class="btn sm ghost" onclick={() => void clearAiKey()} disabled={keyBusy}>{tr('Remove')}</button>{/if}
                </div>
                <span class="hint">{keyStatus ? tr('A key is saved.') : tr('No key saved yet.')}</span>
              </div>
            </div>
            <div class="pref-row">
              <div class="pref-label">
                <span class="pref-name">{tr('Connection')}</span>
                <span class="hint" class:ok-text={testOk} role="status">{testMessage || tr('Check the address, model and saved key.')}</span>
              </div>
              <button class="btn sm" onclick={() => void testAiConnection()} disabled={testing || keyBusy || !keyStatus}>{testing ? tr('Testing…') : tr('Test')}</button>
            </div>
          </div>
          <p class="hint">{tr('Your API key stays in Windows Credential Manager. It is never stored with your timetable or included in backups and exports.')}</p>
        </section>
        {/if}

        <!-- DATA -->
        {#if app.settingsTab === 'data'}
        <section class="settings-section">
          <div class="section-head">
            <div class="section-titles">
              <h3>{tr('Data, backups and export')}</h3>
              <p class="hint">{tr('Everything stays on this PC in a local SQLite file. No account, no network, no cloud sync.')}</p>
            </div>
            <span class="chip outline"><Icon name="database" size={18} /> {app.storageMode === 'sqlite' ? tr('Local SQLite') : tr('Browser preview')}</span>
          </div>
          <div class="row wrap data-actions">
            <button class="btn sm primary" onclick={() => app.openModal('backup')}><Icon name="archive" size={18} /> {tr('Backups and restore…')}</button>
            <button class="btn sm" onclick={() => app.openModal('import')}><Icon name="upload" size={18} /> {tr('Import timetable…')}</button>
            <button class="btn sm" onclick={() => runExport(exportStateJSON)} disabled={exporting}><Icon name="download" size={18} /> {tr('Export JSON')}</button>
            <button class="btn sm" onclick={() => runExport(exportClassesCSV)} disabled={exporting}><Icon name="file" size={18} /> {tr('Export classes CSV')}</button>
            <button class="btn sm" onclick={() => runExport(exportTimetableICS)} disabled={exporting}><Icon name="calendar" size={18} /> {tr('Export ICS calendar')}</button>
          </div>
          <p class="hint">{tr('Automatic daily backup:')} {app.backups.length ? tr('{n} backups kept', { n: app.backups.length }) : tr('starts with your first change')} · {tr('last saved')} {app.lastSavedAt ? new Date(app.lastSavedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—'} · {tr('data size')} {fmtBytes(JSON.stringify(app.data).length)}.</p>
          <p class="hint">{tr('Scaphe works offline. Timetable and task data never leaves this computer unless you export it yourself.')}</p>
          <div class="row">
            <button class="btn sm ghost" onclick={() => app.openModal('shortcuts')}><Icon name="keyboard" size={18} /> {tr('Keyboard shortcuts')}</button>
          </div>
        </section>
        {/if}
      </div>
    {/if}
    </div>
  </main>
</div>

{#if subjectDialogOpen}
  <Modal
    title={dialogSubjectId ? tr('Edit subject') : tr('New subject')}
    subtitle={tr('Color, teacher, room, what to bring and links show on every class of this subject.')}
    onclose={closeSubjectDialog}
  >
    <SubjectEditor subjectId={dialogSubjectId} onSaved={subjectSaved} onDeleted={subjectDeleted} onclose={closeSubjectDialog} />
  </Modal>
{/if}

<style>
  .settings-view {
    display: grid;
    grid-template-columns: 220px minmax(0, 1fr);
    height: 100%;
    min-height: 0;
    overflow: hidden;
    background: var(--bg);
  }
  .settings-nav {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-height: 0;
    padding: 20px 12px;
    overflow: hidden;
    background: var(--bg);
    border-right: 1px solid var(--line);
  }
  .settings-nav > h1 {
    margin: 0 8px;
    font-size: 22px;
    font-weight: 600;
    line-height: 1.2;
  }
  .settings-nav-list {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    gap: 14px;
    min-height: 0;
    overflow: auto;
    scrollbar-width: thin;
  }
  .settings-nav-group {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .settings-nav-group h2 {
    margin: 0;
    padding: 8px 10px 3px;
    color: var(--muted);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: .04em;
    text-transform: uppercase;
  }
  .settings-tab {
    display: flex;
    align-items: center;
    width: 100%;
    min-height: 38px;
    padding: 0 10px;
    border: 1px solid transparent;
    border-radius: 7px;
    color: var(--muted);
    font-size: 13px;
    font-weight: 500;
    text-align: left;
  }
  .settings-tab:hover {
    background: var(--raised);
    color: var(--text);
  }
  .settings-tab.active {
    background: var(--accent-subtle);
    border-color: var(--accent-border);
    color: var(--accent);
    font-weight: 600;
  }
  .settings-content {
    min-width: 0;
    min-height: 0;
    overflow: auto;
  }
  .settings-inner {
    width: 100%;
    max-width: 900px;
    margin: 0 auto;
    padding: 24px 28px 44px;
  }
  .settings-page-head {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 8px;
  }
  .settings-page-head h2 {
    margin: 0;
    color: var(--text);
    font-size: 22px;
    font-weight: 600;
    line-height: 1.25;
  }
  .settings-page-head > .hint {
    max-width: 70ch;
  }
  .tab-body {
    display: flex;
    flex-direction: column;
  }
  .settings-section {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 20px 0 22px;
    border-bottom: 1px solid var(--line);
  }
  .settings-section:last-child {
    border-bottom: 0;
  }
  .section-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 14px;
  }
  .section-titles {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .section-titles h3 {
    font-size: 16px;
    font-weight: 600;
    line-height: 1.3;
  }
  .section-head > .btn,
  .section-head > .chip {
    flex: 0 0 auto;
    margin-top: 2px;
  }
  .item-list {
    display: flex;
    flex-direction: column;
  }
  .item-row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 56px;
    padding: 8px 0;
    border-bottom: 1px solid var(--line);
  }
  .item-row:first-child {
    border-top: 1px solid var(--line);
  }
  .row-main {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .row-title {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 8px;
    font-size: 14px;
    font-weight: 500;
    color: var(--text);
    line-height: 1.35;
  }
  .short-name {
    font-size: 12px;
    font-weight: 400;
    color: var(--muted);
  }
  .row-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: 0 0 auto;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .row-actions .btn.xs {
    min-height: 40px;
    padding: 0 9px;
    font-size: 13px;
  }
  .row-actions .btn.icon.xs {
    width: 40px;
    min-width: 40px;
    flex-basis: 40px;
    padding: 0;
  }
  .row-actions.tight {
    gap: 0;
    flex-wrap: nowrap;
  }
  .editor-panel {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px;
    border-radius: 8px;
    background: var(--card);
  }
  .editor-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--text);
  }
  .form-grid {
    display: grid;
    gap: 10px;
  }
  .form-grid.three {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .form-grid .span-2 {
    grid-column: span 2;
  }
  .form-grid .span-3 {
    grid-column: 1 / -1;
  }
  .gen-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
  }
  .sched-top {
    align-items: flex-end;
  }
  .sched-select {
    width: 210px;
    flex: 0 0 210px;
  }
  .sched-delete {
    min-height: 36px;
  }
  .periods {
    display: flex;
    flex-direction: column;
  }
  .period-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 112px 112px 70px 122px;
    gap: 6px;
    align-items: center;
    min-height: 46px;
    padding: 3px 0;
    border-bottom: 1px solid var(--line);
  }
  .period-row:last-child {
    border-bottom: 0;
  }
  .period-row.period-head {
    min-height: 30px;
    padding: 0;
    border-bottom: 1px solid var(--line-strong);
    font-size: 12px;
    color: var(--muted);
    font-weight: 400;
  }
  .period-row .input.sm {
    min-height: 36px;
  }
  .period-dur {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 12px;
    color: var(--muted);
    padding-left: 4px;
    white-space: nowrap;
  }
  .assign-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 18px;
  }
  .assign-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 42px;
  }
  .assign-day {
    font-size: 14px;
    color: var(--text);
    width: 44px;
    flex: 0 0 44px;
  }
  .assign-select {
    flex: 1 1 auto;
    min-width: 0;
  }
  .override-add {
    display: grid;
    grid-template-columns: 128px minmax(0, 1fr) auto;
    gap: 6px;
    align-items: center;
  }
  .override-add .btn {
    min-height: 36px;
  }
  .override-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 40px;
    border-bottom: 1px solid var(--line);
    padding: 2px 0;
  }
  .override-row .btn.icon.xs {
    width: 36px;
    min-width: 36px;
    flex-basis: 36px;
    min-height: 36px;
  }
  .subject-avatar {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    flex: 0 0 36px;
    border-radius: 8px;
    background: var(--raised);
    color: var(--sc, var(--text));
  }
  .pref-rows {
    display: flex;
    flex-direction: column;
  }
  .pref-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
    min-height: 58px;
    padding: 9px 0;
    border-bottom: 1px solid var(--line);
  }
  .pref-row:first-child {
    border-top: 1px solid var(--line);
  }
  .pref-label {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1 1 auto;
  }
  .pref-name {
    font-size: 14px;
    font-weight: 500;
    color: var(--text);
    line-height: 1.35;
  }
  .pref-control {
    width: 190px;
    flex: 0 0 190px;
    min-height: 40px;
  }
  .theme-seg button {
    min-height: 40px;
    padding: 0 12px;
    font-size: 13px;
  }
  .check-row {
    cursor: pointer;
  }
  .check-row input[type="checkbox"] {
    width: 18px;
    height: 18px;
    flex: 0 0 18px;
  }
  .window-note {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .hotkey-pref {
    align-items: flex-start;
    padding-top: 12px;
    padding-bottom: 12px;
  }
  .hotkey-control {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
    flex: 0 0 330px;
    min-width: 0;
  }
  .hotkey-row {
    width: 100%;
  }
  .hotkey-row .input {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 40px;
  }
  .hotkey-row .btn {
    min-height: 40px;
    flex: 0 0 auto;
  }
  .ai-key-control {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
    flex: 0 0 380px;
    min-width: 0;
  }
  .data-actions {
    gap: 8px;
  }
  .accent-control {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 0 0 auto;
  }
  .accent-slider {
    width: 170px;
    height: 24px;
    accent-color: var(--accent);
    cursor: pointer;
  }
  .accent-swatch {
    width: 26px;
    height: 26px;
    border-radius: 8px;
    flex: 0 0 26px;
    background: hsl(var(--swatch-h) 75.5% 90.4%);
    border: 1px solid var(--line-strong);
  }
  .accent-value {
    min-width: 38px;
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  @media (max-width: 1060px) {
    .settings-view {
      grid-template-columns: 200px minmax(0, 1fr);
    }
    .settings-inner {
      padding: 20px 24px 40px;
    }
  }
  @media (max-width: 820px) {
    .settings-view {
      display: flex;
      flex-direction: column;
    }
    .settings-nav {
      max-height: 196px;
      flex: 0 0 auto;
      padding: 10px 12px;
      border-right: 0;
      border-bottom: 1px solid var(--line);
    }
    .settings-nav > h1 {
      font-size: 18px;
    }
    .settings-nav-list {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px 12px;
    }
    .settings-nav-group h2 {
      padding: 4px 8px;
    }
    .settings-tab {
      min-height: 34px;
      padding-inline: 8px;
    }
    .settings-content {
      flex: 1 1 auto;
    }
    .settings-inner {
      padding: 18px 16px 32px;
    }
    .assign-grid {
      grid-template-columns: 1fr;
    }
    .pref-row {
      flex-wrap: wrap;
      gap: 8px;
    }
    .hotkey-control {
      flex: 1 1 100%;
      align-items: stretch;
    }
  }
</style>
