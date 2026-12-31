# Scaphe

Scaphe is an offline study planner for Windows. It keeps your timetable, homework, focus timer and reminders on your own PC. No account, no sign-in, no internet connection is needed.

Built with Tauri 2 (Rust) and Svelte 5 + TypeScript. Data is stored in a local SQLite file.

## What it does

- **Timetable** – Week, day, 2-week and month views. Edit a class for only this date, from this date on, or every week. Supports overlapping edits, undo/redo, copy/paste, drag and resize, multi-select, a paint mode for filling many cells, terms, Week A / Week B, bell schedules for each weekday or date, holidays, exams, and room/teacher changes.
- **Fast editing** – Right-click or use the keyboard on the grid. Add classes inline without leaving the timetable. Every delete and edit can be undone with `Ctrl+Z`.
- **Tasks** – Due dates, priorities, estimates, subtasks, subtask progress, repeat, reminders, and free slots before the due date. Drag a task card onto a free cell in Week view, or open a task to see free-slot suggestions.
- **Focus timer** – 25/5 and 50/10 presets plus custom presets. Link a task so focus minutes are recorded on it. Long breaks, skip, add five minutes, a warning when a class starts before a session ends, and an option to end early before class.
- **Motivation** – Calm lines on the Focus screen, with separate Focus / Break / Finished sets in the editor. Add, edit, turn off or delete lines. A line shows only while a Focus session runs: it fades in for 5 seconds, stays for 1 minute, fades out for 5 seconds, rests for 5 seconds, then the next line comes. With Reduce motion on, the line stays still.
- **Reminders** – Windows notifications before class show the subject, room, start time and what to bring. Global and per-subject lead time, quiet hours, mute for today, a test notification, and reminders are skipped after sleep or restart.
- **Import and export** – PNG, PDF and print for the week; JSON backup; CSV class list; ICS calendar. Import from CSV, ICS, a pasted spreadsheet table or a Scaphe backup. Restore from automatic, manual and pre-restore backups.
- **AI import** – Paste timetable text or add a photo or screenshot. An OpenAI-compatible provider reads it, and you check the days, periods, subjects and lessons before import. The API key is stored in Windows Credential Manager. Nothing is sent until you use it. Set the provider in **Settings → AI import**.
- **Appearance** – Warm paper light theme and deep blue-grey dark theme. Accent hue, timetable density, default timetable view and **Start on** (Timetable, Today, Tasks or Focus). A cold start always opens the Start on page and never Settings. The window always uses a solid background. “Reduce motion” follows Windows or can be set in the app.
- **Help tips** – Small `?` icons show short tips for settings that are not obvious. Most settings and headers have no icon.

Settings are grouped as **School** (Terms & bells, Subjects, Exams & holidays) and **App** (Appearance, Reminders, Focus, General, Background & Performance, AI import, Data).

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

On Windows the reminder, tray, notification and autostart features work in the desktop app. `npm run dev` opens the same UI in a browser with local storage as a preview; reminders, notifications and AI import do not work there.

## Data and backups

- The SQLite database and backup files live in the app data folder for `com.scaphe.study` (under `%APPDATA%`).
- One automatic backup is made on the first change each day; the 21 newest automatic backups are kept.
- Manual backups and a safety backup before every restore are kept too.
- Backups, imports and exports are in **Settings → Data**. The timetable **•••** menu also has Export (PNG, PDF, print, JSON backup, CSV class list, ICS calendar) and Import or paste table.
- **Settings → Data → Danger Zone** has **Reset everything**. Press the button, type `DELETE` in the field, then press the button again. It removes all current classes, subjects, tasks, focus sessions, settings and the saved AI key, and Scaphe opens the setup wizard again. It keeps a backup of the old data first. Backups are not deleted.

## Project layout

- `src/lib/state.svelte.ts` – central store, undo/redo, autosave, reminders sync, timer.
- `src/lib/timetable.ts` – pure timetable, stats, planning, reminders and search logic.
- `src/lib/io.ts` – PNG/PDF/print, JSON/CSV/ICS export, CSV/ICS/paste-table import.
- `src/lib/ai-import.ts` – rules for reading AI timetable results and building the preview.
- `src/lib/timetable-import.ts` – timetable import helpers.
- `src/lib/components/` – views and dialogs.
- `src-tauri/src/lib.rs` – SQLite storage, backups, native reminder thread, tray, window background, system preferences.
- `src/lib/*.test.ts` – Vitest tests for timetable, reminders, planning, import, AI import and state.

Fonts for PDF export: Noto Sans (regular and semibold), licensed under the SIL Open Font License; see `src/lib/assets/OFL.txt`.
