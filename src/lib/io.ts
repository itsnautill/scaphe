import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { app } from '$lib/state.svelte';
import {
  DAY_NAMES, addDays, dateTimeMs, fmtDayMonth, fmtDuration, fmtLongDate, fmtShortDate, pad2,
  parseISO, startOfWeek, timeToMin, toISO, todayISO, uid, weekDates, weekdayOf
} from '$lib/date';
import {
  activeOccurrences, activeTerm, getOccurrences, getPeriodsForDate, isHolidayOn,
  weekLabel, weekStats, weekTypeForDate
} from '$lib/timetable';
import { SUBJECT_COLORS } from '$lib/sample';
import { isTauri } from '$lib/platform';
import type {
  AppState, BellSchedule, CalendarChange, ClassSlot, Exam, Holiday, Occurrence, Period, Subject,
  Task, Weekday, WeekType
} from '$lib/types';
import regularFontUrl from '$lib/assets/fonts/BeVietnamPro-Regular.ttf?url';
import semiboldFontUrl from '$lib/assets/fonts/BeVietnamPro-SemiBold.ttf?url';

// ---------------------------------------------------------------------------
// File save / open helpers (Tauri dialog + Rust commands, browser fallback)
// ---------------------------------------------------------------------------

export interface FileFilter { name: string; extensions: string[]; }

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function browserDownload(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Save bytes to a file the user picks. Returns false when the user cancels. */
export async function saveBinaryFile(name: string, bytes: Uint8Array, mime: string, filters?: FileFilter[]): Promise<boolean> {
  if (!isTauri()) {
    browserDownload(name, new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime }));
    return true;
  }
  const path = await save({ defaultPath: name, filters: filters ?? undefined });
  if (!path) return false;
  await invoke('write_binary_file', { path, base64: toBase64(bytes) });
  return true;
}

/** Save text to a file the user picks. Returns false when the user cancels. */
export async function saveTextFile(name: string, text: string, filters?: FileFilter[], mime = 'text/plain;charset=utf-8'): Promise<boolean> {
  if (!isTauri()) {
    browserDownload(name, new Blob([text], { type: mime }));
    return true;
  }
  const path = await save({ defaultPath: name, filters: filters ?? undefined });
  if (!path) return false;
  await invoke('write_text_file', { path, contents: text });
  return true;
}

/** Open a text file with a native dialog (or file picker in a browser). */
export async function openTextFile(opts: { title?: string; filters?: FileFilter[]; accept?: string } = {}): Promise<{ name: string; text: string } | null> {
  if (isTauri()) {
    const picked = await open({ multiple: false, directory: false, title: opts.title, filters: opts.filters ?? undefined });
    if (!picked || Array.isArray(picked)) return null;
    const text = await invoke<string>('read_text_file', { path: picked });
    const name = picked.split(/[\\/]/).pop() ?? 'file';
    return { name, text };
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = opts.accept ?? '.json,.csv,.ics,.txt';
    input.style.display = 'none';
    input.onchange = async () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) { resolve(null); return; }
      resolve({ name: file.name, text: await file.text() });
    };
    input.addEventListener('cancel', () => { input.remove(); resolve(null); }, { once: true });
    document.body.appendChild(input);
    input.click();
  });
}

// ---------------------------------------------------------------------------
// Shared week sheet model (used by PNG, PDF and print)
// ---------------------------------------------------------------------------

export interface WeekSheetCell {
  occurrence: Occurrence | null;
  subject?: Subject;
  continuation?: boolean;
}
export interface WeekSheetRow {
  index: number;
  label: string;
  start: string;
  end: string;
  cells: WeekSheetCell[];
}
export interface WeekSheetDay {
  date: string;
  weekday: Weekday;
  name: string;
  dateLabel: string;
  shortDate: string;
  holiday?: Holiday;
  isToday: boolean;
}
export interface WeekSheetModel {
  monday: string;
  weekName: string;
  rangeLabel: string;
  title: string;
  subtitle: string;
  days: WeekSheetDay[];
  rows: WeekSheetRow[];
  summary: string;
}

export function buildWeekSheet(monday = app.weekCursor): WeekSheetModel {
  const state = app.data;
  const term = activeTerm(state);
  const allWeek = weekDates(monday);
  const dayDates = allWeek.filter((d) => state.settings.showWeekends || weekdayOf(d) <= 5);
  const today = todayISO();
  const occByDate = new Map<string, Occurrence[]>();
  let maxPeriods = 0;
  for (const d of dayDates) {
    const occs = getOccurrences(state, d);
    occByDate.set(d, occs);
    maxPeriods = Math.max(maxPeriods, occs.length ? Math.max(...occs.map((o) => o.periodIndex + o.span)) : 0, getPeriodsForDate(state, d).length);
  }
  // Collapse to the highest period that actually has a class (or is in the default schedule).
  const defaultPeriods = getPeriodsForDate(state, dayDates[0] ?? monday);
  const rowCount = Math.max(1, Math.max(maxPeriods, defaultPeriods.length && dayDates.length ? defaultPeriods.length : 0));

  const days: WeekSheetDay[] = dayDates.map((date) => ({
    date,
    weekday: weekdayOf(date),
    name: DAY_NAMES[weekdayOf(date) - 1],
    dateLabel: fmtDayMonth(date),
    shortDate: fmtShortDate(date).replace(/^[A-Za-z]+,\s*/, ''),
    holiday: isHolidayOn(state, date),
    isToday: date === today
  }));

  const rows: WeekSheetRow[] = [];
  for (let i = 0; i < rowCount; i++) {
    let period: Period | undefined;
    for (const d of dayDates) {
      period = getPeriodsForDate(state, d)[i];
      if (period) break;
    }
    if (!period) period = defaultPeriods[i];
    const cells: WeekSheetCell[] = dayDates.map((date) => {
      const occs = occByDate.get(date) ?? [];
      const exact = occs.find((o) => o.periodIndex === i);
      if (exact) {
        if (exact.paused) return { occurrence: null };
        return { occurrence: exact, subject: app.subject(exact.subjectId) };
      }
      const cont = occs.find((o) => o.periodIndex < i && i < o.periodIndex + o.span && !o.canceled && !o.paused);
      if (cont) return { occurrence: cont, subject: app.subject(cont.subjectId), continuation: true };
      return { occurrence: null };
    });
    rows.push({
      index: i,
      label: period?.label || `P${i + 1}`,
      start: period?.start ?? '',
      end: period?.end ?? '',
      cells
    });
  }

  // Drop trailing rows that have nothing in them at all.
  while (rows.length > 1) {
    const last = rows[rows.length - 1];
    const hasAny = last.cells.some((c) => c.occurrence);
    const isInBell = dayDates.some((d) => getPeriodsForDate(state, d)[last.index]);
    if (hasAny || isInBell) break;
    rows.pop();
  }

  const stats = weekStats(state, monday);
  const weekName = (() => { try { return weekLabel(state, monday, term); } catch { return ''; } })();
  const last = allWeek[allWeek.length - 1];
  const rangeLabel = `${fmtDayMonth(monday)} – ${fmtDayMonth(last)} ${parseISO(last).getFullYear()}`;
  const title = `Timetable · ${weekName ? weekName + ' · ' : ''}${rangeLabel}`;
  const showWeekends = state.settings.showWeekends;
  const subtitle = `${showWeekends ? 'Monday to Sunday' : 'Monday to Friday'} · exported ${fmtLongDate(today)}`;
  const summary = `Class time ${fmtDuration(stats.classMinutes)} · Free time between classes ${fmtDuration(stats.freeMinutes)} · Free periods ${stats.freePeriods}`;
  return { monday, weekName, rangeLabel, title, subtitle, days, rows, summary };
}

function fileSafeDate(iso: string): string {
  return iso;
}

// ---------------------------------------------------------------------------
// PNG export
// ---------------------------------------------------------------------------

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxWidth) t = t.slice(0, -1);
  return t + '…';
}

export async function exportWeekAsPng(): Promise<void> {
  const model = buildWeekSheet(app.weekCursor);
  const W = 1160;
  const margin = 30;
  const titleH = 66;
  const headerH = 36;
  const summaryH = 44;
  const rowH = model.rows.length > 11 ? 54 : 66;
  const H = Math.max(420, margin * 2 + titleH + headerH + model.rows.length * rowH + summaryH);
  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not available.');
  ctx.scale(scale, scale);

  const bg = '#f7f5f0';
  const sheet = '#ffffff';
  const ink = '#1b1b1b';
  const ink2 = '#3f4743';
  const ink3 = '#5d6660';
  const accent = '#1b1b1b';
  const line = 'rgba(27, 27, 27, 0.12)';
  const cellInk = '#1b1b1b';
  const warn = '#1b1b1b';
  const warnSoft = '#f0eee9';

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = sheet;
  roundRect(ctx, margin, margin, W - margin * 2, H - margin * 2, 14);
  ctx.fill();

  const left = margin + 18;
  const right = W - margin - 18;
  const gutter = 74;
  const colW = (right - left - gutter) / Math.max(1, model.days.length);

  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = accent;
  ctx.font = '700 10px "Be Vietnam Pro", "Segoe UI", sans-serif';
  ctx.fillText('SCAPHE', left, margin + 26);
  ctx.fillStyle = ink;
  ctx.font = '700 21px "Be Vietnam Pro", "Segoe UI", sans-serif';
  ctx.fillText(fitText(ctx, model.title, right - left), left, margin + 50);
  ctx.fillStyle = ink3;
  ctx.font = '400 11px "Be Vietnam Pro", "Segoe UI", sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(model.subtitle, right, margin + 50);
  ctx.textAlign = 'left';

  const headerTop = margin + titleH;
  const gridTop = headerTop + headerH;

  // Day headers
  model.days.forEach((day, di) => {
    const x = left + gutter + di * colW + 3;
    const w = colW - 6;
    ctx.fillStyle = day.isToday ? '#ffffff' : day.holiday ? warnSoft : '#f0eee9';
    roundRect(ctx, x, headerTop, w, headerH - 5, 7);
    ctx.fill();
    ctx.fillStyle = day.holiday ? warn : ink;
    ctx.font = '700 12px "Be Vietnam Pro", "Segoe UI", sans-serif';
    const label = day.isToday ? `${day.name} · Today` : day.name;
    ctx.fillText(fitText(ctx, label, w - 14), x + 8, headerTop + 19);
    ctx.font = '400 10px "Be Vietnam Pro", "Segoe UI", sans-serif';
    ctx.fillStyle = day.holiday ? warn : ink3;
    const sub = day.holiday ? `${day.shortDate} · ${day.holiday.name} (day off)` : day.shortDate;
    ctx.fillText(fitText(ctx, sub, w - 14), x + 8, headerTop + 31);
  });

  // Grid rows
  model.rows.forEach((row, ri) => {
    const y = gridTop + ri * rowH;
    ctx.strokeStyle = line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();

    // Time gutter
    ctx.fillStyle = ink;
    ctx.font = '700 11px "Be Vietnam Pro", "Segoe UI", sans-serif';
    ctx.fillText(row.start, left, y + 22);
    ctx.fillStyle = ink3;
    ctx.font = '400 10px "Be Vietnam Pro", "Segoe UI", sans-serif';
    ctx.fillText(row.end, left, y + 36);
    ctx.fillText(row.label, left, y + 51);

    row.cells.forEach((cell, di) => {
      const occ = cell.occurrence;
      if (!occ || cell.continuation || !cell.subject) return;
      const x = left + gutter + di * colW + 3;
      const w = colW - 6;
      const h = rowH - 6;
      const top = y + 3;
      if (occ.canceled) {
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = '#c6c1b6';
        ctx.fillStyle = '#f7f5f0';
        roundRect(ctx, x, top, w, h, 7);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
        const label = occ.changeType === 'move' ? 'Moved' : occ.changeType === 'swap' ? 'Swapped' : 'Canceled';
        ctx.fillStyle = ink3;
        ctx.font = '600 10px "Be Vietnam Pro", "Segoe UI", sans-serif';
        ctx.fillText(fitText(ctx, `${cell.subject.name} · ${label}`, w - 14), x + 9, top + 20);
        return;
      }
      const [sr, sg, sb] = hexToRgb(cell.subject.color);
      ctx.fillStyle = '#f0eee9';
      roundRect(ctx, x, top, w, h, 7);
      ctx.fill();
      ctx.strokeStyle = '#dedad1';
      ctx.lineWidth = 1;
      ctx.stroke();
      // Left subject stripe (the only colour on the cell)
      ctx.fillStyle = `rgb(${Math.round(sr * 255)}, ${Math.round(sg * 255)}, ${Math.round(sb * 255)})`;
      roundRect(ctx, x + 1, top + 1, 3.5, h - 2, 1.5);
      ctx.fill();

      const tx = x + 12;
      const maxW = w - 20;
      ctx.fillStyle = cellInk;
      ctx.font = '600 12.5px "Be Vietnam Pro", "Segoe UI", sans-serif';
      const name = occ.span > 1 ? `${cell.subject.name} · ×${occ.span}` : cell.subject.name;
      ctx.fillText(fitText(ctx, name, maxW), tx, top + 19);
      if (h >= 42) {
        const meta = [occ.room ? `Room ${occ.room}` : '', occ.teacher].filter(Boolean).join(' · ');
        if (meta) {
          ctx.font = '400 10.5px "Be Vietnam Pro", "Segoe UI", sans-serif';
          ctx.fillStyle = ink2;
          ctx.fillText(fitText(ctx, meta, maxW), tx, top + 34);
        }
      }
      if (occ.changes.length && !occ.canceled && h >= 54) {
        ctx.font = '500 9.5px "Be Vietnam Pro", "Segoe UI", sans-serif';
        ctx.fillStyle = ink3;
        ctx.fillText(fitText(ctx, 'Changed for this date', maxW), tx, top + 48);
      }
    });
  });

  const bottomLine = gridTop + model.rows.length * rowH;
  ctx.strokeStyle = line;
  ctx.beginPath();
  ctx.moveTo(left, bottomLine);
  ctx.lineTo(right, bottomLine);
  ctx.stroke();

  // Summary
  ctx.fillStyle = accent;
  ctx.font = '600 11px "Be Vietnam Pro", "Segoe UI", sans-serif';
  ctx.fillText(fitText(ctx, model.summary, right - left - 150), left, bottomLine + 27);
  ctx.fillStyle = ink3;
  ctx.font = '400 10px "Be Vietnam Pro", "Segoe UI", sans-serif';
  ctx.textAlign = 'right';
  const subjectCount = new Set(model.rows.flatMap((r) => r.cells.map((c) => c.subject?.id).filter(Boolean))).size;
  ctx.fillText(`${subjectCount} subject${subjectCount === 1 ? '' : 's'} · Scaphe`, right, bottomLine + 27);
  ctx.textAlign = 'left';

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Could not create the PNG image.');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const saved = await saveBinaryFile(`Scaphe-week-${fileSafeDate(model.monday)}.png`, bytes, 'image/png', [{ name: 'PNG image', extensions: ['png'] }]);
  if (saved) app.notify('PNG image saved.');
}

// ---------------------------------------------------------------------------
// PDF export (pdf-lib + bundled Be Vietnam Pro, so Vietnamese renders correctly)
// ---------------------------------------------------------------------------

function hexToRgb(hex: string): [number, number, number] {
  const clean = (hex || '#888888').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return [0.6, 0.6, 0.6];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export async function exportWeekAsPdf(): Promise<void> {
  const model = buildWeekSheet(app.weekCursor);
  const [{ PDFDocument, rgb }, fontkit] = await Promise.all([import('pdf-lib'), import('@pdf-lib/fontkit')]);
  const [regularBytes, semiboldBytes] = await Promise.all([
    fetch(regularFontUrl).then((r) => r.arrayBuffer()),
    fetch(semiboldFontUrl).then((r) => r.arrayBuffer())
  ]);
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit.default ?? fontkit);
  const regular = await pdf.embedFont(regularBytes, { subset: true });
  const semibold = await pdf.embedFont(semiboldBytes, { subset: true });
  // A4 landscape
  const pageW = 841.89;
  const pageH = 595.28;
  const page = pdf.addPage([pageW, pageH]);
  const margin = 26;
  const left = margin;
  const right = pageW - margin;
  const gutter = 48;
  const colW = (right - left - gutter) / Math.max(1, model.days.length);

  const ink = rgb(0.106, 0.106, 0.106);
  const ink2 = rgb(0.247, 0.278, 0.259);
  const ink3 = rgb(0.365, 0.4, 0.376);
  const accent = rgb(0.106, 0.106, 0.106);
  const line = rgb(0.871, 0.855, 0.82);
  const cellInk = rgb(0.106, 0.106, 0.106);
  const cellInkMuted = rgb(0.247, 0.278, 0.259);
  const warn = rgb(0.106, 0.106, 0.106);
  const warnSoft = rgb(0.941, 0.933, 0.914);
  const surface2 = rgb(0.941, 0.933, 0.914);
  const accentSoft = rgb(1, 1, 1);

  const fit = (font: typeof regular, text: string, size: number, maxW: number): string => {
    if (maxW <= 0) return '';
    if (font.widthOfTextAtSize(text, size) <= maxW) return text;
    let t = text;
    while (t.length > 1 && font.widthOfTextAtSize(t + '…', size) > maxW) t = t.slice(0, -1);
    return t + '…';
  };

  const titleY = pageH - margin - 12;
  page.drawText('SCAPHE', { x: left, y: titleY, size: 7.5, font: semibold, color: accent });
  page.drawText(fit(semibold, model.title, 15, right - left - 220), { x: left, y: titleY - 20, size: 15, font: semibold, color: ink });
  page.drawText(fit(regular, model.subtitle, 8, 240), { x: right - 240, y: titleY - 16, size: 8, font: regular, color: ink3 });

  const headerH = 26;
  const headerTop = titleY - 38;
  const gridTop = headerTop - headerH;
  const summaryH = 22;
  const available = gridTop - (margin + summaryH);
  const rowH = Math.max(20, Math.min(44, available / Math.max(1, model.rows.length)));

  model.days.forEach((day, di) => {
    const x = left + gutter + di * colW + 2;
    const w = colW - 4;
    const fill = day.isToday ? accentSoft : day.holiday ? warnSoft : surface2;
    page.drawRectangle({ x, y: headerTop, width: w, height: headerH - 4, color: fill });
    page.drawText(fit(semibold, day.isToday ? `${day.name} · Today` : day.name, 8.5, w - 8), { x: x + 5, y: headerTop + 12.5, size: 8.5, font: semibold, color: day.holiday ? warn : ink });
    const sub = day.holiday ? `${day.shortDate} · ${day.holiday.name} (day off)` : day.shortDate;
    page.drawText(fit(regular, sub, 7, w - 8), { x: x + 5, y: headerTop + 4.2, size: 7, font: regular, color: day.holiday ? warn : ink3 });
  });

  model.rows.forEach((row, ri) => {
    const y = gridTop - (ri + 1) * rowH;
    page.drawLine({ start: { x: left, y: y + rowH }, end: { x: right, y: y + rowH }, thickness: 0.5, color: line });
    if (row.start) page.drawText(row.start, { x: left, y: y + rowH - 11, size: 7.5, font: semibold, color: ink });
    if (row.end) page.drawText(row.end, { x: left, y: y + rowH - 20, size: 6.5, font: regular, color: ink3 });
    if (row.label && rowH >= 30) page.drawText(fit(regular, row.label, 6.2, gutter - 5), { x: left, y: y + 4, size: 6.2, font: regular, color: ink3 });

    row.cells.forEach((cell, di) => {
      const occ = cell.occurrence;
      const subject = cell.subject;
      if (!occ || !subject || cell.continuation) return;
      const x = left + gutter + di * colW + 2;
      const w = colW - 4;
      const h = rowH - 4;
      const top = y + 2;
      const textX = x + 7;
      const maxTextW = w - 11;
      if (occ.canceled) {
        page.drawRectangle({ x, y: top, width: w, height: h, color: rgb(0.969, 0.961, 0.941), borderColor: rgb(0.78, 0.757, 0.714), borderWidth: 0.6, borderDashArray: [2, 2] });
        const label = occ.changeType === 'move' ? 'Moved' : occ.changeType === 'swap' ? 'Swapped' : 'Canceled';
        page.drawText(fit(semibold, `${subject.name} · ${label}`, 7, maxTextW), { x: textX, y: top + h / 2 - 2.5, size: 7, font: semibold, color: ink3 });
        return;
      }
      const [r, g, b] = hexToRgb(subject.color);
      page.drawRectangle({ x, y: top, width: w, height: h, color: rgb(0.941, 0.933, 0.914), borderColor: rgb(0.871, 0.855, 0.82), borderWidth: 0.4 });
      // Left subject stripe (the only colour on the cell)
      page.drawRectangle({ x, y: top, width: 2.6, height: h, color: rgb(r, g, b) });

      const nameSize = Math.max(6.8, Math.min(8.6, rowH * 0.21));
      const name = occ.span > 1 ? `${subject.name} · ×${occ.span}` : subject.name;
      const nameY = h >= 30 ? top + h - nameSize - 2.5 : top + h / 2 - nameSize / 2;
      page.drawText(fit(semibold, name, nameSize, maxTextW), { x: textX, y: nameY, size: nameSize, font: semibold, color: cellInk });
      if (h >= 30) {
        const meta = [occ.room ? `Room ${occ.room}` : '', occ.teacher].filter(Boolean).join(' · ');
        if (meta) {
          const metaSize = Math.max(5.8, Math.min(7, rowH * 0.17));
          page.drawText(fit(regular, meta, metaSize, maxTextW), { x: textX, y: top + 3.5, size: metaSize, font: regular, color: cellInkMuted, opacity: 0.82 });
        }
      }
    });
  });

  const bottomLine = gridTop - model.rows.length * rowH;
  page.drawLine({ start: { x: left, y: bottomLine }, end: { x: right, y: bottomLine }, thickness: 0.5, color: line });
  page.drawText(fit(regular, model.summary, 8, right - left - 110), { x: left, y: bottomLine - 14, size: 8, font: regular, color: accent });
  page.drawText('Scaphe', { x: right - 44, y: bottomLine - 14, size: 8, font: semibold, color: ink3 });

  const bytes = await pdf.save();
  const saved = await saveBinaryFile(`Scaphe-week-${fileSafeDate(model.monday)}.pdf`, bytes, 'application/pdf', [{ name: 'PDF document', extensions: ['pdf'] }]);
  if (saved) app.notify('PDF file saved.');
}

/** Print the current timetable week with the hidden print sheet. */
export function printWeek(): void {
  if (typeof window !== 'undefined') window.print();
}

// ---------------------------------------------------------------------------
// Full data, CSV and ICS exports
// ---------------------------------------------------------------------------

function plainState(): AppState {
  return JSON.parse(JSON.stringify(app.data)) as AppState;
}

export async function exportStateJSON(): Promise<void> {
  const json = JSON.stringify(plainState(), null, 2);
  const saved = await saveTextFile(`Scaphe-backup-${todayISO()}.json`, json, [{ name: 'Scaphe backup (JSON)', extensions: ['json'] }], 'application/json');
  if (saved) app.notify('JSON backup saved.');
}

function csvEscape(value: string | number): string {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csvLine(values: (string | number)[]): string {
  return values.map(csvEscape).join(',');
}

function periodsForWeekday(state: AppState, weekday: Weekday): Period[] {
  const term = activeTerm(state);
  let d = term?.startDate ?? todayISO();
  for (let i = 0; i < 8; i++) {
    if (weekdayOf(d) === weekday) return getPeriodsForDate(state, d);
    d = addDays(d, 1);
  }
  return state.bellSchedules[0]?.periods ?? [];
}

function periodRange(state: AppState, weekday: Weekday, slot: ClassSlot): { start: string; end: string } {
  const periods = periodsForWeekday(state, weekday);
  const start = periods[slot.periodIndex]?.start ?? '';
  const end = periods[Math.min(periods.length - 1, slot.periodIndex + Math.max(1, slot.span) - 1)]?.end ?? '';
  return { start, end };
}

export async function exportClassesCSV(): Promise<void> {
  const state = app.data;
  const term = activeTerm(state);
  const lines: string[] = [];
  lines.push(csvLine(['Subject', 'Short name', 'Day', 'Start', 'End', 'Periods', 'Weeks', 'Teacher', 'Room', 'Notes']));
  for (const slot of state.slots) {
    if (slot.termId !== term.id) continue;
    const subject = state.subjects.find((s) => s.id === slot.subjectId);
    if (!subject) continue;
    const { start, end } = periodRange(state, slot.day, slot);
    lines.push(csvLine([
      subject.name, subject.shortName, DAY_NAMES[slot.day - 1], start, end,
      slot.span > 1 ? slot.span : 1, slot.weekType === 'all' ? 'All' : slot.weekType,
      slot.teacherOverride || subject.teacher, slot.roomOverride || subject.room, subject.notes
    ]));
  }
  const saved = await saveTextFile(`Scaphe-classes-${todayISO()}.csv`, lines.join('\r\n') + '\r\n', [{ name: 'CSV file', extensions: ['csv'] }], 'text/csv;charset=utf-8');
  if (saved) app.notify('CSV class list saved.');
}

function icsEscape(text: string): string {
  return String(text ?? '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
}

function icsFold(line: string): string {
  if (line.length <= 74) return line;
  const parts: string[] = [];
  let rest = line;
  parts.push(rest.slice(0, 74));
  rest = rest.slice(74);
  while (rest.length > 0) {
    parts.push(' ' + rest.slice(0, 73));
    rest = rest.slice(73);
  }
  return parts.join('\r\n');
}

function icsLocal(date: string, time: string): string {
  return `${date.replace(/-/g, '')}T${time.replace(':', '')}00`;
}

export async function exportTimetableICS(): Promise<void> {
  const state = app.data;
  const now = new Date();
  const stamp = `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}T${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}Z`;
  const lines: string[] = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Scaphe//Study Planner//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Scaphe timetable'
  ];
  // Export from the start of the current week for 16 weeks, so one-off changes are included.
  const start = startOfWeek(todayISO());
  for (let w = 0; w < 16; w++) {
    const monday = addDays(start, w * 7);
    for (let di = 0; di < 7; di++) {
      const date = addDays(monday, di);
      const periods = getPeriodsForDate(state, date);
      const occs = activeOccurrences(getOccurrences(state, date));
      for (const occ of occs) {
        const subject = state.subjects.find((s) => s.id === occ.subjectId);
        if (!subject) continue;
        const p1 = periods[occ.periodIndex];
        const p2 = periods[Math.min(periods.length - 1, occ.periodIndex + occ.span - 1)];
        if (!p1 || !p2) continue;
        const description = [occ.teacher ? `Teacher: ${occ.teacher}` : '', subject.bring.length ? `Bring: ${subject.bring.join(', ')}` : ''].filter(Boolean).join('\n');
        lines.push('BEGIN:VEVENT');
        lines.push(`UID:${icsEscape(occ.key)}@scaphe.local`);
        lines.push(`DTSTAMP:${stamp}`);
        lines.push(`DTSTART:${icsLocal(date, p1.start)}`);
        lines.push(`DTEND:${icsLocal(date, p2.end)}`);
        lines.push(icsFold(`SUMMARY:${icsEscape(subject.name)}`));
        if (occ.room) lines.push(icsFold(`LOCATION:${icsEscape(occ.room)}`));
        if (description) lines.push(icsFold(`DESCRIPTION:${icsEscape(description)}`));
        lines.push('END:VEVENT');
      }
    }
  }
  lines.push('END:VCALENDAR');
  const saved = await saveTextFile(`Scaphe-timetable-${todayISO()}.ics`, lines.join('\r\n') + '\r\n', [{ name: 'iCalendar file', extensions: ['ics'] }], 'text/calendar;charset=utf-8');
  if (saved) app.notify('ICS calendar saved.');
}

// ---------------------------------------------------------------------------
// Import: CSV class list, ICS calendar, pasted table and JSON
// ---------------------------------------------------------------------------

export interface ImportPayload {
  subjects?: Subject[];
  slots?: ClassSlot[];
  exams?: Exam[];
  changes?: CalendarChange[];
}

function parseCSVRows(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const firstLine = src.split(/\r?\n/).find((l) => l.trim().length > 0) ?? '';
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : (firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else inQuotes = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') { inQuotes = true; continue; }
    if (ch === delimiter) { row.push(cell); cell = ''; continue; }
    if (ch === '\n') { row.push(cell); cell = ''; rows.push(row); row = []; continue; }
    if (ch === '\r') continue;
    cell += ch;
  }
  if (cell.length > 0 || row.length > 0) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

const DAY_LOOKUP: Record<string, Weekday> = {
  mon: 1, monday: 1, t2: 1, thu2: 1, 'thứ 2': 1, 'thứ hai': 1,
  tue: 2, tues: 2, tuesday: 2, t3: 2, thu3: 2, 'thứ 3': 2, 'thứ ba': 2,
  wed: 3, weds: 3, wednesday: 3, t4: 3, thu4: 3, 'thứ 4': 3, 'thứ tư': 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, t5: 4, thu5: 4, 'thứ 5': 4, 'thứ năm': 4,
  fri: 5, friday: 5, t6: 5, thu6: 5, 'thứ 6': 5, 'thứ sáu': 5,
  sat: 6, saturday: 6, t7: 6, thu7: 6, 'thứ 7': 6, 'thứ bảy': 6,
  sun: 7, sunday: 7, cn: 7, 'chủ nhật': 7
};

function parseWeekday(value: string): Weekday | null {
  const raw = (value ?? '').trim().toLowerCase().replace(/\.$/, '').replace(/\s+/g, ' ');
  if (!raw) return null;
  if (DAY_LOOKUP[raw]) return DAY_LOOKUP[raw];
  const short = raw.slice(0, 3);
  if (DAY_LOOKUP[short]) return DAY_LOOKUP[short];
  // Accept plain day numbers (1 = Monday ... 7 = Sunday or CN).
  if (/^[1-7]$/.test(raw)) return Number(raw) as Weekday;
  return null;
}

/** Parse HH:MM from common time formats. Returns '' when not a time. */
function normalizeTime(value: string): string {
  const raw = (value ?? '').trim();
  let m = raw.match(/^(\d{1,2})\s*[:hH.]\s*(\d{2})/);
  if (m) {
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h >= 0 && h <= 24 && min >= 0 && min < 60) return `${pad2(h)}:${pad2(min)}`;
  }
  m = raw.match(/^(\d{1,2})\s*(?:am|pm)?$/i);
  if (m && /am|pm/i.test(raw)) {
    let h = Number(m[1]);
    if (/pm/i.test(raw) && h < 12) h += 12;
    if (/am/i.test(raw) && h === 12) h = 0;
    if (h >= 0 && h <= 23) return `${pad2(h)}:00`;
  }
  return '';
}

function matchPeriodIndex(periods: Period[], startTime: string): number {
  if (!startTime) return -1;
  const t = timeToMin(startTime);
  const exact = periods.findIndex((p) => timeToMin(p.start) === t);
  if (exact >= 0) return exact;
  const inside = periods.findIndex((p) => timeToMin(p.start) <= t && t < timeToMin(p.end));
  if (inside >= 0) return inside;
  // Nearest period that starts within 10 minutes.
  let best = -1;
  let bestDiff = 11;
  periods.forEach((p, i) => {
    const diff = Math.abs(timeToMin(p.start) - t);
    if (diff < bestDiff) { bestDiff = diff; best = i; }
  });
  return best;
}

function makeSubject(name: string, existing: Subject[], shortName = '', teacher = '', room = ''): Subject {
  const clean = name.trim().replace(/\s+/g, ' ');
  const found = existing.find((s) => s.name.toLowerCase() === clean.toLowerCase());
  if (found) {
    if (room && !found.room) found.room = room;
    if (teacher && !found.teacher) found.teacher = teacher;
    return found;
  }
  const colors = SUBJECT_COLORS.map((c) => c.hex);
  const subject: Subject = {
    id: uid('sub'),
    name: clean,
    shortName: (shortName || clean).trim().slice(0, 14),
    color: colors[existing.length % colors.length],
    icon: 'book',
    teacher: teacher.trim(),
    room: room.trim(),
    notes: '',
    links: [],
    bring: [],
    reminderMinutes: null
  };
  existing.push(subject);
  return subject;
}

function parseWeeksCell(value: string): WeekType {
  const v = (value ?? '').trim().toLowerCase();
  if (v === 'a' || v === 'week a' || v === 'a only') return 'A';
  if (v === 'b' || v === 'week b' || v === 'b only') return 'B';
  return 'all';
}

export function parseClassesCSV(text: string): ImportPayload {
  const rows = parseCSVRows(text);
  if (rows.length < 2) return { subjects: [], slots: [] };
  const header = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]/g, ''));
  const col = (...names: string[]): number => header.findIndex((h) => names.includes(h));
  const iSubject = col('subject', 'subjectname', 'name', 'mon', 'môn', 'tenmon');
  if (iSubject < 0) return { subjects: [], slots: [] };
  const iShort = col('shortname', 'short', 'abbreviation');
  const iDay = col('day', 'weekday', 'thu', 'thứ');
  const iStart = col('start', 'starttime', 'from', 'begin');
  const iEnd = col('end', 'endtime', 'to');
  const iPeriods = col('periods', 'periodcount', 'span', 'length');
  const iPeriodIndex = col('period', 'periodindex', 'periodno', 'tiet', 'tiết');
  const iWeeks = col('weeks', 'week', 'weektype');
  const iTeacher = col('teacher', 'instructor');
  const iRoom = col('room', 'classroom');
  const state = app.data;
  const term = activeTerm(state);
  const subjects: Subject[] = [];
  const slots: ClassSlot[] = [];
  const seenSlots = new Set<string>();
  for (const row of rows.slice(1)) {
    const name = (row[iSubject] ?? '').trim();
    if (!name) continue;
    const day = parseWeekday(row[iDay] ?? '');
    if (!day) continue;
    const periods = periodsForWeekday(state, day);
    let periodIndex = -1;
    if (iPeriodIndex >= 0 && row[iPeriodIndex] !== undefined) {
      const raw = (row[iPeriodIndex] ?? '').trim();
      const direct = Number(raw);
      if (Number.isInteger(direct) && direct >= 1 && direct <= periods.length) periodIndex = direct - 1;
      else if (Number.isInteger(direct) && direct === 0 && periods.length > 0) periodIndex = 0;
      else periodIndex = matchPeriodIndex(periods, normalizeTime(raw));
    }
    if (periodIndex < 0 && iStart >= 0) periodIndex = matchPeriodIndex(periods, normalizeTime(row[iStart] ?? ''));
    if (periodIndex < 0) continue;
    const spanRaw = iPeriods >= 0 ? Number((row[iPeriods] ?? '1').trim()) : 1;
    const span = Number.isFinite(spanRaw) && spanRaw >= 1 ? Math.min(Math.round(spanRaw), periods.length - periodIndex) : 1;
    const subject = makeSubject(name, subjects, iShort >= 0 ? row[iShort] ?? '' : '', iTeacher >= 0 ? row[iTeacher] ?? '' : '', iRoom >= 0 ? row[iRoom] ?? '' : '');
    const weekType: WeekType = term.weekMode === 'ab' ? parseWeeksCell(iWeeks >= 0 ? row[iWeeks] ?? '' : '') : 'all';
    const key = `${term.id}|${subject.id}|${day}|${periodIndex}|${weekType}`;
    if (seenSlots.has(key)) continue;
    seenSlots.add(key);
    slots.push({ id: uid('slot'), termId: term.id, subjectId: subject.id, day, periodIndex, span, weekType });
  }
  return { subjects, slots };
}

export function parseICS(text: string): ImportPayload {
  const state = app.data;
  const term = activeTerm(state);
  const subjects: Subject[] = [];
  const slots: ClassSlot[] = [];
  const seenSlots = new Set<string>();
  // Unfold RFC 5545 lines.
  const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const lines: string[] = [];
  for (const line of rawLines) {
    if (/^[ \t]/.test(line) && lines.length) lines[lines.length - 1] += line.slice(1);
    else lines.push(line);
  }
  const events: string[][] = [];
  let current: string[] | null = null;
  for (const line of lines) {
    if (/^BEGIN:VEVENT/i.test(line)) { current = []; continue; }
    if (/^END:VEVENT/i.test(line)) { if (current) events.push(current); current = null; continue; }
    if (current) current.push(line);
  }
  const getProp = (ev: string[], key: string): string => {
    const found = ev.find((l) => l.toUpperCase().startsWith(key + ':') || l.toUpperCase().startsWith(key + ';'));
    if (!found) return '';
    const idx = found.indexOf(':');
    return idx >= 0 ? found.slice(idx + 1).trim() : '';
  };
  const unescape = (s: string) => s.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
  for (const ev of events) {
    const summary = unescape(getProp(ev, 'SUMMARY')).split('\n')[0].trim();
    if (!summary) continue;
    const dtStart = getProp(ev, 'DTSTART');
    const dtEnd = getProp(ev, 'DTEND');
    const mStart = dtStart.match(/(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?/);
    if (!mStart) continue;
    const date = `${mStart[1]}-${mStart[2]}-${mStart[3]}`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    let startTime = mStart[4] && mStart[5] ? `${mStart[4]}:${mStart[5]}` : '07:00';
    const mEnd = dtEnd.match(/T(\d{2})(\d{2})/);
    const day = weekdayOf(date);
    const periods = periodsForWeekday(state, day);
    let periodIndex = matchPeriodIndex(periods, startTime);
    if (periodIndex < 0 && /T/.test(dtStart)) startTime = normalizeTime(startTime) || '07:00';
    if (periodIndex < 0) periodIndex = 0;
    if (!periods.length) continue;
    let span = 1;
    if (mEnd) {
      const endMin = Number(mEnd[1]) * 60 + Number(mEnd[2]);
      const startP = periods[periodIndex];
      if (startP) {
        span = 1;
        for (let i = periodIndex + 1; i < periods.length; i++) {
          if (timeToMin(periods[i].start) >= endMin - 2) break;
          span++;
        }
        span = Math.max(1, Math.min(span, periods.length - periodIndex));
      }
    }
    const location = unescape(getProp(ev, 'LOCATION')).split('\n')[0].trim();
    const description = unescape(getProp(ev, 'DESCRIPTION'));
    const teacherMatch = description.match(/Teacher:\s*([^\n]+)/i);
    const teacher = teacherMatch ? teacherMatch[1].trim() : '';
    const subject = makeSubject(summary, subjects, '', teacher, location);
    const key = `${term.id}|${subject.id}|${day}|${periodIndex}|all`;
    if (seenSlots.has(key)) continue;
    seenSlots.add(key);
    slots.push({ id: uid('slot'), termId: term.id, subjectId: subject.id, day, periodIndex, span, weekType: 'all' });
  }
  return { subjects, slots };
}

/** Parse a timetable table pasted from a spreadsheet. First row must contain day names. */
export function parsePasteTable(text: string): ImportPayload {
  const rows = parseCSVRows(text);
  if (rows.length === 0) return { subjects: [], slots: [] };
  const header = rows[0];
  const dayCols: { col: number; day: Weekday }[] = [];
  header.forEach((cell, i) => {
    const d = parseWeekday(cell);
    if (d) dayCols.push({ col: i, day: d });
  });
  if (dayCols.length === 0) return { subjects: [], slots: [] };
  const state = app.data;
  const term = activeTerm(state);
  const refPeriods = periodsForWeekday(state, dayCols[0].day);
  const subjects: Subject[] = [];
  const slots: ClassSlot[] = [];
  const seenSlots = new Set<string>();
  const usedPeriods = new Set<number>();
  let seq = 0;
  for (const row of rows.slice(1)) {
    const first = (row[0] ?? '').trim();
    let periodIndex = -1;
    const time = normalizeTime(first.split(/[\s–-]/)[0] ?? '');
    if (time) periodIndex = matchPeriodIndex(refPeriods, time);
    if (periodIndex < 0) {
      const labelMatch = refPeriods.findIndex((p) => p.label.toLowerCase() === first.toLowerCase());
      if (labelMatch >= 0) periodIndex = labelMatch;
    }
    if (periodIndex < 0) {
      while (usedPeriods.has(seq) && seq < Math.max(refPeriods.length, 20)) seq++;
      periodIndex = seq;
      seq++;
    }
    if (periodIndex >= Math.max(refPeriods.length, 1) && !time) {
      // Still allow if schedule has fewer rows and the table has extra rows.
    }
    usedPeriods.add(periodIndex);
    for (const { col, day } of dayCols) {
      const raw = (row[col] ?? '').trim();
      if (!raw) continue;
      // One cell can hold a subject and an optional room on a second line: "Toán học\nA201".
      const [nameLine, ...rest] = raw.split(/\n+/).map((s) => s.trim()).filter(Boolean);
      let name = nameLine ?? '';
      const room = rest[0] ?? '';
      let weekType: WeekType = term.weekMode === 'ab' ? 'all' : 'all';
      const wm = name.match(/\s*\((A|B)\)\s*$/i);
      if (wm && term.weekMode === 'ab') {
        weekType = wm[1].toUpperCase() as WeekType;
        name = name.slice(0, name.length - wm[0].length).trim();
      }
      if (!name) continue;
      const periods = periodsForWeekday(state, day);
      if (periodIndex >= periods.length) continue;
      const subject = makeSubject(name, subjects, '', '', room);
      const key = `${term.id}|${subject.id}|${day}|${periodIndex}|${weekType}`;
      if (seenSlots.has(key)) continue;
      seenSlots.add(key);
      slots.push({ id: uid('slot'), termId: term.id, subjectId: subject.id, day, periodIndex, span: 1, weekType });
    }
  }
  return { subjects, slots };
}

export interface ParsedImport {
  kind: 'state' | 'json' | 'csv' | 'ics' | 'paste' | 'unknown';
  label: string;
  payload?: ImportPayload;
  stateJson?: string;
  error?: string;
}

/** Detect what the pasted text is and convert it to an import payload. */
export function parseImportText(text: string): ParsedImport {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return { kind: 'unknown', label: 'Nothing to import', error: 'Paste a table or choose a file first.' };
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        const looksLikeState = 'settings' in obj && 'subjects' in obj && 'slots' in obj && ('tasks' in obj || 'terms' in obj || 'version' in obj);
        if (looksLikeState) {
          return { kind: 'state', label: 'Full Scaphe backup', stateJson: trimmed };
        }
        const payload: ImportPayload = {};
        if (Array.isArray(obj.subjects)) payload.subjects = obj.subjects as Subject[];
        if (Array.isArray(obj.slots)) payload.slots = obj.slots as ClassSlot[];
        if (Array.isArray(obj.exams)) payload.exams = obj.exams as Exam[];
        if (Array.isArray(obj.changes)) payload.changes = obj.changes as CalendarChange[];
        if (payload.subjects || payload.slots || payload.exams || payload.changes) {
          return { kind: 'json', label: 'Scaphe data', payload };
        }
      }
      return { kind: 'unknown', label: 'JSON file', error: 'This JSON file does not look like Scaphe data.' };
    } catch {
      return { kind: 'unknown', label: 'JSON file', error: 'This file is not valid JSON.' };
    }
  }
  if (/BEGIN:VCALENDAR/i.test(trimmed) || /BEGIN:VEVENT/i.test(trimmed)) {
    return { kind: 'ics', label: 'Calendar file (ICS)', payload: parseICS(trimmed) };
  }
  const firstLine = trimmed.split(/\r?\n/)[0] ?? '';
  if (firstLine.includes('\t') || /,|;/.test(firstLine)) {
    const asCsv = parseClassesCSV(trimmed);
    const asTable = parsePasteTable(trimmed);
    const csvCount = (asCsv.slots?.length ?? 0) + (asCsv.subjects?.length ?? 0);
    const tableCount = (asTable.slots?.length ?? 0) + (asTable.subjects?.length ?? 0);
    if (csvCount > 0 && csvCount >= tableCount) return { kind: 'csv', label: 'CSV / table with headers', payload: asCsv };
    if (tableCount > 0) return { kind: 'paste', label: 'Pasted timetable table', payload: asTable };
    return { kind: 'unknown', label: 'Table', error: 'No classes were found. Check the day names and period rows.' };
  }
  return { kind: 'unknown', label: 'Text', error: 'Could not tell what this text is. Paste a timetable table from a spreadsheet, or choose a CSV, ICS or JSON file.' };
}

/** Human summary for an import payload. */
export function summarizePayload(payload: ImportPayload): { subjects: number; slots: number; exams: number; changes: number; days: string } {
  const slots = payload.slots ?? [];
  const days = [...new Set(slots.map((s) => DAY_NAMES[s.day - 1]?.slice(0, 3)))].filter(Boolean).join(', ');
  return {
    subjects: payload.subjects?.length ?? 0,
    slots: slots.length,
    exams: payload.exams?.length ?? 0,
    changes: payload.changes?.length ?? 0,
    days
  };
}
