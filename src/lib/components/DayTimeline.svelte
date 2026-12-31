<script lang="ts">
  import { tick } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { clamp, fmtClock, minToTime, pad2, timeToMin } from '$lib/date';
  import type { Occurrence, Subject, Task } from '$lib/types';
  import { activeOccurrences, getOccurrences, getPeriodsForDate, isHolidayOn } from '$lib/timetable';
  import { subjectColor } from '$lib/colors';
  import { t } from '$lib/i18n';
  import Icon from './Icon.svelte';

  const tr = (en: string, vars?: Record<string, string | number>) => t(app.lang, en, vars);

  interface Props {
    date: string;
  }
  let { date }: Props = $props();

  interface TimelineEvent {
    id: string;
    kind: 'class' | 'task';
    start: number;
    end: number;
    occ?: Occurrence;
    task?: Task;
    subject?: Subject;
    title: string;
    place: string;
    person: string;
    canceled: boolean;
    paused: boolean;
    lane: number;
    lanes: number;
  }

  let scrollEl: HTMLDivElement | undefined = $state();

  let timeline = $derived.by(() => {
    const periods = getPeriodsForDate(app.data, date);
    const occs = getOccurrences(app.data, date);
    const tasks = app.data.tasks.filter((t) => !t.done && t.scheduledDate === date && t.scheduledStart);
    const raw: TimelineEvent[] = [];

    for (const occ of occs) {
      const subject = app.subject(occ.subjectId);
      if (!subject) continue;
      const start = timeToMin(periods[occ.periodIndex]?.start ?? '00:00');
      const end = timeToMin(periods[Math.min(periods.length - 1, occ.periodIndex + occ.span - 1)]?.end ?? '00:00');
      raw.push({
        id: `c:${occ.key}`, kind: 'class', start, end: Math.max(start + 15, end), occ, subject, title: subject.name,
        place: occ.room ? tr('Room {r}', { r: occ.room }) : tr('No room'), person: occ.teacher, canceled: occ.canceled, paused: occ.paused, lane: 0, lanes: 1
      });
    }
    for (const task of tasks) {
      const start = timeToMin(task.scheduledStart);
      const dur = Math.max(10, task.scheduledMinutes ?? task.estimateMinutes);
      raw.push({
        id: `t:${task.id}`, kind: 'task', start, end: start + dur, task, subject: app.subject(task.subjectId), title: task.title,
        place: tr('Study task'), person: '', canceled: false, paused: false, lane: 0, lanes: 1
      });
    }

    raw.sort((a, b) => a.start - b.start || a.end - b.end || a.title.localeCompare(b.title));

    // Group overlapping events into clusters, then lay each cluster into lanes.
    let i = 0;
    while (i < raw.length) {
      const cluster: TimelineEvent[] = [];
      let clusterEnd = -1;
      while (i < raw.length && (cluster.length === 0 || raw[i].start < clusterEnd)) {
        cluster.push(raw[i]);
        clusterEnd = Math.max(clusterEnd, raw[i].end);
        i++;
      }
      const laneEnds: number[] = [];
      for (const ev of cluster) {
        let lane = laneEnds.findIndex((end) => end <= ev.start);
        if (lane === -1) { lane = laneEnds.length; laneEnds.push(ev.end); }
        else laneEnds[lane] = ev.end;
        ev.lane = lane;
      }
      for (const ev of cluster) ev.lanes = laneEnds.length;
    }

    const nowMin = app.nowMinutes;
    const isToday = date === app.today;
    const liveEvents = raw.filter((e) => !e.canceled && !e.paused);
    const current = isToday ? liveEvents.find((e) => e.start <= nowMin && nowMin < e.end) ?? null : null;
    const next = isToday ? liveEvents.find((e) => e.start > nowMin) ?? null : null;

    let minStart = raw.length ? Math.min(...raw.map((e) => e.start)) : (periods[0] ? timeToMin(periods[0].start) : 8 * 60);
    let maxEnd = raw.length ? Math.max(...raw.map((e) => e.end)) : (periods.length ? timeToMin(periods[periods.length - 1].end) : 15 * 60);
    if (isToday) {
      minStart = Math.min(minStart, nowMin);
      maxEnd = Math.max(maxEnd, nowMin);
    }
    let rangeStart = Math.max(0, Math.floor((minStart - 20) / 60) * 60);
    let rangeEnd = Math.min(1440, Math.ceil((maxEnd + 20) / 60) * 60);
    if (rangeEnd - rangeStart < 300) rangeEnd = Math.min(1440, rangeStart + 300);
    if (rangeEnd <= rangeStart) rangeEnd = rangeStart + 300;

    const zoom = clamp(app.data.settings.zoom, 0.75, 1.25);
    const pxPerMin = (app.data.settings.density === 'compact' ? 0.86 : 1.02) * zoom;
    const hours: { label: string; top: number }[] = [];
    for (let h = Math.ceil(rangeStart / 60); h * 60 <= rangeEnd; h++) {
      hours.push({ label: `${pad2(h)}:00`, top: (h * 60 - rangeStart) * pxPerMin });
    }
    const holiday = isHolidayOn(app.data, date);

    return {
      events: raw, hours, pxPerMin, height: (rangeEnd - rangeStart) * pxPerMin, rangeStart, rangeEnd, nowMin, isToday,
      nowTop: (nowMin - rangeStart) * pxPerMin, currentId: current?.id ?? null, nextId: next?.id ?? null, holiday
    };
  });

  // Scroll to the current time or the first event when the day changes.
  $effect(() => {
    const d = date;
    void tick().then(() => {
      if (!scrollEl) return;
      const info = timeline;
      let target = 0;
      if (info.isToday) target = info.nowTop - 110;
      else if (info.events.length) target = info.events[0].start * 0 + ((info.events[0].start - info.rangeStart) * info.pxPerMin) - 70;
      scrollEl.scrollTop = Math.max(0, target);
    });
  });

  function openEvent(ev: TimelineEvent) {
    if (ev.kind === 'class' && ev.occ) app.openOccurrence(ev.occ);
    else if (ev.kind === 'task' && ev.task) app.openTask(ev.task.id);
  }

  function eventProgress(ev: TimelineEvent): number {
    const total = Math.max(1, ev.end - ev.start);
    return clamp((timeline.nowMin - ev.start) / total, 0, 1);
  }

  function minutesLeft(ev: TimelineEvent): string {
    return fmtClock(Math.max(0, Math.round((ev.end - timeline.nowMin) * 60)));
  }
</script>

<div class="day-timeline" bind:this={scrollEl}>
  {#if timeline.holiday}
    <div class="holiday-banner">
      <Icon name="coffee" size={18} />
      <span><strong>{timeline.holiday.name}</strong> — {tr('classes and reminders are paused. Enjoy the day off.')}</span>
    </div>
  {/if}

  <div class="tl-canvas" style={`height: ${Math.max(timeline.height, 120)}px;`}>
    {#each timeline.hours as hour (hour.label)}
      <span class="hour-label" style={`top: ${hour.top}px;`}>{hour.label}</span>
      <span class="hour-line" style={`top: ${hour.top}px;`}></span>
    {/each}

    {#if timeline.isToday}
      <div class="now-line" style={`top: ${timeline.nowTop}px;`} aria-label={tr('Current time {time}', { time: minToTime(timeline.nowMin) })}>
        <span class="now-pill">{minToTime(timeline.nowMin)}</span>
        <span class="now-dot"></span>
      </div>
    {/if}

    {#each timeline.events as ev (ev.id)}
      {@const height = Math.max(24, (ev.end - ev.start) * timeline.pxPerMin)}
      {@const isCurrent = ev.id === timeline.currentId}
      {@const isNext = ev.id === timeline.nextId}
      {@const short = height < 45}
      {@const past = timeline.isToday && ev.end <= timeline.nowMin && !isCurrent}
      <button
        class="tl-event"
        class:class-event={ev.kind === 'class'}
        class:task-event={ev.kind === 'task'}
        class:current={isCurrent}
        class:next={isNext}
        class:canceled={ev.canceled}
        class:paused={ev.paused && !ev.canceled}
        class:past
        class:short
        style={`top: ${(ev.start - timeline.rangeStart) * timeline.pxPerMin}px; height: ${height}px; left: calc(58px + (100% - 64px) * ${ev.lane} / ${ev.lanes}); width: calc((100% - 64px) / ${ev.lanes} - 4px); --sc: ${subjectColor(ev.subject?.color)};`}
        onclick={() => openEvent(ev)}
        title={`${ev.title} · ${minToTime(ev.start)}–${minToTime(ev.end)}${ev.place ? ' · ' + ev.place : ''}${ev.person ? ' · ' + ev.person : ''}`}
      >
        <span class="ev-top">
          <span class="ev-icon"><Icon name={ev.kind === 'task' ? 'tasks' : ev.subject?.icon ?? 'book'} size={short ? 14 : 16} /></span>
          <span class="ev-title truncate">{ev.title}</span>
          {#if isCurrent}<span class="ev-flag now">{tr('Now')}</span>{:else if isNext}<span class="ev-flag">{tr('Next')}</span>{/if}
          {#if ev.canceled}<span class="ev-flag muted-flag">{ev.occ?.changeType === 'move' ? tr('Moved') : ev.occ?.changeType === 'swap' ? tr('Swapped') : tr('Canceled')}</span>{:else if ev.paused}<span class="ev-flag muted-flag">{tr('Paused')}</span>{/if}
          {#if short}<span class="ev-time-inline">{minToTime(ev.start)}{isCurrent ? ' · ' + tr('{t} left', { t: minutesLeft(ev) }) : ''}</span>{/if}
        </span>
        {#if !short}
          <span class="ev-meta">
            <span class="ev-time">{minToTime(ev.start)}–{minToTime(ev.end)}</span>
            {#if ev.place}<span>·</span><span class="truncate">{ev.place}</span>{/if}
            {#if ev.person && ev.kind === 'class'}<span>·</span><span class="truncate">{ev.person}</span>{/if}
            {#if isCurrent}<span class="ev-left">· {tr('{t} left', { t: minutesLeft(ev) })}</span>{/if}
          </span>
        {/if}
        {#if isCurrent}
          <span class="ev-progress" aria-hidden="true"><span style={`transform: scaleX(${eventProgress(ev)});`}></span></span>
        {/if}
      </button>
    {/each}

    {#if timeline.events.length === 0}
      <div class="tl-empty" style={`top: ${Math.max(24, timeline.nowTop - 20)}px;`}>
        <Icon name="leaf" size={20} />
        <strong>{tr('Nothing planned for this day')}</strong>
        <span>{tr('Add a class from the Week grid, or drag a task onto a free cell.')}</span>
        <button class="btn sm soft" onclick={() => app.go('week')}>{tr('Open week grid')}</button>
      </div>
    {/if}
  </div>
</div>

<style>
  .day-timeline {
    height: 100%;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 10px 14px 22px 8px;
    overscroll-behavior: contain;
  }
  .holiday-banner {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 10px 54px;
    padding: 8px 11px;
    border-radius: var(--radius);
    background: var(--warn-soft);
    color: var(--warn);
    font-size: 12.5px;
  }
  .holiday-banner strong {
    font-weight: 700;
  }
  .tl-canvas {
    position: relative;
    min-height: 120px;
    margin-right: 2px;
  }
  .hour-label {
    position: absolute;
    left: 0;
    width: 42px;
    transform: translateY(-50%);
    font-family: var(--font-mono);
    font-size: 10.5px;
    font-weight: 600;
    color: var(--ink-3);
    text-align: right;
    font-variant-numeric: tabular-nums;
    line-height: 1;
  }
  .hour-line {
    position: absolute;
    left: 50px;
    right: 0;
    height: 1px;
    background: var(--line);
  }
  .now-line {
    position: absolute;
    left: 50px;
    right: 0;
    height: 2px;
    background: var(--now-line);
    z-index: 7;
    pointer-events: none;
  }
  .now-dot {
    position: absolute;
    left: -4px;
    top: -3px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--now-line);
  }
  .now-pill {
    position: absolute;
    left: -54px;
    top: -9px;
    width: 46px;
    height: 18px;
    border-radius: 5px;
    background: var(--now-line);
    color: #fff7f3;
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.01em;
  }
  .tl-event {
    position: absolute;
    z-index: 2;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 2px;
    padding: 5px 9px 5px 10px;
    border-radius: var(--radius);
    background: color-mix(in srgb, var(--sc) 78%, var(--surface) 22%);
    color: #15241e;
    border: 1px solid color-mix(in srgb, var(--sc) 50%, #1b2723 16%);
    border-left: 4px solid color-mix(in srgb, var(--sc) 52%, #1b2723 48%);
    box-shadow: 0 1px 2px rgba(18, 32, 26, 0.08);
    text-align: left;
    overflow: hidden;
    white-space: nowrap;
  }
  .tl-event:hover {
    z-index: 5;
  }
  .tl-event.short {
    padding: 2px 7px 2px 8px;
    justify-content: center;
  }
  .tl-event.task-event {
    background: var(--accent-soft);
    color: var(--accent);
    border-color: var(--accent-line);
    border-left: 4px solid var(--accent);
  }
  .tl-event.current {
    z-index: 4;
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    box-shadow: 0 6px 16px rgba(18, 40, 30, 0.18);
  }
  .tl-event.next {
    outline: 1.5px dashed var(--accent);
    outline-offset: -2px;
  }
  .tl-event.past:not(.current) {
    opacity: 0.6;
  }
  .tl-event.canceled {
    background: var(--surface-3);
    color: var(--ink-3);
    border: 1px dashed var(--line-strong);
    border-left: 4px solid var(--line-strong);
    opacity: 0.85;
  }
  .tl-event.canceled .ev-title {
    text-decoration: line-through;
  }
  .tl-event.paused {
    opacity: 0.66;
    border-style: dashed;
  }
  .ev-top {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    line-height: 1.2;
  }
  .ev-icon {
    display: inline-flex;
    flex: 0 0 auto;
    opacity: 0.8;
  }
  .ev-title {
    flex: 1 1 auto;
    font-size: 13px;
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .short .ev-title {
    font-size: 11.5px;
  }
  .ev-flag {
    display: inline-flex;
    align-items: center;
    height: 16px;
    padding: 0 5px;
    border-radius: 99px;
    background: rgba(255, 255, 255, 0.58);
    color: #1c3a2f;
    border: 1px solid rgba(27, 39, 35, 0.16);
    font-size: 9px;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    flex: 0 0 auto;
  }
  .ev-flag.now {
    background: #1f5c47;
    color: #f7fbf8;
    border-color: transparent;
  }
  .ev-flag.muted-flag {
    background: var(--warn-soft);
    color: var(--warn);
    border-color: transparent;
  }
  .ev-time-inline {
    margin-left: auto;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 10px;
    font-weight: 600;
    opacity: 0.72;
    flex: 0 0 auto;
  }
  .ev-meta {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    font-size: 11px;
    font-weight: 600;
    opacity: 0.8;
    line-height: 1.25;
  }
  .ev-time {
    flex: 0 0 auto;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
  }
  .ev-left {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-weight: 700;
    color: var(--accent);
    opacity: 1;
    flex: 0 0 auto;
  }
  .ev-progress {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 4px;
    background: rgba(27, 39, 35, 0.14);
    overflow: hidden;
  }
  .ev-progress > span {
    display: block;
    height: 100%;
    width: 100%;
    background: var(--accent);
    transform-origin: left center;
  }
  .tl-empty {
    position: absolute;
    left: 58px;
    right: 8px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    padding: 18px 12px;
    text-align: center;
    color: var(--ink-3);
    font-size: 12px;
  }
  .tl-empty strong {
    color: var(--ink);
    font-size: 14px;
  }

  :global(:root[data-theme='dark']) .tl-event.class-event {
    background: color-mix(in srgb, var(--sc) 20%, var(--surface) 80%);
    color: color-mix(in srgb, var(--sc) 16%, var(--ink) 84%);
    border-color: color-mix(in srgb, var(--sc) 24%, var(--surface-4) 76%);
    border-left-color: color-mix(in srgb, var(--sc) 58%, var(--surface) 42%);
  }
  :global(:root[data-theme='dark']) .tl-event.task-event {
    background: var(--accent-soft);
    color: var(--accent);
    border-color: var(--accent-line);
  }
  :global(:root[data-theme='dark']) .ev-flag {
    background: color-mix(in srgb, var(--surface) 55%, transparent);
    color: var(--ink);
    border-color: var(--line-strong);
  }
  :global(:root[data-theme='dark']) .ev-flag.now {
    background: var(--accent);
    color: var(--accent-ink);
  }
  :global(:root[data-theme='dark']) .ev-left {
    color: var(--accent);
  }
  :global(:root[data-theme='dark']) .tl-event.canceled {
    background: var(--surface-3);
    color: var(--ink-3);
    border-color: var(--line-strong);
  }

  /* ---- Minimal redesign overrides ---- */
  :global(:root) .day-timeline .holiday-banner {
    background: transparent;
    color: var(--sub);
    border: 1px solid var(--line);
    border-radius: 8px;
    font-size: 13px;
    padding: 10px 12px;
  }
  :global(:root) .day-timeline .holiday-banner strong {
    color: var(--text);
    font-weight: 600;
  }
  :global(:root) .day-timeline .hour-label {
    font-size: 12px;
    font-weight: 400;
    color: var(--muted);
  }
  :global(:root) .day-timeline .hour-line {
    background: var(--line);
  }
  :global(:root) .day-timeline .now-line {
    background: var(--text);
  }
  :global(:root) .day-timeline .now-dot {
    background: var(--text);
  }
  :global(:root) .day-timeline .now-pill {
    width: 48px;
    height: 20px;
    left: -56px;
    top: -10px;
    border-radius: 6px;
    background: var(--text);
    color: var(--bg);
    font-size: 12px;
    font-weight: 500;
  }
  :global(:root) .day-timeline .tl-event,
  :global(:root) .day-timeline .tl-event.class-event {
    background: var(--card);
    color: var(--text);
    border: 1px solid var(--line-strong);
    border-left: 3px solid var(--sc, var(--line-strong));
    border-radius: 8px;
    box-shadow: none;
    padding: 5px 9px 5px 10px;
  }
  :global(:root) .day-timeline .tl-event.task-event {
    background: var(--card);
    color: var(--text);
    border: 1px solid var(--line-strong);
    border-left: 3px dashed var(--sc, var(--muted));
  }
  :global(:root) .day-timeline .tl-event:hover {
    background: var(--raised-2);
  }
  :global(:root) .day-timeline .tl-event.current {
    outline: 2px solid var(--text);
    outline-offset: -2px;
    box-shadow: none;
  }
  :global(:root) .day-timeline .tl-event.next {
    outline: 1.5px dashed var(--text);
    outline-offset: -2px;
  }
  :global(:root) .day-timeline .tl-event.past:not(.current) {
    opacity: 0.55;
  }
  :global(:root) .day-timeline .tl-event.canceled {
    background: transparent;
    color: var(--muted);
    border: 1px dashed var(--line-strong);
    border-left: 3px dashed var(--line-strong);
  }
  :global(:root) .day-timeline .tl-event.paused {
    background: var(--raised);
    opacity: 0.85;
    border-style: dashed;
    border-left-style: solid;
  }
  :global(:root) .day-timeline .ev-icon {
    opacity: 1;
    color: var(--muted);
  }
  :global(:root) .day-timeline .ev-title {
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -0.005em;
  }
  :global(:root) .day-timeline .short .ev-title {
    font-size: 12px;
  }
  :global(:root) .day-timeline .ev-flag,
  :global(:root) .day-timeline .ev-flag.muted-flag {
    height: 18px;
    padding: 0 6px;
    border-radius: 8px;
    background: var(--raised);
    color: var(--text);
    border: 1px solid var(--line-strong);
    font-size: 12px;
    font-weight: 500;
    text-transform: none;
    letter-spacing: 0;
  }
  :global(:root) .day-timeline .ev-flag.now {
    background: var(--text);
    color: var(--bg);
    border-color: var(--text);
    font-weight: 600;
  }
  :global(:root) .day-timeline .ev-time-inline {
    font-size: 12px;
    font-weight: 400;
    opacity: 1;
    color: var(--muted);
  }
  :global(:root) .day-timeline .ev-meta {
    font-size: 12px;
    font-weight: 400;
    opacity: 1;
    color: var(--sub);
  }
  :global(:root) .day-timeline .ev-left {
    color: var(--text);
    font-weight: 500;
  }
  :global(:root) .day-timeline .ev-progress {
    background: var(--line-strong);
    height: 3px;
  }
  :global(:root) .day-timeline .ev-progress > span {
    background: var(--text);
  }
  :global(:root) .day-timeline .tl-empty {
    color: var(--muted);
    font-size: 13px;
  }
  :global(:root) .day-timeline .tl-empty strong {
    color: var(--text);
    font-size: 15px;
    font-weight: 600;
  }
</style>
