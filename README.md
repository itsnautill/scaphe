# Scaphe

Scaphe is an offline study planner for Windows. It keeps your timetable, homework, focus timer and reminders on your own PC. No account, no sign-in, no internet connection is needed.

Built with Tauri 2 (Rust) and Svelte 5 + TypeScript. Data is stored in a local SQLite file.

## What it does

- **Timetable** – Week, day, 2-week and month views. Edit a class for only this date, from this date on, or every week. Supports overlapping edits, undo/redo, copy/paste, drag and resize, multi-select, a paint mode for filling many cells, terms, Week A / Week B, holidays, exams, short-day bell schedules, and room/teacher changes.
- **Fast editing** – Right-click or use the keyboard on the grid. Add classes inline without leaving the timetable. Every delete and edit can be undone with `Ctrl+Z`.
- **Tasks** – Due dates, priorities, estimates, subtasks, subtask progress, repeat, reminders, and planning into free time before the due date. Drag a task from the “Plan a task” strip onto the timetable, or open the task panel for free-slot suggestions.
- **Focus timer** – 25/5 and 50/10 presets plus custom presets. Link a task so focus minutes are recorded on it. Long breaks, skip, add five minutes, a warning when a class starts before a session ends, and a solid colour fill that grows as time passes.
- **Reminders** – Windows notifications before class show the subject, room, start time and what to bring. Global and per-subject lead time, quiet hours, mute for today, tray support, optional start on login, and no pile of old reminders after sleep or restart.
- **Motivation** – Calm lines on the Focus screen, with separate Focus / Break / Finished sets. Add, edit, turn off or delete lines, and choose how often they change.
- **Import and export** – PNG, PDF and print for the week; JSON backup; CSV class list; ICS calendar. Import from CSV, ICS, a pasted spreadsheet table or a Scaphe backup. Restore from automatic, manual and pre-restore backups.
- **Appearance** – Warm paper light theme and deep blue-grey dark theme. Frosted glass only on the sidebar, top bar, side panel, dialogs and menus (at most three blurred surfaces, blur 12px or less). Windows 11 Mica window background; Windows 10 uses a solid background. “Reduce transparency” and “Reduce motion” follow Windows or can be set in the app.

## Run and build

Requirements: Node.js 20+, Rust (stable), and the Tauri CLI (`cargo install tauri-cli` or the `@tauri-apps/cli` dev dependency).

```bash
npm install
npm run check      # Svelte + TypeScript checks
npm test           # logic tests (timetable, reminders, planning, import)
npm run build      # web bundle
npm run tauri dev  # run the Windows desktop app
npm run tauri build
```

On Windows the reminder, tray, Mica, notification and autostart features work in the desktop app. `npm run dev` opens the same UI in a browser with local storage as a preview; reminders and notifications do not fire there.

## Data and backups

- The SQLite database and backup files live in the app data folder for `com.scaphe.study` (under `%APPDATA%`).
- One automatic backup is made on the first change each day; the 21 newest automatic backups are kept.
- Manual backups and a safety backup before every restore are kept too.
- Backup, export and import are in **Settings → Preferences** and the timetable **Export** menu.

## Shortcuts

| Keys | Action |
| --- | --- |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `Ctrl+S` | Save now |
| `Ctrl+P` | Print the current week |
| `Ctrl+Shift+Space` | Quick add task from any app (global hotkey) |
| Arrow keys | Move the active cell in the timetable |
| `Enter` | Open selected class, or add a class on an empty cell |
| `Shift+click` | Extend the selection |
| `Ctrl+C` / `Ctrl+V` / `Ctrl+D` | Copy / paste / duplicate +1 week |
| `Delete` | Delete selected classes |
| `Esc` | Close panel, menu or dialog, or clear selection |
| `Space` | Start or pause the focus timer on the Focus screen |

## Project layout

- `src/lib/state.svelte.ts` – central store, undo/redo, autosave, reminders sync, timer.
- `src/lib/timetable.ts` – pure timetable, stats, planning, reminders and search logic.
- `src/lib/io.ts` – PNG/PDF/print, JSON/CSV/ICS export, CSV/ICS/paste-table import.
- `src/lib/components/` – views and dialogs.
- `src-tauri/src/lib.rs` – SQLite storage, backups, native reminder thread, tray, Mica, system preferences.
- `src/lib/timetable.test.ts`, `src/lib/io.test.ts` – Vitest tests.

Fonts for PDF export: Noto Sans (regular and semibold), licensed under the SIL Open Font License; see `src/lib/assets/OFL.txt`.
