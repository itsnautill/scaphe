import { describe, expect, it } from 'vitest';
import { aiErrorMessage, parseAiTimetableReply } from './ai-import';

const reply = (body: unknown) => '```json\n' + JSON.stringify(body) + '\n```';

describe('parseAiTimetableReply', () => {
  it('turns a valid reply into an editable draft', () => {
    const draft = parseAiTimetableReply(reply({
      days: ['Mon', 'Wed'],
      periods: [
        { start: '8:00', end: '08:45', break: false },
        { start: '08:45', end: '09:00', break: true },
        { start: '09:00', end: '09:45', break: false }
      ],
      subjects: [{ name: 'Math', room: 'A201' }, { name: 'Math', room: 'A201' }, { name: 'Art', room: '' }],
      cells: [
        { day: 'Monday', period: 0, subject: 'math' },
        { day: 'Wed', period: 2, subject: 'Art' }
      ]
    }));
    expect(draft.days).toEqual(['Mon', 'Wed']);
    expect(draft.periods.map((p) => `${p.start}-${p.end}:${p.isBreak}`)).toEqual(['08:00-08:45:false', '08:45-09:00:true', '09:00-09:45:false']);
    expect(draft.subjects.map((s) => s.name)).toEqual(['Math', 'Art']);
    expect(draft.cells).toHaveLength(2);
    expect(draft.cells[0]).toMatchObject({ day: 'Mon', periodId: 'ai-p1', subjectId: 'ai-s1' });
    expect(draft.cells[1]).toMatchObject({ day: 'Wed', periodId: 'ai-p3', subjectId: 'ai-s2' });
    expect(draft.sourceName).toBe('AI import');
  });

  it('sorts periods by start time and remaps lesson references', () => {
    const draft = parseAiTimetableReply(reply({
      days: ['Tue'],
      periods: [
        { start: '10:00', end: '10:45', break: false },
        { start: '08:00', end: '08:45', break: false }
      ],
      subjects: [{ name: 'Physics', room: 'Lab 1' }],
      cells: [{ day: 'Tue', period: 0, subject: 'Physics' }]
    }));
    expect(draft.periods[0].start).toBe('08:00');
    expect(draft.periods[1].start).toBe('10:00');
    // Cell pointed at the old first period (10:00), which is now index 1.
    expect(draft.cells[0].periodId).toBe('ai-p2');
  });

  it('skips lessons that point at a missing subject or a break row', () => {
    const draft = parseAiTimetableReply(reply({
      days: ['Mon'],
      periods: [
        { start: '08:00', end: '08:45', break: false },
        { start: '08:45', end: '09:00', break: true }
      ],
      subjects: [{ name: 'Math', room: 'A1' }],
      cells: [
        { day: 'Mon', period: 0, subject: 'Math' },
        { day: 'Mon', period: 1, subject: 'Math' },
        { day: 'Mon', period: 0, subject: 'Unknown' }
      ]
    }));
    expect(draft.cells).toHaveLength(1);
    expect(draft.skippedBreakCells).toBe(1);
    expect(draft.skippedCells).toBe(1);
  });

  it('rejects replies without usable periods, times or JSON', () => {
    expect(() => parseAiTimetableReply('Sorry, I cannot read this.')).toThrow(/not readable/i);
    expect(() => parseAiTimetableReply(reply({ days: ['Mon'], periods: [], subjects: [], cells: [] }))).toThrow(/no periods/i);
    expect(() => parseAiTimetableReply(reply({ days: ['Mon'], periods: [{ start: 'noon', end: '13:00' }], subjects: [], cells: [] }))).toThrow(/missing or invalid time/i);
    expect(() => parseAiTimetableReply(reply({ days: [], periods: [{ start: '08:00', end: '08:45' }], subjects: [], cells: [] }))).toThrow(/no lessons or weekdays/i);
  });
});

describe('aiErrorMessage', () => {
  it('reads the plain message from Rust errors and other shapes', () => {
    expect(aiErrorMessage({ code: 'rateLimit', message: 'Busy.' })).toBe('Busy.');
    expect(aiErrorMessage(new Error('Offline.'))).toBe('Offline.');
    expect(aiErrorMessage('Bad reply.')).toBe('Bad reply.');
    expect(aiErrorMessage(null)).toContain('Nothing was changed');
  });
});
