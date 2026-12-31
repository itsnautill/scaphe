<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { buildWeekSheet } from '$lib/io';

  let model = $derived(buildWeekSheet(app.weekCursor));
  function cellLabel(occ: NonNullable<typeof model.rows[number]['cells'][number]['occurrence']>): string {
    if (occ.canceled) return occ.changeType === 'move' ? 'Moved' : occ.changeType === 'swap' ? 'Swapped' : 'Canceled';
    return '';
  }
</script>

<div class="print-sheet" aria-hidden="true">
  <div class="ps-head">
    <div>
      <div class="ps-brand">SCAPHE</div>
      <h1>{model.title}</h1>
    </div>
    <div class="ps-sub">{model.subtitle}</div>
  </div>

  <table class="ps-table">
    <thead>
      <tr>
        <th class="ps-time">Time</th>
        {#each model.days as day (day.date)}
          <th>
            {day.name}{day.isToday ? ' · Today' : ''}
            <span class="ps-date">{day.holiday ? `${day.shortDate} · ${day.holiday.name} (day off)` : day.shortDate}</span>
          </th>
        {/each}
      </tr>
    </thead>
    <tbody>
      {#each model.rows as row (row.index)}
        <tr>
          <td class="ps-time">
            <strong>{row.start}</strong>
            <span>{row.end}</span>
            <em>{row.label}</em>
          </td>
          {#each row.cells as cell, di (di)}
            <td class:canceled={cell.occurrence?.canceled} class:cont={cell.continuation}>
              {#if cell.occurrence && cell.subject && !cell.continuation}
                <div class="ps-class">
                  <strong>{cell.subject.name}{cell.occurrence.span > 1 ? ` · ×${cell.occurrence.span}` : ''}</strong>
                  {#if cell.occurrence.canceled}
                    <span>{cellLabel(cell.occurrence)}</span>
                  {:else}
                    {#if cell.occurrence.room || cell.occurrence.teacher}
                      <span>{[cell.occurrence.room ? `Room ${cell.occurrence.room}` : '', cell.occurrence.teacher].filter(Boolean).join(' · ')}</span>
                    {/if}
                  {/if}
                </div>
              {/if}
            </td>
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>

  <div class="ps-foot">
    <span>{model.summary}</span>
    <span>Scaphe · offline study planner</span>
  </div>
</div>

<style>
  .print-sheet {
    padding: 0;
    font-family: "Geist", "Segoe UI", Arial, sans-serif;
    font-size: 11px;
    color: #1b1b1b;
    background: #ffffff;
  }
  .ps-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 12px;
    border-bottom: 2px solid #1b1b1b;
    padding-bottom: 6px;
    margin-bottom: 8px;
  }
  .ps-brand {
    font-size: 9px;
    font-weight: 600;
    letter-spacing: 0.12em;
    color: #1b1b1b;
  }
  .ps-head h1 {
    font-size: 18px;
    font-weight: 600;
    margin: 1px 0 0;
    color: #1b1b1b;
  }
  .ps-sub {
    font-size: 10px;
    color: #5d6660;
    text-align: right;
  }
  .ps-table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
  }
  .ps-table th {
    background: #f0eee9;
    border: 1px solid #c6c1b6;
    padding: 3px 4px;
    font-size: 10px;
    font-weight: 600;
    text-align: left;
    color: #1b1b1b;
  }
  .ps-date {
    display: block;
    font-weight: 400;
    font-size: 9px;
    color: #5d6660;
  }
  .ps-table td {
    border: 1px solid #dedad1;
    padding: 2px 3px;
    vertical-align: top;
    height: 38px;
    width: auto;
    background: #ffffff;
  }
  .ps-time {
    width: 50px;
  }
  .ps-table td.ps-time {
    background: #f7f5f0;
    font-size: 9px;
    color: #5d6660;
    padding: 3px;
  }
  .ps-table td.ps-time strong,
  .ps-table td.ps-time span,
  .ps-table td.ps-time em {
    display: block;
    font-style: normal;
  }
  .ps-table td.ps-time strong {
    color: #1b1b1b;
    font-size: 10px;
  }
  .ps-class {
    border-left: 3px solid #1b1b1b;
    background: #f7f5f0;
    padding: 2px 4px;
    border-radius: 2px;
    break-inside: avoid;
  }
  .ps-class strong {
    display: block;
    font-size: 10px;
    font-weight: 600;
    color: #1b1b1b;
  }
  .ps-class span {
    display: block;
    font-size: 9px;
    color: #3f4743;
  }
  td.canceled .ps-class {
    border-left-color: #878787;
    background: #ffffff;
    color: #5d6660;
  }
  td.canceled .ps-class strong {
    text-decoration: line-through;
    color: #5d6660;
  }
  td.cont {
    background: #f0eee9;
  }
  .ps-foot {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    margin-top: 6px;
    font-size: 10px;
    color: #5d6660;
  }
</style>
