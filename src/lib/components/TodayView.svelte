<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { addDays, dateTimeMs, fmtDuration, minToTime, parseISO, relativeDay, timeToMin, todayISO } from '$lib/date';
  import { activeOccurrences, dayFreeMinutes, examCountdownText, getOccurrences, getPeriodsForDate, isHolidayOn, nextExam } from '$lib/timetable';
  import { subjectColor } from '$lib/colors';
  import { t } from '$lib/i18n';
  import type { Occurrence, Subject, Task } from '$lib/types';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);
  import Icon from './Icon.svelte';

  interface UpItem {
    id: string; kind: 'class' | 'task'; title: string; subject?: Subject; startMs: number; endMs: number;
    start: string; end: string; place: string; person: string; bring: string[]; occ?: Occurrence; task?: Task;
  }

  interface NextInfo {
    item: UpItem; current: boolean; dayNote: string; remaining: number; progress: number; doneForToday: boolean;
  }

  let pop = $state<'reminders' | 'add' | null>(null);
  let showToday = $state(false);

  function countdownWords(ms: number): string {
    const totalMin = Math.max(0, Math.floor(ms / 60000));
    const days = Math.floor(totalMin / 1440);
    const hours = Math.floor((totalMin % 1440) / 60);
    const mins = totalMin % 60;
    if (app.lang === 'vi') {
      if (days > 0) return `${days} ngày ${hours} giờ`;
      if (hours > 0) return `${hours} giờ ${mins} phút`;
      return mins > 0 ? `${mins} phút` : 'dưới 1 phút';
    }
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return mins > 0 ? `${mins}m` : 'under 1m';
  }

  function headerDate(date: string): string {
    try {
      return new Intl.DateTimeFormat(app.lang === 'vi' ? 'vi-VN' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).format(parseISO(date));
    } catch {
      return date;
    }
  }

  function eventsFor(date: string): UpItem[] {
    const periods = getPeriodsForDate(app.data, date);
    const out: UpItem[] = [];
    for (const occ of activeOccurrences(getOccurrences(app.data, date))) {
      const subject = app.subject(occ.subjectId);
      if (!subject) continue;
      const start = periods[occ.periodIndex]?.start ?? '00:00';
      const end = periods[Math.min(periods.length - 1, occ.periodIndex + occ.span - 1)]?.end ?? start;
      out.push({
        id: `c:${occ.key}`, kind: 'class', title: subject.name, subject, startMs: dateTimeMs(date, start), endMs: dateTimeMs(date, end),
        start, end, place: occ.room ? tr('Room {r}', { r: occ.room }) : tr('No room set'), person: occ.teacher, bring: subject.bring, occ
      });
    }
    for (const task of app.data.tasks) {
      if (task.done || task.scheduledDate !== date || !task.scheduledStart) continue;
      const dur = Math.max(5, task.scheduledMinutes ?? task.estimateMinutes);
      const startMs = dateTimeMs(date, task.scheduledStart);
      const subject = app.subject(task.subjectId);
      out.push({
        id: `t:${task.id}`, kind: 'task', title: task.title, subject, startMs, endMs: startMs + dur * 60_000,
        start: task.scheduledStart, end: minToTime(timeToMin(task.scheduledStart) + dur), place: tr('Study task'), person: '', bring: [], task
      });
    }
    return out.sort((a, b) => a.startMs - b.startMs);
  }

  let upcoming = $derived.by(() => {
    const today = todayISO();
    const map = new Map<string, UpItem[]>();
    const days = new Set<string>([app.selectedDate]);
    for (let i = 0; i < 10; i++) days.add(addDays(today, i));
    for (const d of days) map.set(d, eventsFor(d));
    return map;
  });

  let nextInfo = $derived.by((): NextInfo | null => {
    const now = app.now;
    const today = todayISO();
    const selected = app.selectedDate;
    const sel = upcoming.get(selected) ?? [];
    if (selected === today) {
      const live = sel.find((e) => now < e.endMs);
      if (live) {
        const current = now >= live.startMs;
        return {
          item: live, current, dayNote: current ? 'Today' : 'Today',
          remaining: Math.max(0, current ? live.endMs - now : live.startMs - now),
          progress: current ? Math.min(1, Math.max(0, (now - live.startMs) / Math.max(1, live.endMs - live.startMs))) : 0,
          doneForToday: false
        };
      }
      for (let i = 1; i < 10; i++) {
        const d = addDays(today, i);
        const list = upcoming.get(d) ?? [];
        if (list.length) {
          const first = list[0];
          return {
            item: first, current: false, dayNote: relativeDay(d, today), remaining: Math.max(0, first.startMs - now), progress: 0,
            doneForToday: sel.length > 0
          };
        }
      }
      return null;
    }
    const live = sel.find((e) => e.endMs > now) ?? sel[0];
    if (!live) return null;
    const current = now >= live.startMs && now < live.endMs;
    const future = now < live.startMs;
    return {
      item: live, current, dayNote: relativeDay(selected, today),
      remaining: future ? Math.max(0, live.startMs - now) : current ? Math.max(0, live.endMs - now) : 0,
      progress: current ? Math.min(1, Math.max(0, (now - live.startMs) / Math.max(1, live.endMs - live.startMs))) : 0,
      doneForToday: false
    };
  });

  let facts = $derived.by(() => {
    const date = app.selectedDate;
    const occs = activeOccurrences(getOccurrences(app.data, date));
    const planned = app.data.tasks.filter((t) => !t.done && t.scheduledDate === date);
    const dueToday = app.data.tasks.filter((t) => !t.done && t.dueDate === date);
    const exam = nextExam(app.data, todayISO());
    const tomorrow = addDays(todayISO(), 1);
    const packKeys = new Set<string>();
    for (const occ of activeOccurrences(getOccurrences(app.data, tomorrow))) {
      const subject = app.subject(occ.subjectId);
      if (!subject) continue;
      for (const item of subject.bring) packKeys.add(`${subject.id}:${item}`);
    }
    return {
      classes: occs.length, planned: planned.length, dueToday: dueToday.length,
      freeMinutes: dayFreeMinutes(app.data, date), exam, packCount: packKeys.size,
      holiday: isHolidayOn(app.data, date),
      tomorrowHoliday: isHolidayOn(app.data, tomorrow)
    };
  });

  let eyebrow = $derived.by(() => {
    const info = nextInfo;
    if (!info) return tr('All clear');
    const what = tr(info.item.kind === 'task' ? 'Next task' : 'Next class');
    if (info.current) return tr('In progress · ends in {t}', { t: countdownWords(info.remaining) });
    if (info.doneForToday) return tr("School's done. {what} in {t}", { what, t: countdownWords(info.remaining) });
    return tr('{what} in {t}', { what, t: countdownWords(info.remaining) });
  });

  let todayEvents = $derived(upcoming.get(app.selectedDate) ?? []);
  let restToday = $derived.by(() => {
    if (app.selectedDate !== todayISO() || !nextInfo?.current) return [];
    const current = nextInfo.item;
    return todayEvents.filter((e) => e.id !== current.id && e.startMs >= current.endMs);
  });
  let foldedToday = $derived.by(() => {
    if (app.selectedDate === todayISO() && nextInfo?.current) {
      return todayEvents.filter((e) => e.endMs <= app.now);
    }
    return todayEvents;
  });

  let tomorrowClasses = $derived.by(() => {
    const date = addDays(todayISO(), 1);
    const periods = getPeriodsForDate(app.data, date);
    return activeOccurrences(getOccurrences(app.data, date))
      .map((occ) => {
        const subject = app.subject(occ.subjectId);
        const start = periods[occ.periodIndex]?.start ?? '';
        const end = periods[Math.min(periods.length - 1, occ.periodIndex + occ.span - 1)]?.end ?? start;
        return subject ? { key: occ.key, subject, occ, start, end } : null;
      })
      .filter((x): x is NonNullable<typeof x> => !!x)
      .sort((a, b) => a.occ.periodIndex - b.occ.periodIndex);
  });

  function openItem(item: UpItem) {
    if (item.kind === 'class' && item.occ) app.openOccurrence(item.occ);
    else if (item.task) app.openTask(item.task.id);
  }

  function focusOnNext() {
    const info = nextInfo;
    if (info?.item.kind === 'task' && info.item.task) app.setTimerTask(info.item.task.id);
    app.go('focus');
  }

  function openReminderSettings() {
    pop = null;
    app.setSettingsTab('reminders');
    app.go('settings');
  }

  function addClassFromToday() {
    pop = null;
    const term = app.activeTerm;
    const date = app.selectedDate >= term.startDate && app.selectedDate <= term.endDate ? app.selectedDate : todayISO();
    const periods = getPeriodsForDate(app.data, date);
    const busy = activeOccurrences(getOccurrences(app.data, date));
    const periodIndex = periods.findIndex((_, i) => !busy.some((o) => i >= o.periodIndex && i < o.periodIndex + o.span));
    app.go('week');
    if (periodIndex < 0) {
      app.notify(tr('No empty period on this date. Pick a cell in Week view.'));
      return;
    }
    app.selectDate(date);
    app.openQuickAdd('class', { date, periodIndex });
  }

  function onWindowPointerDown(e: PointerEvent) {
    if (!pop) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('.header-pop')) return;
    pop = null;
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && pop) {
      e.stopPropagation();
      pop = null;
    }
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeydown} />

<div class="today-view">
  <header class="today-head">
    <label class="date-pick" title={tr('Jump to any date')}>
      <h1>{headerDate(app.selectedDate)}</h1>
      <input
        type="date"
        aria-label={tr('Jump to date')}
        value={app.selectedDate}
        onchange={(e) => { if (e.currentTarget.value) app.jumpToDate(e.currentTarget.value); }}
      />
    </label>
    <div class="head-actions">
      <button class="btn" onclick={() => app.openSearch()} title={tr('Search classes, tasks and exams (Ctrl K)')}>
        {tr('Search')} · Ctrl K
      </button>
      <div class="header-pop">
        <button class="btn" class:active={pop === 'reminders'} aria-expanded={pop === 'reminders'} onclick={() => (pop = pop === 'reminders' ? null : 'reminders')}>
          {tr('Reminders')}
        </button>
        {#if pop === 'reminders'}
          <div class="menu today-pop reminders-pop" role="dialog" aria-label={tr('Reminders')}>
            <div class="pop-title">{tr('Reminders')}</div>
            <label class="pop-check"><input type="checkbox" checked={app.data.settings.remindersEnabled} onchange={(e) => app.updateSettings({ remindersEnabled: e.currentTarget.checked })} /> {tr('Show class reminders')}</label>
            <label class="pop-row"><span>{tr('Remind before class')}</span>
              <select class="select sm pop-select" value={app.data.settings.reminderLeadMinutes} onchange={(e) => app.updateSettings({ reminderLeadMinutes: Math.max(0, Math.round(Number(e.currentTarget.value) || 0)) })}>
                <option value={0}>{tr('At start')}</option>{#each [5, 10, 15, 20, 30, 45, 60] as m (m)}<option value={m}>{tr('{n} min', { n: m })}</option>{/each}
              </select>
            </label>
            <button class="btn sm block" onclick={() => { if (app.data.mutedDate === todayISO()) app.unmuteReminders(); else app.muteRemindersToday(); }}>
              {app.data.mutedDate === todayISO() ? tr('Turn reminders back on today') : tr('Mute reminders for today')}
            </button>
            <label class="pop-check"><input type="checkbox" checked={app.data.settings.quietEnabled} onchange={(e) => app.updateSettings({ quietEnabled: e.currentTarget.checked })} /> {tr('Quiet hours')}</label>
            {#if app.data.settings.quietEnabled}
              <div class="pop-quiet">
                <label><span>{tr('From')}</span><input class="input sm" type="time" value={app.data.settings.quietStart} onchange={(e) => app.updateSettings({ quietStart: e.currentTarget.value })} /></label>
                <label><span>{tr('Until')}</span><input class="input sm" type="time" value={app.data.settings.quietEnd} onchange={(e) => app.updateSettings({ quietEnd: e.currentTarget.value })} /></label>
              </div>
            {/if}
            <div class="pop-links">
              <button class="pop-link" onclick={() => app.testNotification()}><Icon name="bell" size={18} /> {tr('Send test')}</button>
              <button class="pop-link" onclick={openReminderSettings}>{tr('Reminder settings')}</button>
            </div>
          </div>
        {/if}
      </div>
      <div class="header-pop">
        <button class="btn primary" aria-expanded={pop === 'add'} onclick={() => (pop = pop === 'add' ? null : 'add')}>{tr('Add')}</button>
        {#if pop === 'add'}
          <div class="menu today-pop add-pop" role="menu" aria-label={tr('Add')}>
            <button class="menu-item" role="menuitem" onclick={() => { pop = null; app.openQuickAdd('task'); }}><Icon name="plus" size={18} /> {tr('New task')}</button>
            <button class="menu-item" role="menuitem" onclick={addClassFromToday}><Icon name="calendar" size={18} /> {tr('New class')}</button>
            <button class="menu-item" role="menuitem" onclick={() => { pop = null; app.setSettingsTab('planner'); app.go('settings'); }}><Icon name="flag" size={18} /> {tr('Add exam or holiday…')}</button>
          </div>
        {/if}
      </div>
    </div>
  </header>

  <div class="today-scroll">
    <div class="today-col">
      <section class="hero" aria-label={tr('Next up')}>
        {#if facts.holiday}
          <div class="hero-holiday"><Icon name="coffee" size={18} /> {tr('Day off')} · {facts.holiday.name}</div>
        {/if}
        {#if nextInfo}
          {@const item = nextInfo.item}
          <div class="hero-eyebrow">{eyebrow}</div>
          <button class="hero-subject" onclick={() => openItem(item)} title="Open details">
            <span class="hero-dot" style={`--sc: ${subjectColor(item.subject?.color)};`}></span>
            {item.title}
          </button>
          <div class="hero-meta">
            {#if item.kind === 'class' && nextInfo.dayNote === 'Today' && nextInfo.current}
              <span>{tr('Today')}</span><span>·</span><span class="mono">{item.start}–{item.end}</span>
              {#if item.place}<span>·</span><span class="truncate">{item.place}</span>{/if}
              {#if item.person}<span>·</span><span class="truncate">{item.person}</span>{/if}
            {:else}
              <span>{tr(nextInfo.dayNote)}</span><span>·</span><span class="mono">{item.start}–{item.end}</span>
              {#if item.place}<span>·</span><span class="truncate">{item.place}</span>{/if}
              {#if item.person}<span>·</span><span class="truncate">{item.person}</span>{/if}
            {/if}
          </div>
          {#if nextInfo.current}
            <div class="progress hero-progress" aria-label="Class progress"><span style={`transform: scaleX(${nextInfo.progress});`}></span></div>
          {/if}
          {#if item.kind === 'class' && item.subject?.bring.length}
            <div class="hero-bring"><Icon name="briefcase" size={18} /><span class="truncate">{tr('Bring:')} {item.subject.bring.join(', ')}</span></div>
          {/if}
          {#if item.kind === 'task'}
            <div class="hero-extra">
              <button class="btn sm" onclick={focusOnNext}><Icon name="focus" size={18} /> {tr('Focus on this task')}</button>
            </div>
          {/if}
        {:else}
          <div class="hero-eyebrow">{tr('All clear')}</div>
          <div class="hero-empty-title">{tr('Nothing planned ahead')}</div>
          <p class="hero-empty-text">{tr('No classes or planned tasks ahead. A good moment to plan a short study session.')}</p>
          <div class="hero-extra">
            <button class="btn primary" onclick={() => app.openQuickAdd('task')}><Icon name="plus" size={18} /> {tr('Add a task')}</button>
            <button class="btn" onclick={() => app.go('week')}>{tr('Open week')}</button>
          </div>
        {/if}
      </section>

      <div class="hero-actions">
        <button class="btn" onclick={() => app.openModal('pack')} title={tr("Checklist built from tomorrow's classes")}>
          {tr('Pack for tomorrow')} · {tr('{n} items', { n: facts.packCount })}
        </button>
        {#if facts.exam}
          <button class="btn" onclick={() => { app.setSettingsTab('planner'); app.go('settings'); }} title={`${facts.exam.exam.title} · ${facts.exam.exam.date} ${facts.exam.exam.time}`}>
            {facts.exam.exam.title} {examCountdownText(facts.exam.daysLeft, app.lang)}
          </button>
        {/if}
      </div>

      {#if restToday.length}
        <section class="list-section" aria-label={tr('Rest of today')}>
          <h2>{tr('Rest of today')}</h2>
          <div class="row-list">
            {#each restToday as item (item.id)}
              <button class="simple-row" onclick={() => openItem(item)} title="Open details">
                <span class="row-time">{item.start}–{item.end}</span>
                <span class="row-dot" style={`--sc: ${subjectColor(item.subject?.color)};`}></span>
                <span class="row-name truncate">{item.title}</span>
                <span class="row-where truncate">{item.place}</span>
              </button>
            {/each}
          </div>
        </section>
      {/if}

      <section class="list-section" aria-label={tr('Tomorrow')}>
        <h2>{tr('Tomorrow')}</h2>
        {#if facts.tomorrowHoliday}
          <div class="list-note"><Icon name="coffee" size={18} /> {facts.tomorrowHoliday.name} · {tr('no classes')}</div>
        {:else if tomorrowClasses.length === 0}
          <div class="list-note">{tr('No classes tomorrow.')}</div>
        {:else}
          <div class="row-list">
            {#each tomorrowClasses as row (row.key)}
              <button class="simple-row" onclick={() => app.openOccurrence(row.occ)} title="Open class details">
                <span class="row-time">{row.start}–{row.end}</span>
                <span class="row-dot" style={`--sc: ${subjectColor(row.subject.color)};`}></span>
                <span class="row-name truncate">{row.subject.name}</span>
                <span class="row-where truncate">{row.occ.room || tr('No room')}</span>
              </button>
            {/each}
          </div>
        {/if}
      </section>

      <section class="past-section" aria-label={tr("Today's classes")}>
        <button class="fold-btn" aria-expanded={showToday} onclick={() => (showToday = !showToday)}>
          {showToday ? tr("Hide today's classes") : tr("Show today's classes · {n}", { n: foldedToday.length })}
        </button>
        {#if showToday}
          <div class="fold-body">
            <div class="fold-summary">
              {tr('{classes} classes · {planned} planned · {free} free · {due} due today', { classes: facts.classes, planned: facts.planned, free: fmtDuration(facts.freeMinutes), due: facts.dueToday })}
            </div>
            {#if foldedToday.length === 0}
              <div class="list-note">{tr('No classes or planned tasks for this date.')}</div>
            {:else}
              <div class="row-list">
                {#each foldedToday as item (item.id)}
                  <button class="simple-row" onclick={() => openItem(item)} title="Open details">
                    <span class="row-time">{item.start}–{item.end}</span>
                    <span class="row-dot" style={`--sc: ${subjectColor(item.subject?.color)};`}></span>
                    <span class="row-name truncate">{item.title}</span>
                    <span class="row-where truncate">{item.place}</span>
                  </button>
                {/each}
              </div>
            {/if}
            <button class="fold-link" onclick={() => app.go('tasks')}>{tr('Open tasks · {n} due today', { n: facts.dueToday })}</button>
          </div>
        {/if}
      </section>
    </div>
  </div>
</div>

<style>
  .today-view {
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .today-head {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
    max-width: 816px;
    margin: 0 auto;
    padding: 24px 28px 8px;
    position: relative;
    z-index: 30;
  }
  .date-pick {
    position: relative;
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    padding: 0 4px;
    border-radius: 8px;
    cursor: pointer;
    min-width: 0;
  }
  .date-pick:hover {
    background: var(--raised);
  }
  .date-pick:focus-within {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
  }
  .date-pick h1 {
    font-size: 24px;
    font-weight: 600;
    line-height: 1.2;
    color: var(--text);
    white-space: nowrap;
  }
  .date-pick input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    cursor: pointer;
    border: 0;
    padding: 0;
  }
  .head-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 0 0 auto;
  }
  .header-pop {
    position: relative;
  }
  .today-pop.menu {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    left: auto;
    z-index: 70;
  }
  .add-pop.menu {
    min-width: 232px;
    max-width: 260px;
  }
  .reminders-pop.menu {
    width: 332px;
    max-width: calc(100vw - 32px);
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .pop-title {
    font-size: 16px;
    font-weight: 600;
    padding: 2px 2px 4px;
  }
  .pop-check {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    font-size: 14px;
    color: var(--text);
    cursor: pointer;
  }
  .pop-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 44px;
    font-size: 14px;
  }
  .pop-select {
    width: 112px;
    flex: 0 0 112px;
  }
  .pop-quiet {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .pop-quiet label {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 12px;
    color: var(--muted);
  }
  .pop-links {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-top: 6px;
    border-top: 1px solid var(--line);
  }
  .pop-link {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 40px;
    padding: 0 6px;
    border-radius: 8px;
    font-size: 13px;
    color: var(--text);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .pop-link:hover {
    background: var(--raised);
  }
  .today-scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 8px 28px 40px;
  }
  .today-col {
    width: 100%;
    max-width: 760px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 18px;
    padding-top: 8px;
  }
  .hero {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    min-width: 0;
    width: 100%;
    padding: 20px;
    border-radius: 12px;
    background: var(--card);
    border: 1px solid var(--line);
  }
  .hero-holiday {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    color: var(--sub);
    margin-bottom: 2px;
  }
  .hero-eyebrow {
    font-size: 13px;
    font-weight: 500;
    color: var(--accent);
  }
  .hero-subject {
    display: inline-flex;
    align-items: center;
    gap: 12px;
    max-width: 100%;
    font-size: 30px;
    font-weight: 600;
    line-height: 1.2;
    letter-spacing: -0.02em;
    color: var(--text);
    text-align: left;
    border-radius: 8px;
  }
  .hero-subject:hover {
    opacity: 0.82;
  }
  .hero-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--sc, var(--muted));
    flex: 0 0 10px;
  }
  .hero-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 7px;
    min-width: 0;
    font-size: 14px;
    color: var(--muted);
    line-height: 1.5;
  }
  .hero-progress {
    width: 100%;
    max-width: 420px;
    margin-top: 8px;
  }
  .hero-bring {
    display: flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    margin-top: 4px;
    font-size: 12px;
    color: var(--muted);
  }
  .hero-extra {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
  }
  .hero-empty-title {
    font-size: 24px;
    font-weight: 600;
    line-height: 1.25;
  }
  .hero-empty-text {
    font-size: 14px;
    color: var(--muted);
    max-width: 520px;
  }
  .hero-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: -6px;
  }
  .list-section h2 {
    font-size: 13px;
    font-weight: 600;
    margin-bottom: 6px;
    color: var(--muted);
    letter-spacing: 0.02em;
    text-transform: uppercase;
  }
  .row-list {
    display: flex;
    flex-direction: column;
  }
  .simple-row {
    display: flex;
    align-items: center;
    gap: 14px;
    width: 100%;
    min-height: 52px;
    padding: 0;
    border-bottom: 1px solid var(--line);
    border-radius: 0;
    text-align: left;
    color: var(--text);
    font-size: 14px;
  }
  .simple-row:first-child {
    border-top: 1px solid var(--line);
  }
  .simple-row:hover {
    background: var(--raised);
  }
  .row-time {
    width: 104px;
    flex: 0 0 104px;
    color: var(--muted);
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 14px;
    white-space: nowrap;
  }
  .row-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex: 0 0 10px;
    background: var(--sc, var(--muted));
  }
  .row-name {
    flex: 1 1 auto;
    font-weight: 500;
  }
  .row-where {
    flex: 0 1 auto;
    max-width: 40%;
    color: var(--muted);
    text-align: right;
    white-space: nowrap;
  }
  .list-note {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    color: var(--muted);
    font-size: 14px;
  }
  .past-section {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
  }
  .fold-btn {
    min-height: 44px;
    padding: 0;
    color: var(--muted);
    font-size: 14px;
    text-decoration: underline;
    text-underline-offset: 3px;
    text-align: left;
  }
  .fold-btn:hover {
    color: var(--text);
  }
  .fold-body {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .fold-summary {
    font-size: 12px;
    color: var(--muted);
  }
  .fold-link {
    align-self: flex-start;
    min-height: 40px;
    padding: 0 2px;
    font-size: 13px;
    color: var(--sub);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .fold-link:hover {
    color: var(--text);
  }
  @media (max-width: 1040px) {
    .today-head {
      padding: 20px 24px 6px;
    }
    .today-scroll {
      padding-left: 24px;
      padding-right: 24px;
    }
    .head-actions {
      gap: 2px;
    }
  }
</style>
