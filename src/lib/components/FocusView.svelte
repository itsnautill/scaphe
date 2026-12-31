<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { fmtClock, fmtDuration, msToTime } from '$lib/date';
  import { nextClassStartAfter } from '$lib/timetable';
  import { subjectColor } from '$lib/colors';
  import { t } from '$lib/i18n';
  import type { Motivation, TimerPreset } from '$lib/types';
  import Icon from './Icon.svelte';
  import FlipClock from './FlipClock.svelte';
  import Modal from './Modal.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  let presetModal = $state(false);
  let newName = $state('');
  let newFocus = $state(25);
  let newBreak = $state(5);
  let newLong = $state(15);
  let newEvery = $state(4);
  let presetError = $state('');

  let timer = $derived(app.data.timer);
  let preset = $derived(app.currentPreset());
  let remaining = $derived(app.timerRemaining(app.now));
  let linkedTask = $derived(timer.taskId ? app.task(timer.taskId) : undefined);
  let linkedSubject = $derived(linkedTask ? app.subject(linkedTask.subjectId) : undefined);
  let isBreak = $derived(timer.phase !== 'focus');
  let idle = $derived(timer.status === 'idle');

  let openTasks = $derived(app.data.tasks.filter((t) => !t.done || t.id === timer.taskId).slice().sort((a, b) => (a.dueDate + a.dueTime).localeCompare(b.dueDate + b.dueTime)));

  let lineSet = $derived.by((): keyof Motivation => {
    if (timer.phase === 'break' || timer.phase === 'longBreak') return 'break';
    if (timer.phase === 'focus' && timer.status === 'idle' && timer.round > 0 && timer.lastFinishedAt) return 'finished';
    return 'focus';
  });
  let activeLines = $derived(app.data.motivation[lineSet].filter((l) => l.enabled && l.text.trim()));
  let lineIntervalMs = $derived(Math.max(1, Number(app.data.settings.motivationIntervalMinutes) || 3) * 60_000);
  let currentLine = $derived(activeLines.length ? activeLines[Math.floor(app.now / lineIntervalMs) % activeLines.length] : null);

  let nextClass = $derived(nextClassStartAfter(app.data, app.now));
  let endsAtMs = $derived(app.now + remaining * 1000);
  let classSoon = $derived(
    !!nextClass && timer.phase === 'focus' && (timer.status === 'running' || timer.status === 'paused') &&
    remaining > 55 && endsAtMs > nextClass.startMs + 5000
  );

  let phaseTitle = $derived(timer.phase === 'focus' ? tr('Focus') : timer.phase === 'break' ? tr('Short break') : tr('Long break'));
  let phaseHint = $derived.by(() => {
    if (timer.phase === 'focus') {
      if (timer.status === 'running') return tr('Round {a} of {b} · stay with one thing', { a: Math.min(timer.round + 1, preset.longBreakEvery), b: preset.longBreakEvery });
      if (timer.status === 'paused') return tr('Paused · take your time');
      if (timer.round > 0 && timer.lastFinishedAt) return tr('Session finished · ready when you are');
      return tr('Round {a} of {b} · {m} min', { a: Math.min(timer.round + 1, preset.longBreakEvery), b: preset.longBreakEvery, m: preset.focusMin });
    }
    return timer.phase === 'break'
      ? tr('{m} min break · step away from the screen', { m: preset.breakMin })
      : tr('{m} min long break · you finished {n} rounds', { m: preset.longBreakMin, n: preset.longBreakEvery });
  });
  let mainLabel = $derived(timer.status === 'running' ? tr('Pause') : timer.status === 'paused' ? tr('Resume') : timer.phase === 'focus' ? tr('Start focus') : tr('Start break'));
  let roundNow = $derived(timer.phase === 'longBreak' ? preset.longBreakEvery : Math.min(timer.round + 1, preset.longBreakEvery));

  let conflictEnd = $derived(app.timerConflict ? msToTime(app.timerConflict.endAt) : '');
  let conflictStart = $derived(app.timerConflict ? msToTime(app.timerConflict.startAt) : '');
  let conflictShort = $derived(app.timerConflict ? Math.max(1, Math.round(app.timerConflict.shortenSec / 60)) : 0);

  function toggleMain() {
    if (app.data.timer.status === 'running') app.pauseTimer();
    else app.requestStartTimer();
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && app.view === 'focus' && !app.overlayOpen && !presetModal) {
      e.preventDefault();
      app.go(app.previousView);
      return;
    }
    if (e.key !== ' ' && e.key !== 'Spacebar') return;
    const t = e.target as HTMLElement | null;
    if (t && t.closest('input, textarea, select, button, a, [contenteditable="true"]')) return;
    if (app.overlayOpen || presetModal) return;
    e.preventDefault();
    toggleMain();
  }

  function setTask(e: Event) {
    const value = (e.currentTarget as HTMLSelectElement).value;
    app.setTimerTask(value || null);
  }

  function addPreset() {
    if (newFocus < 5 || newBreak < 1 || newLong < 5 || newEvery < 2) {
      presetError = tr('Use at least 5 min focus, 1 min break, 5 min long break and 2 rounds.');
      return;
    }
    presetError = '';
    app.saveTimerPreset({
      id: '', name: newName.trim() || `${newFocus} / ${newBreak}`, focusMin: newFocus, breakMin: newBreak,
      longBreakMin: newLong, longBreakEvery: newEvery
    });
    newName = '';
  }

  function deletePreset(p: TimerPreset) {
    app.deleteTimerPreset(p.id);
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div class="focus-view">
  <div class="focus-inner">
    {#if idle}
      <div class="focus-center">
        <div class="task-above">
          <span class="above-label">{isBreak ? tr('Break between sessions') : tr('Working on')}</span>
          <select class="task-select" value={timer.taskId ?? ''} onchange={setTask} aria-label={tr('Link a task to this timer')} title={tr('Link a task so your focus time is recorded on it')}>
            <option value="">{tr('No task')}</option>
            {#each openTasks as task (task.id)}
              <option value={task.id}>{task.done ? tr('Done') + ' · ' : ''}{task.title}{task.spentMinutes > 0 ? ` · ${tr('{t} done', { t: fmtDuration(task.spentMinutes) })}` : ''}</option>
            {/each}
          </select>
          {#if linkedTask}
            <div class="linked-task">
              {#if linkedSubject}<span class="subject-chip" style={`--sc: ${subjectColor(linkedSubject.color)};`}>{linkedSubject.shortName}</span>{/if}
              <span class="linked-title truncate">{linkedTask.title}</span>
              <span class="linked-spent" title={tr('Focus time recorded on this task')}>{tr('Recorded')} {fmtDuration(linkedTask.spentMinutes)}</span>
            </div>
          {/if}
        </div>

        <div class="phase-line">{phaseTitle}{#if timer.phase === 'focus' && timer.round > 0 && timer.lastFinishedAt} · {tr('session finished')}{/if}</div>

        <FlipClock value={fmtClock(remaining)} label={tr('{m} minutes and {s} seconds remaining', { m: Math.floor(remaining / 60), s: remaining % 60 })} />

        <div class="line-wrap">
          {#if currentLine}
            <p class="motivation-line"><span>{currentLine.text}</span></p>
          {:else}
            <p class="motivation-line empty-line">{tr('All lines for this set are turned off.')} <button class="link-btn" onclick={() => app.openModal('motivation')}>{tr('Turn some on')}</button></p>
          {/if}
        </div>

        <div class="round-dots" aria-label={tr('Round {a} of {b}', { a: Math.min(timer.round + 1, preset.longBreakEvery), b: preset.longBreakEvery })}>
          {#each Array.from({ length: preset.longBreakEvery }, (_, i) => i) as i (i)}
            <span class="round-dot" class:filled={i < timer.round} class:current={i === timer.round && timer.phase === 'focus'}></span>
          {/each}
          <span class="round-text">{tr('{a} / {b} rounds done', { a: timer.round, b: preset.longBreakEvery })}</span>
        </div>

        <div class="preset-row" role="group" aria-label={tr('Timer preset')}>
          {#each app.data.timerPresets as p (p.id)}
            <button class="preset-chip" class:active={p.id === timer.presetId} onclick={() => app.setTimerPreset(p.id)} title={`${p.name}: ${p.focusMin} min focus, ${p.breakMin} min break, long break ${p.longBreakMin} min after ${p.longBreakEvery} rounds`}>
              {p.name}
            </button>
          {/each}
          <button class="preset-chip custom" onclick={() => (presetModal = true)} title={tr('View, add or remove timer presets')}><Icon name="plus" size={18} /> {tr('Custom')}</button>
        </div>

        <button class="start-btn" onclick={toggleMain} aria-label={mainLabel}>
          <Icon name="play" size={20} /> {mainLabel}
        </button>
        <button class="edit-lines" onclick={() => app.openModal('motivation')} title={tr('Add, edit or turn off motivational lines')}>{tr('Edit messages')}</button>

        {#if classSoon && nextClass}
          <div class="class-soon" role="status">
            <Icon name="bell" size={18} />
            <span><strong>{app.subject(nextClass.occ.subjectId)?.name ?? tr('Class')}</strong> {tr('starts at {time} ({clock}), before this focus session ends at {end}. You can pause, shorten, or finish early.', { time: nextClass.start, clock: msToTime(nextClass.startMs), end: msToTime(endsAtMs) })}</span>
          </div>
        {/if}
      </div>

      <footer class="focus-foot">
        <span><span class="kbd">Space</span> {tr('start or pause')}</span>
        <span>{tr('Timer keeps real time while minimized or asleep.')}</span>
        <span><span class="kbd">Esc</span> {tr('leave Focus')}</span>
      </footer>
    {:else}
      <header class="running-head">
        <div class="running-phase">
          <span class="phase-label"><span class="phase-dot" aria-hidden="true"></span>{phaseTitle}</span>
          <span class="phase-hint">{phaseHint}</span>
        </div>
        <div class="round-number" aria-live="off">{tr('Round {a} of {b}', { a: roundNow, b: preset.longBreakEvery })}</div>
      </header>

      <div class="focus-center running">
        <div class="task-above">
          <span class="above-label">{isBreak ? tr('Break between sessions') : tr('Working on')}</span>
          <select class="task-select" value={timer.taskId ?? ''} onchange={setTask} aria-label={tr('Link a task to this timer')} title={tr('Link a task so your focus time is recorded on it')}>
            <option value="">{tr('No task')}</option>
            {#each openTasks as task (task.id)}
              <option value={task.id}>{task.done ? tr('Done') + ' · ' : ''}{task.title}{task.spentMinutes > 0 ? ` · ${tr('{t} done', { t: fmtDuration(task.spentMinutes) })}` : ''}</option>
            {/each}
          </select>
          {#if linkedTask}
            <div class="linked-task">
              {#if linkedSubject}<span class="subject-chip" style={`--sc: ${subjectColor(linkedSubject.color)};`}>{linkedSubject.shortName}</span>{/if}
              <span class="linked-title truncate">{linkedTask.title}</span>
              <span class="linked-spent" title={tr('Focus time recorded on this task')}>{tr('Recorded')} {fmtDuration(linkedTask.spentMinutes)}</span>
            </div>
          {/if}
        </div>

        <FlipClock value={fmtClock(remaining)} label={tr('{m} minutes and {s} seconds remaining', { m: Math.floor(remaining / 60), s: remaining % 60 })} />

        <div class="line-wrap">
          {#if currentLine}
            <p class="motivation-line"><span>{currentLine.text}</span></p>
          {:else}
            <p class="motivation-line empty-line">{tr('All lines for this set are turned off.')} <button class="link-btn" onclick={() => app.openModal('motivation')}>{tr('Turn some on')}</button></p>
          {/if}
        </div>

        <div class="round-dots" aria-hidden="true">
          {#each Array.from({ length: preset.longBreakEvery }, (_, i) => i) as i (i)}
            <span class="round-dot" class:filled={i < timer.round || (timer.phase === 'longBreak' && timer.round >= preset.longBreakEvery)} class:current={i === timer.round && timer.phase === 'focus'}></span>
          {/each}
        </div>

        <div class="running-controls">
          <button class="btn primary run-main" onclick={toggleMain}>
            <Icon name={timer.status === 'running' ? 'pause' : 'play'} size={18} /> {mainLabel}
          </button>
          <button class="btn" onclick={() => app.addFiveMinutes()} title={tr('Add five minutes to this phase')}>+5 {tr('min')}</button>
          <button class="btn" onclick={() => app.skipTimer()} title={tr('Skip to the next phase')}>{tr('Skip')}</button>
          <button class="btn" onclick={() => app.resetTimer()} title={tr('Reset the cycle to the start')}>{tr('Reset')}</button>
        </div>

        {#if classSoon && nextClass}
          <div class="class-soon" role="status">
            <Icon name="bell" size={18} />
            <span><strong>{app.subject(nextClass.occ.subjectId)?.name ?? tr('Class')}</strong> {tr('starts at {time} ({clock}), before this focus session ends at {end}. You can pause, shorten, or finish early.', { time: nextClass.start, clock: msToTime(nextClass.startMs), end: msToTime(endsAtMs) })}</span>
          </div>
        {/if}
      </div>

      <footer class="focus-foot">
        <span><span class="kbd">Space</span> {tr('start or pause')}</span>
        <span>{tr('Timer keeps real time while minimized or asleep.')}</span>
        <span><span class="kbd">Esc</span> {tr('leave Focus')} · {tr('the timer keeps running')}</span>
      </footer>
    {/if}
  </div>
</div>

{#if presetModal}
  <Modal title={tr('Timer presets')} subtitle={tr('Built-in 25/5 and 50/10 presets, plus your own.')} onclose={() => (presetModal = false)}>
    <div class="preset-list">
      {#each app.data.timerPresets as p (p.id)}
        <div class="preset-row-item" class:is-active={p.id === timer.presetId}>
          <div class="preset-info">
            <div class="strong">{p.name} {#if p.id === timer.presetId}<span class="chip outline">{tr('In use')}</span>{/if}</div>
            <div class="hint">{tr('{f} min focus · {b} min break · {l} min long break after {e} rounds', { f: p.focusMin, b: p.breakMin, l: p.longBreakMin, e: p.longBreakEvery })}</div>
          </div>
          <div class="row">
            {#if p.id !== timer.presetId}
              <button class="btn xs" onclick={() => app.setTimerPreset(p.id)} disabled={timer.status !== 'idle'} title={timer.status !== 'idle' ? tr('Finish or reset the current timer first') : tr('Use this preset')}>{tr('Use')}</button>
            {/if}
            <button class="btn icon xs ghost" onclick={() => deletePreset(p)} title={tr('Delete preset')} aria-label={tr('Delete preset {name}', { name: p.name })} disabled={app.data.timerPresets.length <= 1}><Icon name="trash" size={18} /></button>
          </div>
        </div>
      {/each}
    </div>
    <hr class="divider" />
    <div class="stack tight">
      <span class="section-title">{tr('New custom preset')}</span>
      <div class="field">
        <label for="fp-name">{tr('Name')}</label>
        <input id="fp-name" class="input sm" bind:value={newName} placeholder={tr('e.g. 15 / 3 reading')} maxlength="24" />
      </div>
      <div class="preset-form-grid">
        <div class="field"><label for="fp-focus">{tr('Focus min')}</label><input id="fp-focus" class="input sm" type="number" min="5" max="180" bind:value={newFocus} /></div>
        <div class="field"><label for="fp-break">{tr('Break min')}</label><input id="fp-break" class="input sm" type="number" min="1" max="60" bind:value={newBreak} /></div>
        <div class="field"><label for="fp-long">{tr('Long break')}</label><input id="fp-long" class="input sm" type="number" min="5" max="90" bind:value={newLong} /></div>
        <div class="field"><label for="fp-every">{tr('Every N rounds')}</label><input id="fp-every" class="input sm" type="number" min="2" max="8" bind:value={newEvery} /></div>
      </div>
      {#if presetError}<div class="error-text" role="alert">{presetError}</div>{/if}
      <div class="row end">
        <button class="btn sm primary" onclick={addPreset}><Icon name="plus" size={18} /> {tr('Add preset')}</button>
      </div>
      <p class="hint">{tr('New presets become active straight away when the timer is at rest. The 25/5 and 50/10 presets can be removed if you do not need them.')}</p>
    </div>
  </Modal>
{/if}

{#if app.timerConflict}
  <Modal title={tr('A class starts before this session ends')} size="narrow" onclose={() => app.cancelTimerConflict()}>
    <div class="conflict-box">
      <div class="conflict-icon"><Icon name="bell" size={20} /></div>
      <div class="stack tight">
        <p><strong>{app.timerConflict.className}</strong> {tr('starts at')} <strong>{conflictStart}</strong>{app.timerConflict.room ? ' ' + tr('in room {room}', { room: app.timerConflict.room }) : ''}.</p>
        <p>{tr('Your focus session would end at')} <strong>{conflictEnd}</strong>, {tr('after the class begins.')}</p>
      </div>
    </div>
    <p class="hint">{tr('You can shorten this session so it ends 30 seconds before the class starts. Your progress still counts on the linked task.')}</p>
    <div class="dialog-foot embedded">
      <button class="btn sm ghost" onclick={() => app.cancelTimerConflict()}>{tr('Not now')}</button>
      <button class="btn sm" onclick={() => app.keepTimerAndStart()}>{tr('Keep full time')}</button>
      <button class="btn sm primary" onclick={() => app.shortenAndStartTimer()}><Icon name="play" size={18} /> {tr('Shorten to {n} min', { n: conflictShort })}</button>
    </div>
  </Modal>
{/if}

<style>
  .focus-view {
    height: 100%;
    min-height: 0;
    overflow: hidden;
    background: transparent;
    color: var(--text);
  }
  .focus-inner {
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 24px 32px 16px;
  }
  .focus-center {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    text-align: center;
    padding: 8px 0;
    overflow-y: auto;
  }
  .focus-center.running {
    gap: 12px;
  }
  .task-above {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    max-width: min(560px, 100%);
    min-width: 0;
  }
  .above-label {
    font-size: 14px;
    color: var(--muted);
  }
  .task-select {
    max-width: min(440px, 100%);
    min-height: 40px;
    padding: 4px 10px;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: var(--raised);
    color: var(--text);
    font-size: 14px;
    font-weight: 500;
    text-align: center;
    cursor: pointer;
  }
  .task-select:hover {
    border-color: var(--line-strong);
  }
  .task-select:focus {
    border-color: var(--accent);
    outline: 2px solid var(--accent-subtle);
  }
  .linked-task {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 6px 10px;
    max-width: 100%;
    min-width: 0;
    margin-top: 2px;
  }
  .linked-title {
    font-size: 14px;
    font-weight: 500;
    color: var(--text);
    max-width: 100%;
  }
  .linked-spent {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
  }
  .phase-line {
    font-size: 14px;
    color: var(--muted);
  }
  .line-wrap {
    min-height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    max-width: min(560px, 100%);
  }
  .motivation-line {
    font-size: 14px;
    line-height: 1.5;
    color: var(--muted);
    font-weight: 400;
  }
  .motivation-line.empty-line {
    font-size: 14px;
    color: var(--muted);
  }
  .link-btn {
    color: var(--text);
    font-weight: 500;
    text-decoration: underline;
    text-underline-offset: 2px;
    min-height: 32px;
    padding: 0 2px;
  }
  .round-dots {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 6px;
    min-height: 24px;
  }
  .round-dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    border: 1.5px solid var(--line-strong);
    background: transparent;
  }
  .round-dot.filled {
    background: var(--accent);
    border-color: var(--accent);
  }
  .round-dot.current {
    border-color: var(--accent);
  }
  .round-text {
    margin-left: 4px;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 12px;
    font-weight: 400;
    color: var(--muted);
  }
  .preset-row {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 6px;
    max-width: 560px;
  }
  .preset-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 40px;
    padding: 0 14px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--muted);
    font-size: 14px;
    font-weight: 500;
  }
  .preset-chip:hover {
    color: var(--text);
    background: var(--raised);
  }
  .preset-chip.active {
    background: var(--accent-subtle);
    border-color: var(--accent-border);
    color: var(--accent);
    font-weight: 600;
  }
  .preset-chip.custom {
    border-color: var(--line);
  }
  .start-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-width: 220px;
    min-height: 52px;
    padding: 0 20px;
    border-radius: 8px;
    background: var(--primary);
    color: var(--on-primary);
    font-size: 14px;
    font-weight: 600;
  }
  .start-btn:hover {
    background: var(--primary-hover);
  }
  .edit-lines {
    min-height: 44px;
    padding: 0 10px;
    border-radius: 8px;
    color: var(--muted);
    font-size: 14px;
  }
  .edit-lines:hover {
    color: var(--text);
    background: var(--raised);
  }
  .class-soon {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    max-width: 560px;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--card);
    border: 1px solid var(--line-strong);
    color: var(--sub);
    font-size: 13px;
    line-height: 1.5;
    text-align: left;
  }
  .class-soon strong {
    color: var(--text);
    font-weight: 600;
  }
  .running-head {
    flex: 0 0 auto;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
  }
  .running-phase {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .phase-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 14px;
    font-weight: 600;
    color: var(--text);
  }
  .phase-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
  }
  .phase-hint {
    font-size: 13px;
    color: var(--muted);
  }
  .round-number {
    font-size: 14px;
    font-weight: 500;
    color: var(--sub);
    white-space: nowrap;
    min-height: 32px;
    display: inline-flex;
    align-items: center;
  }
  .running-controls {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 4px;
  }
  .run-main {
    min-width: 132px;
  }
  .focus-foot {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 8px 18px;
    padding-top: 10px;
    font-size: 12px;
    color: var(--muted);
  }
  .focus-foot span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .preset-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .preset-row-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 52px;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--card);
    border: 1px solid transparent;
  }
  .preset-row-item.is-active {
    border-color: var(--line-strong);
  }
  .preset-info {
    min-width: 0;
  }
  .preset-info .strong {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
  }
  .preset-form-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .conflict-box {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 12px;
    border-radius: 8px;
    background: var(--card);
    margin-bottom: 10px;
  }
  .conflict-icon {
    width: 40px;
    height: 40px;
    flex: 0 0 40px;
    border-radius: 8px;
    background: var(--raised);
    color: var(--text);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .conflict-box p {
    font-size: 14px;
    line-height: 1.5;
  }
  .dialog-foot.embedded {
    margin: 4px -20px -18px;
    padding: 12px 20px 16px;
  }
</style>
