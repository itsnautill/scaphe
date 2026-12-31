import { beforeAll, describe, expect, it } from 'vitest';
import { app } from './state.svelte';
import { createSampleState } from './sample';
import {
  parseClassesCSV, parseICS, parseImportText, parsePasteTable, summarizePayload
} from './io';

beforeAll(() => {
  app.data = createSampleState('2026-12-28');
});

describe('CSV class import', () => {
  it('reads the exported class list format, including Vietnamese names and quoted notes', () => {
    const csv = [
      'Subject,Short name,Day,Start,End,Periods,Weeks,Teacher,Room,Notes',
      'Toán học,Toán,Mon,08:00,09:35,2,A,Cô Lan,A201,"Show each step, write the formula"',
      'Tiếng Anh,Anh,Wed,09:40,10:25,1,All,Ms. Hoa,B302,'
    ].join('\r\n');
    const payload = parseClassesCSV(csv);
    expect(payload.subjects?.map((s) => s.name)).toEqual(['Toán học', 'Tiếng Anh']);
    expect(payload.slots).toHaveLength(2);
    expect(payload.slots![0]).toMatchObject({ day: 1, periodIndex: 0, span: 2, weekType: 'A' });
    expect(payload.slots![1]).toMatchObject({ day: 3, periodIndex: 2, span: 1, weekType: 'all' });
    const math = payload.subjects!.find((s) => s.name === 'Toán học')!;
    expect(math.teacher).toBe('Cô Lan');
    expect(math.room).toBe('A201');
    expect(math.shortName).toBe('Toán');
  });

  it('ignores rows with no day or with a time outside the bell schedule', () => {
    const csv = [
      'Subject,Day,Start,Periods',
      'Vật lí,Mon,08:00,1',
      'Hóa học,,09:00,1',
      'Sinh học,Tue,22:00,1'
    ].join('\n');
    const payload = parseClassesCSV(csv);
    expect(payload.slots?.map((s) => s.subjectId)).toHaveLength(1);
    expect(payload.subjects?.map((s) => s.name)).toEqual(['Vật lí']);
  });
});

describe('pasted timetable import', () => {
  it('reads a tab-separated table with Vietnamese day names', () => {
    const table = [
      '\tThứ 2\tThứ 3\tThứ 4',
      'Tiết 1\tToán học\tNgữ văn\tTiếng Anh',
      'Tiết 2\tToán học\t\tTiếng Anh (B)'
    ].join('\n');
    const payload = parsePasteTable(table);
    expect(summarizePayload(payload)).toMatchObject({ subjects: 3, slots: 5 });
    const slots = payload.slots!;
    // Two rows on Monday with the same subject create two periods, not a duplicate.
    expect(slots.filter((s) => s.day === 1)).toHaveLength(2);
    expect(slots.filter((s) => s.day === 1).map((s) => s.periodIndex).sort()).toEqual([0, 1]);
    // The "(B)" suffix sets Week B only, and the name is cleaned.
    const english = payload.subjects!.find((s) => s.name === 'Tiếng Anh')!;
    expect(english.name).toBe('Tiếng Anh');
    const bSlot = slots.find((s) => s.day === 3 && s.periodIndex === 1);
    expect(bSlot).toMatchObject({ subjectId: english.id, weekType: 'B' });
    const aSlot = slots.find((s) => s.day === 3 && s.periodIndex === 0);
    expect(aSlot).toMatchObject({ subjectId: english.id, weekType: 'all' });
  });

  it('uses a quoted two-line cell for a room and supports English day names', () => {
    const table = ['Period\tMon\tFri', 'P1\t"Hóa học\nLab 2"\tÂm nhạc'].join('\n');
    const payload = parsePasteTable(table);
    expect(payload.slots).toHaveLength(2);
    expect(payload.subjects!.find((s) => s.name === 'Hóa học')?.room).toBe('Lab 2');
    expect(payload.slots!.find((s) => s.day === 5)?.periodIndex).toBe(0);
  });
});

describe('ICS calendar import', () => {
  it('matches events to periods by weekday and start time', () => {
    const ics = [
      'BEGIN:VCALENDAR', 'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:one@example.test',
      'DTSTART;TZID=Asia/Ho_Chi_Minh:20261228T080000',
      'DTEND;TZID=Asia/Ho_Chi_Minh:20261228T093500',
      'SUMMARY:Toán học',
      'LOCATION:A201',
      'DESCRIPTION:Teacher\\: Cô Lan',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:two@example.test',
      'DTSTART:20261229T094000',
      'DTEND:20261229T102500',
      'SUMMARY:Ngữ văn',
      'LOCATION:A105',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:dup@example.test',
      'DTSTART:20270104T080000',
      'DTEND:20270104T093500',
      'SUMMARY:Toán học',
      'LOCATION:A201',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');
    const payload = parseICS(ics);
    // The two Toán events collapse to the same weekly slot.
    expect(payload.subjects?.map((s) => s.name)).toEqual(['Toán học', 'Ngữ văn']);
    expect(payload.slots).toHaveLength(2);
    expect(payload.slots![0]).toMatchObject({ day: 1, periodIndex: 0, span: 2 });
    expect(payload.slots![1]).toMatchObject({ day: 2, periodIndex: 2, span: 1 });
  });
});

describe('import detection', () => {
  it('detects a full backup, a class payload, CSV, ICS and unknown text', () => {
    const full = JSON.stringify({ version: 1, settings: {}, subjects: [], slots: [], tasks: [] });
    expect(parseImportText(full)).toMatchObject({ kind: 'state' });
    const someData = parseImportText(JSON.stringify({ subjects: [], slots: [] }));
    expect(someData).toMatchObject({ kind: 'json' });
    expect(someData.payload).toEqual({ subjects: [], slots: [] });

    const csv = 'Subject,Day,Start,Periods\nToán học,Mon,08:00,2';
    expect(parseImportText(csv)).toMatchObject({ kind: 'csv' });

    const ics = 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:20261228T080000\nSUMMARY:Toán học\nEND:VEVENT\nEND:VCALENDAR';
    expect(parseImportText(ics)).toMatchObject({ kind: 'ics' });

    expect(parseImportText('just some words').kind).toBe('unknown');
    expect(parseImportText('   ').error).toBeTruthy();
    expect(parseImportText('{ not valid json').error).toBeTruthy();
  });

  it('prefers the header-based CSV reader for exported CSV and the table reader for bare grids', () => {
    const csv = 'Subject,Short name,Day,Start,End,Periods,Weeks\nToán học,Toán,Mon,08:00,09:35,2,All';
    const parsedCsv = parseImportText(csv);
    expect(parsedCsv.kind).toBe('csv');
    expect(parsedCsv.payload?.slots?.[0]).toMatchObject({ day: 1, periodIndex: 0, span: 2 });

    const table = '\tMon\tTue\n07:30\tToán học\tNgữ văn';
    const parsedTable = parseImportText(table);
    expect(parsedTable.kind).toBe('paste');
    expect(parsedTable.payload?.slots).toHaveLength(2);
  });
});
