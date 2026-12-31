import { addDays, pad2, startOfWeek, todayISO, uid } from './date';
import type {
  AppState, BellSchedule, ClassSlot, Holiday, Lang, Motivation, MotivationLine, Period, Settings,
  Subject, Task, Term, TimerPreset, TimerRuntime, Weekday
} from './types';

export interface ColorOption { name: string; hex: string; }
export const SUBJECT_COLORS: ColorOption[] = [
  { name: 'Sage', hex: '#CFE3D6' },
  { name: 'Sky', hex: '#CFE0EE' },
  { name: 'Peach', hex: '#F1D8C6' },
  { name: 'Lavender', hex: '#DCD4EC' },
  { name: 'Butter', hex: '#F0E4BC' },
  { name: 'Rose', hex: '#EFD1D6' },
  { name: 'Mint', hex: '#CDE7E2' },
  { name: 'Clay', hex: '#E6D2C3' },
  { name: 'Periwinkle', hex: '#D3D9F0' },
  { name: 'Pistachio', hex: '#DDE7C8' },
  { name: 'Apricot', hex: '#F3D7B5' },
  { name: 'Lilac', hex: '#E5D3E8' },
  { name: 'Aqua', hex: '#C9E4E9' },
  { name: 'Sand', hex: '#EADFCB' }
];

export const ICON_OPTIONS = [
  'calculator', 'book', 'language', 'atom', 'flask', 'leaf', 'landmark', 'globe', 'code',
  'music', 'art', 'sport', 'clock', 'pencil', 'star', 'compass', 'heart', 'briefcase'
];

export function makePeriods(
  start: string, classMin: number, shortBreak: number,
  longAfter: number, longBreak: number, count: number, prefix = 'P'
): Period[] {
  const [h, m] = start.split(':').map(Number);
  let cursor = (Number.isFinite(h) ? h : 8) * 60 + (Number.isFinite(m) ? m : 0);
  const out: Period[] = [];
  for (let i = 0; i < count; i++) {
    const end = cursor + classMin;
    out.push({
      id: uid('per'),
      start: `${pad2(Math.floor(cursor / 60) % 24)}:${pad2(cursor % 60)}`,
      end: `${pad2(Math.floor(end / 60) % 24)}:${pad2(end % 60)}`,
      label: `${prefix}${i + 1}`
    });
    cursor = end + (longAfter > 0 && (i + 1) % longAfter === 0 ? longBreak : shortBreak);
  }
  return out;
}

function fixedPeriods(prefix: string, rows: [string, string, string][]): Period[] {
  return rows.map(([start, end, label], i) => ({ id: `${prefix}-${i + 1}`, start, end, label }));
}

export function defaultBellSchedules(lang: Lang = 'en'): BellSchedule[] {
  const vi = lang === 'vi';
  return [
    {
      id: 'sched-normal',
      name: vi ? 'Ngày thường' : 'Normal day',
      periods: [
        ...fixedPeriods('n', [
          ['08:00', '08:45', 'P1'], ['08:50', '09:35', 'P2'], ['09:40', '10:25', 'P3'],
          ['10:30', '11:15', 'P4'], ['11:20', '12:05', 'P5'], ['13:00', '13:45', 'P6'],
          ['13:50', '14:35', 'P7'], ['14:40', '15:25', 'P8'], ['15:30', '16:15', 'P9'],
          ['17:30', '18:15', 'P10']
        ])
      ]
    },
    {
      id: 'sched-short',
      name: vi ? 'Ngày ngắn' : 'Short day',
      periods: fixedPeriods('s', [
        ['08:00', '08:40', 'P1'], ['08:45', '09:25', 'P2'], ['09:30', '10:10', 'P3'],
        ['10:15', '10:55', 'P4'], ['13:00', '13:40', 'P5'], ['13:45', '14:25', 'P6']
      ])
    },
    {
      id: 'sched-exam',
      name: vi ? 'Ngày thi' : 'Exam day',
      periods: fixedPeriods('e', [
        ['08:00', '09:30', vi ? 'Bài thi 1' : 'Exam 1'],
        ['09:45', '11:15', vi ? 'Bài thi 2' : 'Exam 2'],
        ['13:00', '14:30', vi ? 'Bài thi 3' : 'Exam 3']
      ])
    }
  ];
}

export function defaultTimerPresets(): TimerPreset[] {
  return [
    { id: 'preset-25', name: '25 / 5', focusMin: 25, breakMin: 5, longBreakMin: 15, longBreakEvery: 4 },
    { id: 'preset-50', name: '50 / 10', focusMin: 50, breakMin: 10, longBreakMin: 25, longBreakEvery: 4 }
  ];
}

export function defaultTimer(presetId = 'preset-25'): TimerRuntime {
  const preset = defaultTimerPresets().find((p) => p.id === presetId) ?? defaultTimerPresets()[0];
  return {
    presetId: preset.id,
    phase: 'focus',
    status: 'idle',
    durationSec: preset.focusMin * 60,
    remainingSec: preset.focusMin * 60,
    endsAt: null,
    round: 0,
    taskId: null,
    lastFinishedAt: null
  };
}

function lines(texts: string[]): MotivationLine[] {
  return texts.map((text) => ({ id: uid('mot'), text, enabled: true }));
}

export function defaultMotivation(lang: Lang = 'en'): Motivation {
  if (lang === 'vi') {
    return {
      focus: lines([
        'Mỗi lần một trang là đủ.',
        'Bắt đầu bằng bước nhỏ đầu tiên.',
        'Bạn có thể làm chậm mà vẫn tiến bộ.',
        'Cất điện thoại đi và bắt đầu.',
        'Đọc câu hỏi hai lần trước khi viết.',
        'Một phiên ngắn, đều đặn sẽ tạo nên kết quả.'
      ]),
      break: lines([
        'Đứng dậy và nhìn ra cửa sổ.',
        'Uống chút nước. Mắt bạn sẽ biết ơn.',
        'Để đầu óc nghỉ ngơi vài phút.',
        'Vươn vai và hít một hơi thật chậm.',
        'Rời màn hình một lát.'
      ]),
      finished: lines([
        'Xong phiên rồi. Xếp ba lô cho ngày mai nhé.',
        'Bạn đã dồn sự chú ý cho việc đó. Nghỉ một chút.',
        'Gấp sách lại và ghi chỗ bạn dừng.',
        'Điểm dừng tốt. Ghi ra bước nhỏ tiếp theo.',
        'Hoàn thành phiên. Vận động một chút trước phiên sau.'
      ])
    };
  }
  return {
    focus: lines([
      'One page at a time is enough.',
      'Start with the first small step.',
      'You can work slowly and still make progress.',
      'Put the phone away and begin.',
      'Read the question twice before you write.',
      'A short, steady session adds up.'
    ]),
    break: lines([
      'Stand up and look out a window.',
      'Drink some water. Your eyes will thank you.',
      'Let your mind rest for a few minutes.',
      'Stretch your shoulders and take a slow breath.',
      'Step away from the screen for a moment.'
    ]),
    finished: lines([
      'That session is done. Pack your bag for tomorrow.',
      'You gave that task your attention. Take a break.',
      'Close the book and note where you stopped.',
      'Good stopping point. Write down the next small step.',
      'Session complete. Move a little before the next one.'
    ])
  };
}

export function defaultSettings(lang: Lang = 'en'): Settings {
  return {
    language: lang,
    accentHue: 305,
    theme: 'system',
    reduceTransparency: 'system',
    reduceMotion: 'system',
    density: 'comfortable',
    zoom: 1,
    showWeekends: true,
    hideEmptyPeriods: true,
    defaultScheduleId: 'sched-normal',
    remindersEnabled: true,
    reminderLeadMinutes: 10,
    quietEnabled: true,
    quietStart: '22:00',
    quietEnd: '06:30',
    keepInTray: true,
    startOnLogin: false,
    quickAddHotkey: 'CommandOrControl+Shift+Space',
    motivationIntervalMinutes: 3,
    defaultView: 'week',
    startView: 'week',
    webViewIdleTimeoutMin: 5,
    aiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    aiModel: 'gemini-helium'
  };
}

export function createEmptyState(today = todayISO(), lang: Lang = 'en'): AppState {
  const termStart = addDays(startOfWeek(today), -7);
  const term: Term = {
    id: 'term-main',
    name: lang === 'vi' ? 'Học kì này' : 'This term',
    startDate: termStart,
    endDate: addDays(termStart, 20 * 7 - 1),
    weekMode: 'every',
    abStart: 'A',
    archived: false
  };
  return {
    version: 1,
    setupComplete: false,
    activeTermId: term.id,
    terms: [term],
    bellSchedules: defaultBellSchedules(lang),
    scheduleAssignments: { weekdays: {}, dates: {} },
    subjects: [],
    slots: [],
    changes: [],
    holidays: [],
    exams: [],
    lessonNotes: [],
    tasks: [],
    timerPresets: defaultTimerPresets(),
    timer: defaultTimer(),
    motivation: defaultMotivation(lang),
    sessions: [],
    settings: defaultSettings(lang),
    mutedDate: null,
    ui: {
      view: 'week',
      previousView: 'today',
      timetableView: 'week',
      selectedDate: today,
      settingsTab: 'schedule',
      panel: null
    },
    revision: 0
  };
}

function subject(
  id: string, name: string, shortName: string, color: string, icon: string,
  teacher: string, room: string, bring: string[], notes = ''
): Subject {
  return { id, name, shortName, color, icon, teacher, room, notes, links: [], bring, reminderMinutes: null };
}

export function starterSubjects(lang: Lang = 'vi', legacy = false): Subject[] {
  if (lang === 'vi' && legacy) {
    return [
      subject('subj-math', 'Toán học', 'Toán', '#CFE3D6', 'calculator', 'Cô Lan', 'A201', ['Calculator', 'Ruler', 'Notebook'], 'Show each step. Write the formula before you calculate.'),
      subject('subj-literature', 'Ngữ văn', 'Văn', '#F1D8C6', 'book', 'Thầy Minh', 'A105', ['Literature book', 'Notebook']),
      subject('subj-english', 'Tiếng Anh', 'Anh', '#CFE0EE', 'language', 'Ms. Hoa', 'B302', ['Workbook', 'Vocabulary notebook']),
      subject('subj-physics', 'Vật lí', 'Lí', '#DCD4EC', 'atom', 'Thầy Dũng', 'Lab 1', ['Calculator', 'Notebook']),
      subject('subj-chemistry', 'Hóa học', 'Hóa', '#F0E4BC', 'flask', 'Cô Thu', 'Lab 2', ['Calculator', 'Lab coat']),
      subject('subj-biology', 'Sinh học', 'Sinh', '#CDE7E2', 'leaf', 'Cô Mai', 'B204', ['Atlas', 'Notebook']),
      subject('subj-history', 'Lịch sử', 'Sử', '#EFD1D6', 'landmark', 'Thầy Nam', 'A108', ['Textbook', 'Notebook']),
      subject('subj-geography', 'Địa lí', 'Địa', '#C9E4E9', 'globe', 'Cô Hạnh', 'A109', ['Atlas', 'Pencil']),
      subject('subj-informatics', 'Tin học', 'Tin', '#D3D9F0', 'code', 'Thầy Khoa', 'Computer room', ['USB drive', 'Notebook']),
      subject('subj-music', 'Âm nhạc', 'Nhạc', '#E5D3E8', 'music', 'Cô Ngọc', 'C301', ['Recorder', 'Music book'])
    ];
  }
  if (lang === 'vi') {
    return [
      subject('subj-math', 'Toán học', 'Toán', '#CFE3D6', 'calculator', 'Cô Lan', 'A201', ['Máy tính', 'Thước kẻ', 'Vở ghi'], 'Trình bày từng bước. Viết công thức trước khi tính.'),
      subject('subj-literature', 'Ngữ văn', 'Văn', '#F1D8C6', 'book', 'Thầy Minh', 'A105', ['Sách văn', 'Vở ghi']),
      subject('subj-english', 'Tiếng Anh', 'Anh', '#CFE0EE', 'language', 'Cô Hoa', 'B302', ['Sách bài tập', 'Vở từ vựng']),
      subject('subj-physics', 'Vật lí', 'Lí', '#DCD4EC', 'atom', 'Thầy Dũng', 'Phòng TN 1', ['Máy tính', 'Vở ghi']),
      subject('subj-chemistry', 'Hóa học', 'Hóa', '#F0E4BC', 'flask', 'Cô Thu', 'Phòng TN 2', ['Máy tính', 'Áo thí nghiệm']),
      subject('subj-biology', 'Sinh học', 'Sinh', '#CDE7E2', 'leaf', 'Cô Mai', 'B204', ['Tập bản đồ', 'Vở ghi']),
      subject('subj-history', 'Lịch sử', 'Sử', '#EFD1D6', 'landmark', 'Thầy Nam', 'A108', ['Sách giáo khoa', 'Vở ghi']),
      subject('subj-geography', 'Địa lí', 'Địa', '#C9E4E9', 'globe', 'Cô Hạnh', 'A109', ['Tập bản đồ', 'Bút chì']),
      subject('subj-informatics', 'Tin học', 'Tin', '#D3D9F0', 'code', 'Thầy Khoa', 'Phòng máy', ['USB', 'Vở ghi']),
      subject('subj-music', 'Âm nhạc', 'Nhạc', '#E5D3E8', 'music', 'Cô Ngọc', 'C301', ['Sáo', 'Sách nhạc'])
    ];
  }
  return [
    subject('subj-math', 'Mathematics', 'Math', '#CFE3D6', 'calculator', 'Ms. Lan', 'A201', ['Calculator', 'Ruler', 'Notebook'], 'Show each step. Write the formula before you calculate.'),
    subject('subj-literature', 'Literature', 'Lit', '#F1D8C6', 'book', 'Mr. Minh', 'A105', ['Literature book', 'Notebook']),
    subject('subj-english', 'English', 'Eng', '#CFE0EE', 'language', 'Ms. Hoa', 'B302', ['Workbook', 'Vocabulary notebook']),
    subject('subj-physics', 'Physics', 'Phys', '#DCD4EC', 'atom', 'Mr. Dung', 'Lab 1', ['Calculator', 'Notebook']),
    subject('subj-chemistry', 'Chemistry', 'Chem', '#F0E4BC', 'flask', 'Ms. Thu', 'Lab 2', ['Calculator', 'Lab coat']),
    subject('subj-biology', 'Biology', 'Bio', '#CDE7E2', 'leaf', 'Ms. Mai', 'B204', ['Atlas', 'Notebook']),
    subject('subj-history', 'History', 'Hist', '#EFD1D6', 'landmark', 'Mr. Nam', 'A108', ['Textbook', 'Notebook']),
    subject('subj-geography', 'Geography', 'Geo', '#C9E4E9', 'globe', 'Ms. Hanh', 'A109', ['Atlas', 'Pencil']),
    subject('subj-informatics', 'Informatics', 'IT', '#D3D9F0', 'code', 'Mr. Khoa', 'Computer room', ['USB drive', 'Notebook']),
    subject('subj-music', 'Music', 'Mus', '#E5D3E8', 'music', 'Ms. Ngoc', 'C301', ['Recorder', 'Music book'])
  ];
}

export const TEMPLATE_SUBJECT_IDS = [
  'subj-math', 'subj-literature', 'subj-english', 'subj-physics', 'subj-chemistry',
  'subj-biology', 'subj-history', 'subj-geography', 'subj-informatics', 'subj-music'
];

/** True while the data is still a sample/template timetable or an empty new setup. */
export function isTemplateState(state: AppState): boolean {
  if (!state.setupComplete || !state.subjects.length) return true;
  if (state.changes.length || state.sessions.length) return false;
  const ids = new Set(TEMPLATE_SUBJECT_IDS);
  return state.subjects.length <= TEMPLATE_SUBJECT_IDS.length &&
    state.subjects.every((s) => ids.has(s.id)) &&
    state.slots.every((sl) => sl.id.startsWith('slot-sample-')) &&
    state.tasks.every((task) => task.id.startsWith('task-sample-')) &&
    state.exams.every((e) => e.id.startsWith('exam-sample-')) &&
    state.holidays.every((h) => h.id === 'holiday-sample');
}

/** One-click sample data for trying the app. All dates are relative to today. */
export function createSampleState(today = todayISO(), lang?: Lang): AppState {
  const legacy = lang === undefined;
  const resolved: Lang = lang ?? 'vi';
  const vi = resolved === 'vi';
  const monday = startOfWeek(today);
  const termStart = addDays(monday, -14);
  const termEnd = addDays(monday, 18 * 7 + 6);
  const term: Term = {
    id: 'term-sample',
    name: vi ? 'Học kì 1' : 'Semester 1',
    startDate: termStart,
    endDate: termEnd,
    weekMode: 'ab',
    abStart: 'A',
    archived: false
  };
  const base = createEmptyState(today, resolved);
  const subs = starterSubjects(resolved, legacy);

  const slots: ClassSlot[] = [];
  let slotN = 0;
  const add = (subjectId: string, day: Weekday, periodIndex: number, span = 1, weekType: 'all' | 'A' | 'B' = 'all') => {
    slots.push({ id: `slot-sample-${++slotN}`, termId: term.id, subjectId, day, periodIndex, span, weekType });
  };

  // Monday
  add('subj-math', 1, 0, 2);
  add('subj-literature', 1, 2);
  add('subj-english', 1, 3);
  add('subj-physics', 1, 4);
  add('subj-informatics', 1, 5);
  add('subj-history', 1, 6);
  // Tuesday
  add('subj-literature', 2, 0, 2);
  add('subj-math', 2, 2);
  add('subj-chemistry', 2, 3);
  add('subj-biology', 2, 4);
  add('subj-english', 2, 5);
  add('subj-geography', 2, 6);
  // Wednesday
  add('subj-physics', 3, 0, 2);
  add('subj-english', 3, 2, 2);
  add('subj-math', 3, 4);
  add('subj-literature', 3, 5);
  add('subj-informatics', 3, 6);
  add('subj-history', 3, 7);
  add('subj-english', 3, 9, 1, 'B');
  // Thursday
  add('subj-chemistry', 4, 0, 2);
  add('subj-literature', 4, 2);
  add('subj-math', 4, 3);
  add('subj-biology', 4, 4);
  add('subj-physics', 4, 5);
  add('subj-english', 4, 6);
  // Friday (short day)
  add('subj-math', 5, 0);
  add('subj-literature', 5, 1);
  add('subj-english', 5, 2);
  add('subj-geography', 5, 3);
  add('subj-informatics', 5, 4);
  add('subj-music', 5, 5, 1, 'B');
  // Saturday: one study club
  add('subj-informatics', 6, 0, 2, 'A');

  const holidayDate = addDays(monday, 9);
  const holidays: Holiday[] = [
    { id: 'holiday-sample', name: vi ? 'Ngày thành lập trường' : 'School foundation day', startDate: holidayDate, endDate: holidayDate, noReminders: true }
  ];

  const tasks: Task[] = [
    {
      id: 'task-sample-essay', title: vi ? 'Hoàn thành dàn ý bài viết' : 'Finish essay outline', subjectId: 'subj-literature',
      dueDate: today, dueTime: '18:00', priority: 'medium', estimateMinutes: 45, subtasks: [
        { id: uid('sub'), title: vi ? 'Viết ba câu chủ đề' : 'Write three topic sentences', done: true },
        { id: uid('sub'), title: vi ? 'Tìm hai trích dẫn' : 'Find two quotes', done: false }
      ], done: false, repeat: 'none', remindMinutes: 30,
      scheduledDate: null, scheduledStart: null, scheduledMinutes: null, spentMinutes: 0,
      notes: vi ? 'Tập trung vào đoạn thứ hai trước.' : 'Focus on the second paragraph first.', createdAt: Date.now() - 3600_000
    },
    {
      id: 'task-sample-words', title: vi ? 'Ôn 20 từ tiếng Anh' : 'Review 20 English words', subjectId: 'subj-english',
      dueDate: addDays(today, 1), dueTime: '20:00', priority: 'low', estimateMinutes: 20, subtasks: [],
      done: false, repeat: 'weekdays', remindMinutes: null,
      scheduledDate: null, scheduledStart: null, scheduledMinutes: null, spentMinutes: 0,
      notes: '', createdAt: Date.now() - 2600_000
    },
    {
      id: 'task-sample-chem', title: vi ? 'Viết báo cáo thí nghiệm hóa học' : 'Write chemistry lab report', subjectId: 'subj-chemistry',
      dueDate: addDays(today, 3), dueTime: '17:00', priority: 'high', estimateMinutes: 60, subtasks: [
        { id: uid('sub'), title: vi ? 'Chép bảng số liệu' : 'Copy the data table', done: false },
        { id: uid('sub'), title: vi ? 'Viết kết luận' : 'Write the conclusion', done: false }
      ], done: false, repeat: 'none', remindMinutes: null,
      scheduledDate: null, scheduledStart: null, scheduledMinutes: null, spentMinutes: 0,
      notes: legacy ? 'Use the titration results from Thursday.' : vi ? 'Dùng kết quả chuẩn độ của thứ Năm.' : 'Use the titration results from Thursday.', createdAt: Date.now() - 1600_000
    },
    {
      id: 'task-sample-limits', title: vi ? 'Sửa phiếu bài tập giới hạn' : 'Correct limits worksheet', subjectId: 'subj-math',
      dueDate: addDays(today, -1), dueTime: '17:00', priority: 'high', estimateMinutes: 30, subtasks: [],
      done: false, repeat: 'none', remindMinutes: null,
      scheduledDate: null, scheduledStart: null, scheduledMinutes: null, spentMinutes: 0,
      notes: '', createdAt: Date.now() - 86_400_000
    },
    {
      id: 'task-sample-history', title: vi ? 'Làm dòng thời gian chương 5' : 'Make a timeline of chapter 5', subjectId: 'subj-history',
      dueDate: addDays(today, 5), dueTime: '17:00', priority: 'medium', estimateMinutes: 35, subtasks: [],
      done: false, repeat: 'none', remindMinutes: null,
      scheduledDate: null, scheduledStart: null, scheduledMinutes: null, spentMinutes: 0,
      notes: '', createdAt: Date.now() - 500_000
    },
    {
      id: 'task-sample-done', title: vi ? 'Sắp xếp vở ghi' : 'Organise the notebook', subjectId: 'subj-literature',
      dueDate: addDays(today, -2), dueTime: '17:00', priority: 'low', estimateMinutes: 15, subtasks: [],
      done: true, completedAt: new Date(Date.now() - 2 * 86400_000).toISOString(), repeat: 'none', remindMinutes: null,
      scheduledDate: null, scheduledStart: null, scheduledMinutes: null, spentMinutes: 15,
      notes: '', createdAt: Date.now() - 3 * 86400_000
    }
  ];

  const state: AppState = {
    ...base,
    setupComplete: true,
    activeTermId: term.id,
    terms: [term],
    subjects: subs,
    slots,
    holidays,
    exams: [
      { id: 'exam-sample-math', title: vi ? 'Kiểm tra Toán: hàm số' : 'Math quiz: functions', subjectId: 'subj-math', date: addDays(monday, 10), time: '08:00', room: 'A201', notes: vi ? 'Chương 2 và 3.' : 'Chapters 2 and 3.' },
      { id: 'exam-sample-chem', title: legacy ? 'Chemistry test' : vi ? 'Kiểm tra Hóa học' : 'Chemistry test', subjectId: 'subj-chemistry', date: addDays(monday, 17), time: '13:00', room: vi ? 'Phòng TN 2' : 'Lab 2', notes: '' }
    ],
    tasks,
    scheduleAssignments: { weekdays: { '5': 'sched-short' }, dates: {} },
    settings: { ...base.settings, defaultScheduleId: 'sched-normal' }
  };

  return state;
}

export async function finalizeSampleState(state: AppState): Promise<AppState> {
  const { suggestFreeSlots, getOccurrences } = await import('./timetable');
  const essay = state.tasks.find((t) => t.id === 'task-sample-essay');
  if (essay) {
    const slots = suggestFreeSlots(state, essay, state.tasks, 1);
    if (slots[0]) {
      essay.scheduledDate = slots[0].date;
      essay.scheduledStart = slots[0].start;
      essay.scheduledMinutes = Math.min(essay.estimateMinutes, slots[0].minutes);
    }
  }
  for (let i = 0; i < 10; i++) {
    const date = addDays(todayISO(), i);
    const occ = getOccurrences(state, date).find((o) => o.subjectId === 'subj-math' && !o.paused);
    if (occ) {
      state.lessonNotes.push({
        id: 'note-sample-math', date, slotId: occ.slotId, subjectId: occ.subjectId,
        text: state.settings.language === 'vi' ? 'Mang máy tính. Có bài kiểm tra nhanh đầu giờ.' : 'Bring a calculator. Quick quiz at the start.'
      });
      break;
    }
  }
  return state;
}
