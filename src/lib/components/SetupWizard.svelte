<script lang="ts">
  import { onMount } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { app } from '$lib/state.svelte';
  import { DAY_SHORT, todayISO, uid } from '$lib/date';
  import { SUBJECT_COLORS, createEmptyState, starterSubjects } from '$lib/sample';
  import { subjectColor } from '$lib/colors';
  import { isTauri } from '$lib/platform';
  import { applyTimetableImport, parseFlipBoard, validateTimetableImportDraft, type TimetableImportDraft } from '$lib/timetable-import';
  import { t } from '$lib/i18n';
  import type { ClassSlot, Lang, Subject, ThemeMode, WeekType, Weekday } from '$lib/types';
  import Icon from './Icon.svelte';
  import TimetableImportPreview from './TimetableImportPreview.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);
  const base = createEmptyState(todayISO());
  const starter = () => starterSubjects(app.lang);

  let step = $state<0 | 1 | 2 | 3>(0);
  let busy = $state(false);
  let error = $state('');

  // Flip import is offered only when Flip's board.json exists on this PC.
  let flipAvailable = $state(false);
  let flipBoardText = $state<string | null>(null);
  let flipDraft = $state<TimetableImportDraft | null>(null);
  let busyFlip = $state(false);
  let flipError = $state('');

  onMount(() => {
    if (!isTauri()) return;
    void invoke<string | null>('read_flip_board')
      .then((text) => { flipBoardText = text; flipAvailable = text !== null; })
      .catch(() => undefined);
  });

  async function openFlipImport() {
    if (!flipAvailable || busyFlip) return;
    busyFlip = true;
    flipError = '';
    try {
      let text = flipBoardText;
      if (text === null) {
        text = await invoke<string | null>('read_flip_board').catch(() => null);
        flipBoardText = text;
        flipAvailable = text !== null;
      }
      if (text === null) return;
      flipDraft = parseFlipBoard(text, 'board.json');
    } catch (err) {
      const detail = err instanceof Error ? err.message : '';
      app.notify(`Could not import this Flip timetable. ${detail}`.trim());
    } finally {
      busyFlip = false;
    }
  }

  function applyFlipImport(draft: TimetableImportDraft) {
    const invalid = validateTimetableImportDraft(draft);
    if (invalid) { flipError = invalid; return; }
    const imported = createEmptyState(todayISO(), app.lang);
    applyTimetableImport(imported, draft);
    app.completeSetup(imported);
    app.notify(tr('Timetable imported. Other data was kept.'));
  }

  function cancelFlipImport() {
    if (busyFlip) return;
    flipDraft = null;
    flipError = '';
  }

  function skipSetup() {
    const empty = createEmptyState(todayISO(), app.lang);
    app.completeSetup(empty);
    app.notify(tr('Setup skipped. You can add your timetable later in Settings.'));
  }

  // Step 1: term and preferences.
  let termName = $state(base.terms[0].name);
  let termStart = $state(base.terms[0].startDate);
  let termEnd = $state(base.terms[0].endDate);
  let termWeekMode = $state<'every' | 'ab'>('every');
  let termAbStart = $state<'A' | 'B'>('A');
  let theme = $state<ThemeMode>('system');
  let leadMinutes = $state(10);
  let reduceTransparency = $state(false);
  let showWeekends = $state(false);

  // Step 2: subjects.
  function cleanStarter(s: Subject): Subject {
    return { ...s, teacher: '', room: '', notes: '', bring: [], links: [], reminderMinutes: null };
  }
  let draftSubjects = $state<Subject[]>(starter().map(cleanStarter));

  function switchLang(lang: Lang) {
    app.updateSettings({ language: lang });
    draftSubjects = starterSubjects(lang).map(cleanStarter);
  }
  let customName = $state('');
  let customShort = $state('');
  let subjectError = $state('');

  // Step 3: timetable cells.
  const BELL = base.bellSchedules[0].periods;
  let gridWeekType = $state<WeekType>('all');
  let slots = $state<ClassSlot[]>([]);

  let displayDays = $derived(Array.from({ length: showWeekends ? 7 : 5 }, (_, i) => (i + 1) as Weekday));
  let activeWeekType = $derived<WeekType>(termWeekMode === 'ab' ? (gridWeekType === 'all' ? 'A' : gridWeekType) : 'all');
  let filledCount = $derived(slots.filter((sl) => sl.weekType === activeWeekType).length);

  function addCustomSubject() {
    const name = customName.trim();
    if (!name) { subjectError = tr('Type a subject name first.'); return; }
    if (draftSubjects.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
      subjectError = tr('That subject is already in your list.');
      return;
    }
    subjectError = '';
    draftSubjects = [...draftSubjects, {
      id: uid('subj'), name, shortName: (customShort.trim() || name).slice(0, 14),
      color: SUBJECT_COLORS[draftSubjects.length % SUBJECT_COLORS.length].hex, icon: 'book',
      teacher: '', room: '', notes: '', links: [], bring: [], reminderMinutes: null
    }];
    customName = '';
    customShort = '';
  }

  function removeSubject(id: string) {
    draftSubjects = draftSubjects.filter((s) => s.id !== id);
    slots = slots.filter((sl) => sl.subjectId !== id);
  }

  function resetCommonSubjects() {
    const existing = new Set(draftSubjects.map((s) => s.name.toLowerCase()));
    const extra = starter().map(cleanStarter).filter((s) => !existing.has(s.name.toLowerCase()));
    draftSubjects = [...draftSubjects, ...extra];
  }

  function slotAt(day: Weekday, periodIndex: number): ClassSlot | undefined {
    return slots.find((sl) => sl.day === day && sl.periodIndex === periodIndex && sl.weekType === activeWeekType);
  }

  function setCell(day: Weekday, periodIndex: number, subjectId: string) {
    slots = slots.filter((sl) => !(sl.day === day && sl.periodIndex === periodIndex && sl.weekType === activeWeekType));
    if (subjectId) {
      slots = [...slots, {
        id: uid('slot'), termId: base.terms[0].id, subjectId, day, periodIndex, span: 1, weekType: activeWeekType
      }];
    }
  }

  function clearGrid() {
    slots = slots.filter((sl) => sl.weekType !== activeWeekType);
  }

  async function trySample() {
    if (busy) return;
    busy = true;
    try { await app.loadSample(); }
    finally { busy = false; }
  }

  function next() {
    error = '';
    if (step === 1) {
      if (!termName.trim()) { error = tr('Give your term a name.'); return; }
      if (!termStart || !termEnd) { error = tr('Pick the first and last day of your term.'); return; }
      if (termEnd < termStart) { error = tr('The last day must be after the first day.'); return; }
      step = 2;
      return;
    }
    if (step === 2) { step = 3; return; }
  }

  function back() {
    error = '';
    if (step > 0) step = (step - 1) as 0 | 1 | 2;
  }

  function finish() {
    const finalState = createEmptyState(todayISO(), app.lang);
    const term = finalState.terms[0];
    term.name = termName.trim() || (app.lang === 'vi' ? 'Học kì này' : 'This term');
    term.startDate = termStart;
    term.endDate = termEnd;
    term.weekMode = termWeekMode;
    term.abStart = termAbStart;
    finalState.subjects = draftSubjects.map((sub) => ({ ...sub }));
    finalState.slots = slots.map((sl) => ({
      ...sl,
      weekType: termWeekMode === 'ab' ? sl.weekType : 'all'
    }));
    finalState.settings.theme = theme;
    finalState.settings.reminderLeadMinutes = leadMinutes;
    finalState.settings.reduceTransparency = reduceTransparency ? 'on' : 'off';
    finalState.settings.showWeekends = showWeekends;
    finalState.settings.density = 'comfortable';
    finalState.settings.defaultView = 'week';
    // An empty timetable needs visible period rows so the first classes can be added.
    finalState.settings.hideEmptyPeriods = false;
    app.completeSetup(finalState);
    app.notify(tr('Scaphe is ready. Your timetable is saved on this PC.'));
  }

  const stepTitles = ['', 'Your term', 'Your subjects', 'Your timetable'];
</script>

<div class="wizard-shell">
  <div class="wizard-card" role="dialog" aria-modal="true" aria-label={tr('Set up Scaphe')}>
    <header class="wizard-head">
      <div class="wizard-brand">
        <img class="brand-mark" src="/favicon.png" alt="" aria-hidden="true" />
        <div>
          <div class="wizard-brand-name">Scaphe</div>
          <div class="wizard-step-label">{step === 0 ? tr('Welcome') : `${tr('Step {n} of 3', { n: step })} · ${tr(stepTitles[step])}`}</div>
        </div>
      </div>
      {#if step > 0}
        <div class="wizard-dots" aria-hidden="true">
          {#each [1, 2, 3] as n (n)}
            <span class="w-dot {step === n ? 'current' : ''} {step > n ? 'done' : ''}"></span>
          {/each}
        </div>
      {/if}
    </header>

    <div class="wizard-body">
      {#if step === 0}
        <div class="welcome">
          <div class="welcome-art" aria-hidden="true">
            <div class="art-card art-a"><img class="art-icon" src="/scaphe-icon.png" alt="" draggable="false" /></div>
            <div class="art-card art-b"><Icon name="tasks" size={20} /></div>
            <div class="art-card art-c"><Icon name="focus" size={20} /></div>
          </div>
          <span class="section-title">{tr('Offline study planner for Windows')}</span>
          <h1>{tr('A calm place for your timetable, homework and focus.')}</h1>
          <p class="welcome-lead">{tr('Scaphe keeps everything on this PC. No account, no sign-in, no internet needed.')}</p>
          <div class="welcome-points">
            <div class="point"><Icon name="calendar-clock" size={18} /><div><strong>{tr('Timetable that works like your school day')}</strong><span>{tr('Week, day, 2-week and month views. Edit a single date, from a date on, or every week. Days off, exams and A/B weeks are built in.')}</span></div></div>
            <div class="point"><Icon name="bell" size={18} /><div><strong>{tr('Reminders that reach you')}</strong><span>{tr('Windows notifications before class show the room, start time and what to bring. Scaphe also lives in the tray.')}</span></div></div>
            <div class="point"><Icon name="tasks" size={18} /><div><strong>{tr('Tasks and focus in one place')}</strong><span>{tr('Plan homework into free periods and use the focus timer to finish it. Your focus minutes are saved on the task.')}</span></div></div>
          </div>
          <div class="welcome-actions">
            <button class="btn primary big" onclick={() => (step = 1)}><Icon name="arrow-right" size={18} /> {tr('Set up my timetable')}</button>
            <button class="btn soft big" onclick={trySample} disabled={busy}><Icon name="sparkles" size={18} /> {busy ? tr('Loading sample…') : tr('Try the sample timetable')}</button>
          </div>
          <div class="welcome-links">
            {#if flipAvailable}
              <button class="text-link" onclick={openFlipImport} disabled={busyFlip}>{tr('Import from Flip')}</button>
            {/if}
            <button class="text-link" onclick={skipSetup}>{tr('Skip setup')}</button>
          </div>
          <div class="seg welcome-lang" role="group" aria-label={tr('Language')}>
            <button class={app.lang === 'en' ? 'active' : ''} onclick={() => switchLang('en')} aria-pressed={app.lang === 'en'}>English</button>
            <button class={app.lang === 'vi' ? 'active' : ''} onclick={() => switchLang('vi')} aria-pressed={app.lang === 'vi'}>Tiếng Việt</button>
          </div>
          <p class="hint center">{tr('The sample uses subject names in your chosen language and fills a full week, so you can look around right away. You can edit or delete anything later.')}</p>
        </div>

      {:else if step === 1}
        <div class="wizard-pane">
          <div class="pane-head">
            <h2>{tr('Set up your term')}</h2>
            <p class="hint">{tr('A term holds your timetable. Start and end dates control when classes appear. You can add more terms later in Settings.')}</p>
          </div>
          <div class="form-grid two">
            <div class="field"><label for="wz-name">{tr('Term name')}</label><input id="wz-name" class="input" bind:value={termName} maxlength="40" placeholder={tr('e.g. Semester 1')} /></div>
            <div class="field"><label for="wz-weeks">{tr('Weekly pattern')}</label><select id="wz-weeks" class="select" bind:value={termWeekMode}><option value="every">{tr('Same timetable every week')}</option><option value="ab">{tr('Alternate Week A / Week B')}</option></select></div>
            <div class="field"><label for="wz-start">{tr('First day')}</label><input id="wz-start" class="input" type="date" bind:value={termStart} /></div>
            <div class="field"><label for="wz-end">{tr('Last day')}</label><input id="wz-end" class="input" type="date" bind:value={termEnd} /></div>
            {#if termWeekMode === 'ab'}
              <div class="field"><label for="wz-ab">{tr('Which week comes first?')}</label><select id="wz-ab" class="select" bind:value={termAbStart}><option value="A">{tr('Week A')}</option><option value="B">{tr('Week B')}</option></select><span class="hint">{tr('Weeks alternate from the first week of the term.')}</span></div>
            {/if}
          </div>

          <div class="pane-sub">
            <h3>{tr('Preferences')}</h3>
            <p class="hint">{tr('These can be changed any time in Settings.')}</p>
          </div>
          <div class="form-grid two">
            <div class="field">
              <label for="wz-theme">{tr('Theme')}</label>
              <select id="wz-theme" class="select" bind:value={theme}>
                <option value="system">{tr('Follow Windows')}</option>
                <option value="light">{tr('Light (warm paper)')}</option>
                <option value="dark">{tr('Dark (blue-grey)')}</option>
              </select>
            </div>
            <div class="field">
              <label for="wz-lead">{tr('Remind me before class')}</label>
              <select id="wz-lead" class="select" bind:value={leadMinutes}>
                <option value="0">{tr('At the start of class')}</option>
                <option value="5">{tr('{n} minutes before', { n: 5 })}</option>
                <option value="10">{tr('{n} minutes before', { n: 10 })}</option>
                <option value="15">{tr('{n} minutes before', { n: 15 })}</option>
                <option value="20">{tr('{n} minutes before', { n: 20 })}</option>
                <option value="30">{tr('{n} minutes before', { n: 30 })}</option>
              </select>
            </div>
          </div>
          <div class="check-row">
            <label class="checkbox"><input type="checkbox" bind:checked={reduceTransparency} /> {tr('Reduce transparency (solid panels, no glass blur)')}</label>
            <label class="checkbox"><input type="checkbox" bind:checked={showWeekends} /> {tr('Show Saturday and Sunday')}</label>
          </div>
          {#if error}<div class="error-text" role="alert">{error}</div>{/if}
        </div>

      {:else if step === 2}
        <div class="wizard-pane">
          <div class="pane-head">
            <h2>{tr('Add your subjects')}</h2>
            <p class="hint">{tr('Common subjects are ready below. Remove any you do not need, or add your own. Names can be in Vietnamese with full accents.')}</p>
          </div>
          <div class="subject-chips">
            {#each draftSubjects as subject (subject.id)}
              <span class="subject-pick" style={`--sc: ${subjectColor(subject.color)};`}>
                <span class="pick-icon"><Icon name={subject.icon} size={18} /></span>
                <span class="pick-name">{subject.name}</span>
                <button class="pick-x" onclick={() => removeSubject(subject.id)} aria-label={tr('Remove {name}', { name: subject.name })} title={tr('Remove')}><Icon name="x" size={18} /></button>
              </span>
            {/each}
            {#if draftSubjects.length === 0}
              <div class="empty-inline">{tr('No subjects yet. Add one below, or restore the common subjects.')}</div>
            {/if}
          </div>
          <div class="add-subject-row">
            <div class="field grow"><label for="wz-sub-name">{tr('Add another subject')}</label><input id="wz-sub-name" class="input" bind:value={customName} maxlength="60" placeholder={tr('Subject name, e.g. Công nghệ')} onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustomSubject(); } }} /></div>
            <div class="field short-field"><label for="wz-sub-short">{tr('Short name')}</label><input id="wz-sub-short" class="input" bind:value={customShort} maxlength="14" placeholder={tr('Optional')} /></div>
            <button class="btn soft add-sub-btn" onclick={addCustomSubject}><Icon name="plus" size={18} /> {tr('Add')}</button>
          </div>
          {#if subjectError}<div class="error-text" role="alert">{subjectError}</div>{/if}
          <div class="row wrap">
            <button class="btn sm ghost" onclick={resetCommonSubjects}><Icon name="rotate-ccw" size={18} /> {tr('Restore common subjects')}</button>
            <span class="hint">{tr('{n} subjects · colors and icons are picked for you, edit them later in Settings → Subjects.', { n: draftSubjects.length })}</span>
          </div>
        </div>

      {:else}
        <div class="wizard-pane flush-bottom">
          <div class="pane-head">
            <div class="row between wrap">
              <div>
                <h2>{tr('Fill your timetable')}</h2>
                <p class="hint">{tr('Pick a subject for each period. Leave cells empty if you are not sure — you can edit them later. Click a class to change details or cancel one date.')}</p>
              </div>
              <div class="row wrap">
                {#if termWeekMode === 'ab'}
                  <div class="seg" role="group" aria-label={tr('Week to fill')}>
                    <button class={activeWeekType === 'A' ? 'active' : ''} onclick={() => (gridWeekType = 'A')} aria-pressed={activeWeekType === 'A'}>{tr('Week A')}</button>
                    <button class={activeWeekType === 'B' ? 'active' : ''} onclick={() => (gridWeekType = 'B')} aria-pressed={activeWeekType === 'B'}>{tr('Week B')}</button>
                  </div>
                {/if}
                <button class="btn sm ghost" onclick={clearGrid} disabled={filledCount === 0} title={tr('Clear the classes in this grid')}><Icon name="trash" size={18} /> {tr('Clear')} {termWeekMode === 'ab' ? tr('Week') + ' ' + activeWeekType : tr('all')}</button>
              </div>
            </div>
          </div>

          {#if draftSubjects.length === 0}
            <div class="no-subjects">
              <Icon name="book-open" size={20} />
              <strong>{tr('No subjects to place yet')}</strong>
              <span>{tr('Go back one step to add subjects, or start with an empty timetable and add classes later.')}</span>
              <button class="btn sm soft" onclick={() => (step = 2)}><Icon name="arrow-left" size={18} /> {tr('Back to subjects')}</button>
            </div>
          {:else}
            <div class="wg-scroll">
              <div class="wg {showWeekends ? 'seven' : ''}" style={`--cols: ${displayDays.length};`}>
                <div class="wg-corner"></div>
                {#each displayDays as day (day)}
                  <div class="wg-day">{tr(DAY_SHORT[day - 1])}</div>
                {/each}
                {#each BELL as period, pi (period.id)}
                  <div class="wg-time"><strong>{period.start}</strong><span>{period.end}</span><em>{period.label}</em></div>
                  {#each displayDays as day (day)}
                    {@const selected = slotAt(day, pi)}
                    {@const subject = selected ? draftSubjects.find((sub) => sub.id === selected.subjectId) : undefined}
                    <div class="wg-cell">
                      <span class="cell-wrap" style={subject ? `--sc: ${subjectColor(subject.color)};` : ''}>
                        <select
                          class="cell-select {subject ? 'has' : ''}"
                          aria-label={`${tr(DAY_SHORT[day - 1])} ${period.label}`}
                          value={selected?.subjectId ?? ''}
                          onchange={(e) => setCell(day, pi, e.currentTarget.value)}
                        >
                          <option value="">—</option>
                          {#each draftSubjects as sub (sub.id)}
                            <option value={sub.id}>{sub.shortName || sub.name}</option>
                          {/each}
                        </select>
                      </span>
                    </div>
                  {/each}
                {/each}
              </div>
            </div>
            <p class="hint wg-foot">{tr('{n} classes placed · period times come from the “Normal day” bell schedule and can be changed in Settings.', { n: filledCount })}{termWeekMode === 'ab' ? ` (${tr('Week')} ${activeWeekType})` : ''}</p>
          {/if}
          {#if error}<div class="error-text" role="alert">{error}</div>{/if}
        </div>
      {/if}
    </div>

    {#if step > 0}
      <footer class="wizard-foot">
        <button class="btn sm ghost" onclick={trySample} disabled={busy} title={tr('Replace this setup with the sample timetable')}><Icon name="sparkles" size={18} /> {busy ? tr('Loading…') : tr('Use sample instead')}</button>
        <span class="grow"></span>
        <button class="btn sm" onclick={back} disabled={step === 1}><Icon name="arrow-left" size={18} /> {tr('Back')}</button>
        {#if step < 3}
          <button class="btn sm primary" onclick={next}>{tr('Continue')} <Icon name="arrow-right" size={18} /></button>
        {:else}
          <button class="btn sm primary" onclick={finish}><Icon name="check" size={18} /> {tr('Start using Scaphe')}</button>
        {/if}
      </footer>
    {/if}
  </div>
</div>

{#if flipDraft}
  <div class="welcome-import">
    <TimetableImportPreview
      draft={flipDraft}
      busy={busyFlip}
      error={flipError}
      oncancel={cancelFlipImport}
      onimport={applyFlipImport}
    />
  </div>
{/if}

<style>
  .wizard-shell {
    position: fixed;
    inset: 0;
    z-index: 300;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 18px;
    background: var(--app-backdrop);
    overflow: auto;
  }
  html[data-reduce-transparency='true'] .wizard-shell {
    background: var(--bg-window);
  }
  .wizard-card {
    width: min(900px, 100%);
    max-height: calc(100vh - 36px);
    display: flex;
    flex-direction: column;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-radius: 14px;
    box-shadow: var(--shadow-lg);
    overflow: hidden;
    animation: pop-in 180ms var(--ease) both;
  }
  .wizard-head {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 20px 12px;
    border-bottom: 1px solid var(--line);
  }
  .wizard-brand {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .brand-mark {
    width: 34px;
    height: 34px;
    flex: 0 0 34px;
    object-fit: contain;
  }
  .wizard-brand-name {
    font-family: var(--font-display);
    font-size: 18px;
    font-weight: 700;
    letter-spacing: -0.02em;
    line-height: 1.05;
  }
  .wizard-step-label {
    font-size: 11.5px;
    color: var(--ink-3);
    margin-top: 1px;
  }
  .wizard-dots {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .w-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--surface-4);
  }
  .w-dot.done {
    background: var(--accent-line);
  }
  .w-dot.current {
    width: 22px;
    border-radius: 99px;
    background: var(--accent);
  }
  .wizard-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 18px 20px 16px;
  }
  .welcome {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 8px;
    padding: 6px 4px 2px;
  }
  .welcome-art {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    height: 92px;
    margin-bottom: 6px;
  }
  .art-card {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 14px;
    box-shadow: var(--shadow-md);
    border: 1px solid var(--line);
    background: var(--surface-2);
    color: var(--ink-2);
  }
  .art-a {
    width: 84px;
    height: 84px;
    background: transparent;
    border: 0;
    box-shadow: none;
  }
  .art-icon {
    width: 84px;
    height: 84px;
    object-fit: contain;
    image-rendering: auto;
    user-select: none;
  }
  .art-b {
    width: 54px;
    height: 50px;
    background: var(--surface);
  }
  .art-c {
    width: 54px;
    height: 50px;
    background: var(--warn-soft);
    color: var(--warn);
  }
  .welcome h1 {
    font-size: clamp(23px, 3.4vw, 31px);
    line-height: 1.15;
    letter-spacing: -0.025em;
    max-width: 600px;
  }
  .welcome-lead {
    font-size: 14px;
    color: var(--ink-2);
    max-width: 540px;
  }
  .welcome-points {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 9px;
    width: 100%;
    margin: 8px 0 6px;
    text-align: left;
  }
  .point {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 11px 11px 12px;
    border-radius: var(--radius);
    background: var(--surface-2);
    border: 1px solid var(--line);
    color: var(--accent);
  }
  .point > div {
    min-width: 0;
  }
  .point strong {
    display: block;
    font-size: 12.5px;
    line-height: 1.3;
    color: var(--ink);
    margin-bottom: 3px;
  }
  .point span {
    display: block;
    font-size: 11.5px;
    line-height: 1.4;
    color: var(--ink-3);
  }
  .welcome-actions {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 9px;
    margin-top: 4px;
  }
  .welcome-links {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 6px 18px;
    margin-top: 2px;
  }
  .text-link {
    padding: 2px 0;
    background: none;
    border: 0;
    color: var(--muted);
    font-size: 13px;
    text-decoration: underline;
    text-underline-offset: 3px;
    cursor: pointer;
  }
  .text-link:hover {
    color: var(--text);
  }
  .text-link:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
    border-radius: 4px;
  }
  .welcome-import :global(.overlay-backdrop) {
    z-index: 320;
  }
  .btn.big {
    height: 42px;
    padding: 0 18px;
    font-size: 14px;
    border-radius: 10px;
  }
  .center {
    text-align: center;
    max-width: 540px;
  }
  .wizard-pane {
    display: flex;
    flex-direction: column;
    gap: 13px;
  }
  .pane-head h2 {
    font-size: 21px;
    letter-spacing: -0.02em;
    margin-bottom: 3px;
  }
  .pane-sub {
    padding-top: 4px;
    border-top: 1px solid var(--line);
  }
  .pane-sub h3 {
    font-size: 13px;
    margin-bottom: 2px;
  }
  .form-grid {
    display: grid;
    gap: 10px 12px;
  }
  .form-grid.two {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .check-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 20px;
  }
  .subject-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    max-height: 240px;
    overflow-y: auto;
    padding: 2px;
  }
  .subject-pick {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 4px 0 6px;
    border-radius: 99px;
    background: color-mix(in srgb, var(--sc) 60%, var(--surface) 40%);
    border: 1px solid color-mix(in srgb, var(--sc) 40%, var(--line-strong) 60%);
    color: #15241e;
    font-size: 12.5px;
    font-weight: 700;
  }
  :global(:root[data-theme='dark']) .subject-pick {
    background: color-mix(in srgb, var(--sc) 26%, var(--surface) 74%);
    color: color-mix(in srgb, var(--sc) 20%, var(--ink) 80%);
  }
  .pick-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--accent-subtle);
    flex: 0 0 22px;
  }
  .pick-x {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    color: inherit;
    opacity: 0.65;
  }
  .pick-x:hover {
    opacity: 1;
    background: var(--accent-subtle);
  }
  .empty-inline {
    width: 100%;
    padding: 14px 10px;
    border-radius: var(--radius);
    border: 1px dashed var(--line-strong);
    font-size: 12px;
    color: var(--ink-3);
    text-align: center;
  }
  .add-subject-row {
    display: flex;
    align-items: flex-end;
    gap: 8px;
  }
  .add-subject-row .short-field {
    width: 130px;
    flex: 0 0 130px;
  }
  .add-sub-btn {
    height: 32px;
  }
  .wg-scroll {
    overflow-x: auto;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface-2);
  }
  .wg {
    display: grid;
    grid-template-columns: 62px repeat(var(--cols), minmax(92px, 1fr));
    gap: 4px;
    padding: 6px;
    min-width: calc(62px + var(--cols) * 96px);
  }
  .wg-corner {
    min-height: 24px;
  }
  .wg-day {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 24px;
    font-size: 11px;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--ink-2);
  }
  .wg-time {
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: flex-end;
    padding-right: 4px;
    height: 44px;
    font-size: 10px;
    line-height: 1.25;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
  }
  .wg-time strong {
    color: var(--ink-2);
    font-size: 11px;
  }
  .wg-time em {
    font-style: normal;
    font-weight: 700;
    font-size: 9.5px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .wg-cell {
    height: 44px;
    min-width: 0;
  }
  .cell-wrap {
    display: block;
    height: 100%;
  }
  .cell-select {
    width: 100%;
    height: 100%;
    border-radius: var(--radius);
    border: 1px solid var(--line);
    background: var(--surface);
    padding: 0 5px;
    font-size: 12px;
    color: var(--ink-3);
    cursor: pointer;
    outline: none;
    transition: none;
  }
  .cell-select:hover {
    border-color: var(--line-strong);
  }
  .cell-select:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-soft);
  }
  .cell-select.has {
    background: color-mix(in srgb, var(--sc) 76%, var(--surface) 24%);
    border-color: color-mix(in srgb, var(--sc) 50%, var(--line-strong) 50%);
    color: #15241e;
    font-weight: 700;
  }
  :global(:root[data-theme='dark']) .cell-select.has {
    background: color-mix(in srgb, var(--sc) 22%, var(--surface) 78%);
    color: color-mix(in srgb, var(--sc) 18%, var(--ink) 82%);
    border-color: color-mix(in srgb, var(--sc) 30%, var(--line-strong) 70%);
  }
  .wg-foot {
    margin-top: -4px;
  }
  .no-subjects {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    padding: 22px 14px;
    border-radius: var(--radius);
    border: 1px dashed var(--line-strong);
    background: var(--surface-2);
    color: var(--ink-3);
    text-align: center;
  }
  .no-subjects strong {
    color: var(--ink);
    font-size: 14px;
  }
  .no-subjects span {
    font-size: 12px;
    max-width: 380px;
    margin-bottom: 5px;
  }
  .wizard-foot {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
    padding: 11px 20px;
    border-top: 1px solid var(--line);
    background: var(--surface-2);
  }
  @media (max-width: 820px) {
    .welcome-points {
      grid-template-columns: minmax(0, 1fr);
    }
    .point {
      padding: 8px 10px;
    }
  }
  @media (max-width: 720px) {
    .form-grid.two {
      grid-template-columns: minmax(0, 1fr);
    }
    .add-subject-row {
      flex-wrap: wrap;
    }
    .add-subject-row .short-field {
      width: 110px;
      flex-basis: 110px;
    }
  }

  /* ---- Flat design overrides ---- */
  :global(:root) .wizard-shell {
    background: var(--bg);
    overflow: hidden;
  }
  :global(:root) .wizard-shell .wizard-card {
    position: relative;
    z-index: 2;
    background: var(--card);
    border: 1px solid var(--line-strong);
    border-radius: 12px;
    box-shadow: none;
  }
  .wizard-step-label {
    font-size: 12px;
    color: var(--muted);
  }
  .wizard-head {
    border-bottom: 1px solid var(--line);
  }
  .wizard-brand-name {
    font-weight: 600;
  }
  .point {
    background: var(--raised);
    border-color: var(--line);
    color: var(--muted);
  }
  .point strong {
    font-size: 13px;
    font-weight: 600;
  }
  .point span {
    font-size: 12px;
    color: var(--muted);
  }
  .art-a,
  .art-b,
  .art-c {
    background: var(--card);
    color: var(--muted);
    box-shadow: none;
    border-color: var(--line);
  }
  .art-a {
    background: var(--raised);
    color: var(--text);
  }
  :global(:root) .subject-pick {
    height: 36px;
    border-radius: 8px;
    background: var(--card) !important;
    border: 1px solid var(--line);
    border-left: 3px solid var(--sc, var(--line-strong));
    color: var(--text) !important;
    font-size: 13px;
    font-weight: 500;
    padding: 0 4px 0 8px;
  }
  .pick-icon {
    width: 10px;
    height: 10px;
    flex: 0 0 10px;
    border-radius: 50%;
    background: var(--sc, var(--muted));
    color: transparent;
  }
  .pick-icon svg {
    display: none;
  }
  .pick-x:hover {
    background: var(--raised);
  }
  .add-sub-btn {
    min-height: 44px;
    height: 44px;
  }
  .wg-scroll {
    background: var(--card);
  }
  .wg-day {
    font-size: 12px;
    font-weight: 500;
    letter-spacing: 0.02em;
    color: var(--sub);
  }
  .wg-time {
    font-size: 12px;
    color: var(--muted);
  }
  .wg-time strong {
    font-size: 12px;
    font-weight: 500;
    color: var(--text);
  }
  .wg-time em {
    font-size: 12px;
    font-weight: 400;
  }
  .wg-cell {
    height: 44px;
  }
  :global(:root) .cell-select {
    background: var(--card);
    color: var(--muted);
    border-color: var(--line);
  }
  :global(:root) .cell-select.has {
    background: var(--card) !important;
    color: var(--text) !important;
    border: 1px solid var(--line-strong) !important;
    border-left: 3px solid var(--sc, var(--line-strong)) !important;
    font-weight: 500;
  }
  .no-subjects {
    background: var(--card);
  }
  .wizard-foot {
    background: transparent;
  }
</style>
