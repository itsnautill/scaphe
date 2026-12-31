mod ai;
mod clipboard;
mod reminders;

use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Condvar, Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chrono::{Local, TimeZone};
use reminders::{build_reminder_plan, ReminderItem};
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent, State, WebviewWindow, WebviewWindowBuilder,
    WindowEvent, Wry,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::NotificationExt;

const REMINDER_GRACE_MS: i64 = 120_000;
const AUTO_BACKUPS_TO_KEEP: i64 = 21;
const CLOSE_TO_TRAY_FALLBACK_MS: u64 = 1500;
const DEFAULT_IDLE_TIMEOUT_MIN: i64 = 5;

/// Min is 0 for "Never", otherwise one of the options offered in Settings.
fn normalize_idle_timeout(minutes: i64) -> i64 {
    match minutes {
        0 | 1 | 2 | 5 | 10 | 15 => minutes,
        _ => DEFAULT_IDLE_TIMEOUT_MIN,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WindowPhase {
    /// No main window / WebView exists.
    Absent,
    /// The main window is visible and usable.
    Visible,
    /// The window is hidden in the tray while its WebView is still alive.
    Hidden,
}

/// Rust-owned WebView lifetime. All fields are guarded by `RuntimeInner::lifecycle`.
#[derive(Debug)]
struct Lifecycle {
    phase: WindowPhase,
    /// 0 means never destroy while hidden, otherwise 1/2/5/10/15 minutes.
    idle_timeout_min: i64,
    /// Wall-clock time (ms) at which the hidden WebView should be destroyed.
    idle_deadline: Option<i64>,
    /// Deadline for which a destroy task was already queued on the main thread.
    destroy_queued_for: Option<i64>,
}

impl Lifecycle {
    fn new(idle_timeout_min: i64) -> Self {
        Self {
            phase: WindowPhase::Absent,
            idle_timeout_min: normalize_idle_timeout(idle_timeout_min),
            idle_deadline: None,
            destroy_queued_for: None,
        }
    }

    fn set_timeout(&mut self, minutes: i64, now: i64) {
        let minutes = normalize_idle_timeout(minutes);
        if self.idle_timeout_min == minutes {
            return;
        }
        self.idle_timeout_min = minutes;
        if self.phase == WindowPhase::Hidden {
            self.schedule(now);
        }
    }

    fn schedule(&mut self, now: i64) {
        self.destroy_queued_for = None;
        self.idle_deadline = if self.idle_timeout_min > 0 {
            Some(now + self.idle_timeout_min * 60_000)
        } else {
            None
        };
    }

    fn hide(&mut self, now: i64) {
        self.phase = WindowPhase::Hidden;
        self.schedule(now);
    }

    fn show(&mut self) {
        self.phase = WindowPhase::Visible;
        self.idle_deadline = None;
        self.destroy_queued_for = None;
    }

    fn absent(&mut self) {
        self.phase = WindowPhase::Absent;
        self.idle_deadline = None;
        self.destroy_queued_for = None;
    }

    fn cancel_queued(&mut self, deadline: i64) {
        if self.destroy_queued_for == Some(deadline) {
            self.destroy_queued_for = None;
        }
    }

    /// Deadline that is due and has not been queued on the main thread yet.
    fn due_destroy(&self, now: i64) -> Option<i64> {
        if self.phase != WindowPhase::Hidden {
            return None;
        }
        let deadline = self.idle_deadline?;
        if now < deadline || self.destroy_queued_for == Some(deadline) {
            return None;
        }
        Some(deadline)
    }

    fn mark_queued(&mut self, deadline: i64) {
        self.destroy_queued_for = Some(deadline);
    }

    /// Runs on the main thread. Returns true when the WebView should be destroyed.
    fn take_due_destroy(&mut self, deadline: i64, now: i64) -> bool {
        if self.phase == WindowPhase::Hidden
            && self.idle_deadline == Some(deadline)
            && now >= deadline
        {
            self.phase = WindowPhase::Absent;
            self.idle_deadline = None;
            self.destroy_queued_for = None;
            true
        } else {
            if self.destroy_queued_for == Some(deadline) {
                self.destroy_queued_for = None;
            }
            false
        }
    }

    fn remaining_ms(&self, now: i64) -> Option<i64> {
        if self.phase != WindowPhase::Hidden {
            return None;
        }
        self.idle_deadline.map(|deadline| (deadline - now).max(0))
    }
}

#[derive(Clone)]
struct Backend {
    db_path: PathBuf,
    write_lock: Arc<Mutex<()>>,
}

/// Background runtime shared between the window, the tray and the worker thread.
///
/// Reminders, the focus timer, the tray menu and the global hotkey all work
/// while the main window does not exist.
#[derive(Clone)]
struct RuntimeCtl {
    inner: Arc<RuntimeInner>,
}

struct RuntimeInner {
    backend: Backend,
    keep_in_tray: AtomicBool,
    /// True once the live page has attached its event listeners.
    page_ready: AtomicBool,
    pending_quick_add: AtomicBool,
    /// Bumped after every write to the saved state so the worker reloads it.
    state_version: AtomicU64,
    wake_gen: AtomicU64,
    window_gen: AtomicU64,
    /// Unique token for the latest close-to-tray request waiting for the page flush.
    close_token: AtomicU64,
    pending_close: AtomicU64,
    /// Set when the user asks to restore while a destroy is already in flight.
    pending_show: AtomicBool,
    wake: (Mutex<()>, Condvar),
    /// Serialises window creation, hiding, restoring and destroying.
    gate: Mutex<()>,
    lifecycle: Mutex<Lifecycle>,
    wanted_hotkey: Mutex<Option<String>>,
    registered_hotkey: Mutex<Option<String>>,
}

impl RuntimeCtl {
    fn new(backend: Backend, keep_in_tray: bool, idle_timeout_min: i64) -> Self {
        Self {
            inner: Arc::new(RuntimeInner {
                backend,
                keep_in_tray: AtomicBool::new(keep_in_tray),
                page_ready: AtomicBool::new(false),
                pending_quick_add: AtomicBool::new(false),
                state_version: AtomicU64::new(0),
                wake_gen: AtomicU64::new(0),
                window_gen: AtomicU64::new(0),
                close_token: AtomicU64::new(0),
                pending_close: AtomicU64::new(0),
                pending_show: AtomicBool::new(false),
                wake: (Mutex::new(()), Condvar::new()),
                gate: Mutex::new(()),
                lifecycle: Mutex::new(Lifecycle::new(idle_timeout_min)),
                wanted_hotkey: Mutex::new(None),
                registered_hotkey: Mutex::new(None),
            }),
        }
    }

    /// Change the idle timeout and start a fresh countdown if the page is hidden.
    fn set_idle_timeout_minutes(&self, minutes: i64) {
        let changed = {
            let _gate = self.inner.gate.lock().unwrap_or_else(|e| e.into_inner());
            let mut lifecycle = self.inner.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
            let before = lifecycle.idle_timeout_min;
            lifecycle.set_timeout(minutes, now_ms());
            lifecycle.idle_timeout_min != before
        };
        if changed {
            self.wake();
        }
    }

    fn wake(&self) {
        let _guard = self
            .inner
            .wake
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        self.inner.wake_gen.fetch_add(1, Ordering::SeqCst);
        self.inner.wake.1.notify_all();
    }

    fn bump_state(&self) {
        self.inner.state_version.fetch_add(1, Ordering::SeqCst);
        self.wake();
    }

    /// Register or release the quick-add hotkey. Must run on the main thread.
    fn apply_hotkey(&self, app: &AppHandle, accel: &str) {
        let gs = app.global_shortcut();
        let mut registered = self
            .inner
            .registered_hotkey
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if registered.is_some() {
            if let Err(e) = gs.unregister_all() {
                eprintln!("Could not release the old global hotkey: {e}");
            }
            *registered = None;
        }
        if accel.is_empty() {
            return;
        }
        match gs.register(accel) {
            Ok(()) => *registered = Some(accel.to_string()),
            Err(e) => eprintln!("Global hotkey \"{accel}\" is not available: {e}"),
        }
    }
}

#[derive(Clone)]
struct TrayMenu {
    mute_item: MenuItem<Wry>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveResult {
    updated_at: String,
    backup_created: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BackupInfo {
    id: i64,
    created_at: String,
    day: String,
    kind: String,
    size: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SystemPreferences {
    dark: bool,
    transparency: bool,
    reduce_motion: bool,
    windows11: bool,
    build: String,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn now_iso() -> String {
    Local::now().format("%Y-%m-%dT%H:%M:%S%.3f%:z").to_string()
}

fn today_local() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

fn open_db(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_millis(4000))
        .map_err(|e| e.to_string())?;
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|e| e.to_string())?;
    conn.pragma_update(None, "synchronous", "NORMAL")
        .map_err(|e| e.to_string())?;
    Ok(conn)
}

fn init_db(path: &Path) -> Result<(), String> {
    let conn = open_db(path)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_state (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS backups (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at TEXT NOT NULL,
            day TEXT NOT NULL,
            kind TEXT NOT NULL,
            size INTEGER NOT NULL,
            json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_backups_kind_day ON backups(kind, day);",
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

impl Backend {
    fn load_state(&self) -> Result<Option<String>, String> {
        let conn = open_db(&self.db_path)?;
        let mut stmt = conn
            .prepare("SELECT json FROM app_state WHERE id = 1")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
        if let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let json: String = row.get(0).map_err(|e| e.to_string())?;
            Ok(Some(json))
        } else {
            Ok(None)
        }
    }

    fn save_state(&self, json: &str) -> Result<SaveResult, String> {
        let _guard = self.write_lock.lock().map_err(|_| "write lock poisoned")?;
        let conn = open_db(&self.db_path)?;
        let day = today_local();
        let ts = now_iso();
        // A page save can race with the worker advancing a finished phase. Run
        // the same idempotent catch-up on the incoming state so a stale timer
        // snapshot never rewinds a transition that already happened.
        let mut healed = String::new();
        let json = match serde_json::from_str::<Value>(json) {
            Ok(mut value) => {
                let mut notes = Vec::new();
                if advance_timer_in_state(&mut value, now_ms(), &mut notes) {
                    healed = serde_json::to_string(&value).map_err(|e| e.to_string())?;
                    healed.as_str()
                } else {
                    json
                }
            }
            Err(_) => json,
        };
        let previous: Option<String> = conn
            .query_row("SELECT json FROM app_state WHERE id = 1", [], |r| r.get(0))
            .ok();
        let mut backup_created = false;

        if let Some(old) = previous.as_ref() {
            let already: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM backups WHERE kind = 'auto' AND day = ?1",
                    params![day],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            if already == 0 {
                conn.execute(
                    "INSERT INTO backups (created_at, day, kind, size, json) VALUES (?1, ?2, 'auto', ?3, ?4)",
                    params![ts, day, old.len() as i64, old],
                )
                .map_err(|e| e.to_string())?;
                backup_created = true;
                conn.execute(
                    "DELETE FROM backups WHERE kind = 'auto' AND id NOT IN (
                        SELECT id FROM backups WHERE kind = 'auto' ORDER BY id DESC LIMIT ?1
                    )",
                    params![AUTO_BACKUPS_TO_KEEP],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        conn.execute(
            "INSERT INTO app_state (id, json, updated_at) VALUES (1, ?1, ?2)
             ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at",
            params![json, ts],
        )
        .map_err(|e| e.to_string())?;
        Ok(SaveResult {
            updated_at: ts,
            backup_created,
        })
    }

    fn create_backup(&self, kind: &str) -> Result<BackupInfo, String> {
        let _guard = self.write_lock.lock().map_err(|_| "write lock poisoned")?;
        let conn = open_db(&self.db_path)?;
        let json: String = conn
            .query_row("SELECT json FROM app_state WHERE id = 1", [], |r| r.get(0))
            .map_err(|_| "There is no saved timetable to back up yet.".to_string())?;
        let ts = now_iso();
        let day = today_local();
        conn.execute(
            "INSERT INTO backups (created_at, day, kind, size, json) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![ts, day, kind, json.len() as i64, json],
        )
        .map_err(|e| e.to_string())?;
        Ok(BackupInfo {
            id: conn.last_insert_rowid(),
            created_at: ts,
            day,
            kind: kind.to_string(),
            size: json.len() as i64,
        })
    }

    fn list_backups(&self) -> Result<Vec<BackupInfo>, String> {
        let conn = open_db(&self.db_path)?;
        let mut stmt = conn
            .prepare("SELECT id, created_at, day, kind, size FROM backups ORDER BY id DESC LIMIT 80")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(BackupInfo {
                    id: r.get(0)?,
                    created_at: r.get(1)?,
                    day: r.get(2)?,
                    kind: r.get(3)?,
                    size: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    fn restore_backup(&self, id: i64) -> Result<String, String> {
        let _guard = self.write_lock.lock().map_err(|_| "write lock poisoned")?;
        let conn = open_db(&self.db_path)?;
        let backup: String = conn
            .query_row("SELECT json FROM backups WHERE id = ?1", params![id], |r| r.get(0))
            .map_err(|_| "That backup no longer exists.".to_string())?;
        let ts = now_iso();
        let day = today_local();
        if let Ok(current) = conn.query_row::<String, _, _>(
            "SELECT json FROM app_state WHERE id = 1",
            [],
            |r| r.get(0),
        ) {
            conn.execute(
                "INSERT INTO backups (created_at, day, kind, size, json) VALUES (?1, ?2, 'before-restore', ?3, ?4)",
                params![ts, day, current.len() as i64, current],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "INSERT INTO app_state (id, json, updated_at) VALUES (1, ?1, ?2)
             ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at",
            params![backup, ts],
        )
        .map_err(|e| e.to_string())?;
        Ok(backup)
    }

    /// Toggle "mute reminders for today" in the saved state.
    fn toggle_muted_today(&self) -> Result<bool, String> {
        let _guard = self.write_lock.lock().map_err(|_| "write lock poisoned")?;
        let conn = open_db(&self.db_path)?;
        let json: Option<String> = conn
            .query_row("SELECT json FROM app_state WHERE id = 1", [], |r| r.get(0))
            .ok();
        let Some(json) = json else {
            return Ok(true);
        };
        let mut value: Value = serde_json::from_str(&json).map_err(|e| e.to_string())?;
        let today = today_local();
        let muted = value.get("mutedDate").and_then(|v| v.as_str()) == Some(today.as_str());
        let now_muted = !muted;
        value["mutedDate"] = if now_muted { json!(today) } else { Value::Null };
        let out = serde_json::to_string(&value).map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE app_state SET json = ?1, updated_at = ?2 WHERE id = 1",
            params![out, now_iso()],
        )
        .map_err(|e| e.to_string())?;
        Ok(now_muted)
    }

    /// Advance the focus timer in the saved state while no window exists.
    /// Returns notification texts, the next deadline (ms) and whether the state changed.
    fn advance_timer(&self, now: i64) -> Result<(Vec<(String, String)>, Option<i64>, bool), String> {
        let _guard = self.write_lock.lock().map_err(|_| "write lock poisoned")?;
        let conn = open_db(&self.db_path)?;
        let json: Option<String> = conn
            .query_row("SELECT json FROM app_state WHERE id = 1", [], |r| r.get(0))
            .ok();
        let Some(json) = json else {
            return Ok((Vec::new(), None, false));
        };
        let mut value: Value = serde_json::from_str(&json).map_err(|e| e.to_string())?;
        let mut notes: Vec<(String, String)> = Vec::new();
        let changed = advance_timer_in_state(&mut value, now, &mut notes);
        let next = {
            let t = &value["timer"];
            if t["status"].as_str() == Some("running") {
                t["endsAt"].as_i64()
            } else {
                None
            }
        };
        if changed {
            let out = serde_json::to_string(&value).map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE app_state SET json = ?1, updated_at = ?2 WHERE id = 1",
                params![out, now_iso()],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok((notes, next, changed))
    }
}

fn ms_to_local_date(ms: i64) -> String {
    Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_else(today_local)
}

/// Same rules as the page timer: move through phases using absolute end times.
fn advance_timer_in_state(value: &mut Value, now: i64, notes: &mut Vec<(String, String)>) -> bool {
    let mut changed = false;
    let mut guard = 0;
    loop {
        if guard >= 6 {
            break;
        }
        let (status, ends_at, phase) = {
            let t = &value["timer"];
            (
                t["status"].as_str().unwrap_or("idle").to_string(),
                t["endsAt"].as_i64(),
                t["phase"].as_str().unwrap_or("focus").to_string(),
            )
        };
        if status != "running" {
            break;
        }
        let Some(end) = ends_at else {
            break;
        };
        if now < end {
            break;
        }
        guard += 1;
        changed = true;

        let preset = {
            let pid = value["timer"]["presetId"].as_str().unwrap_or("");
            value["timerPresets"]
                .as_array()
                .and_then(|list| list.iter().find(|p| p["id"].as_str() == Some(pid)).cloned())
                .unwrap_or_else(|| json!({ "focusMin": 25, "breakMin": 5, "longBreakMin": 15, "longBreakEvery": 4 }))
        };

        if phase == "focus" {
            let duration_sec = value["timer"]["durationSec"].as_i64().unwrap_or(0).max(0);
            let break_min = preset["breakMin"].as_i64().unwrap_or(5).max(1);
            let long_min = preset["longBreakMin"].as_i64().unwrap_or(15).max(1);
            let long_every = preset["longBreakEvery"].as_i64().unwrap_or(4).max(1);
            let task_id = value["timer"]["taskId"].as_str().map(|s| s.to_string());
            let session_id = format!("session_{:x}", end);
            // Advancing is idempotent: a stale page save can overwrite the DB with
            // the pre-transition timer, so use the phase end time to recognise a
            // session that was already accounted for.
            let already_accounted = value["sessions"]
                .as_array()
                .map(|list| list.iter().any(|s| s["id"].as_str() == Some(session_id.as_str())))
                .unwrap_or(false);

            if duration_sec > 0 && !already_accounted {
                if let Some(tid) = task_id.as_deref() {
                    let mut session = None;
                    if let Some(tasks) = value["tasks"].as_array_mut() {
                        if let Some(task) = tasks.iter_mut().find(|t| t["id"].as_str() == Some(tid)) {
                            let mins = ((duration_sec as f64 / 60.0) * 10.0).round() / 10.0;
                            let spent = task["spentMinutes"].as_f64().unwrap_or(0.0);
                            task["spentMinutes"] = json!(((spent + mins) * 10.0).round() / 10.0);
                            let subject_id = task["subjectId"].as_str().unwrap_or("").to_string();
                            session = Some(json!({
                                "id": session_id.clone(),
                                "date": ms_to_local_date(end),
                                "minutes": mins,
                                "subjectId": subject_id,
                                "taskId": tid
                            }));
                        }
                    }
                    if let (Some(sess), Some(sessions)) = (session, value["sessions"].as_array_mut()) {
                        sessions.push(sess);
                        if sessions.len() > 600 {
                            let cut = sessions.len() - 600;
                            sessions.drain(0..cut);
                        }
                    }
                }
            }

            let round = (value["timer"]["round"].as_i64().unwrap_or(0) + 1).min(99);
            let long = round >= long_every;
            let sec = if long { long_min * 60 } else { break_min * 60 };
            {
                let t = value["timer"].as_object_mut().unwrap();
                t.insert("round".into(), json!(round));
                t.insert("lastFinishedAt".into(), json!(end));
                t.insert("phase".into(), json!(if long { "longBreak" } else { "break" }));
                t.insert("durationSec".into(), json!(sec));
                t.insert("remainingSec".into(), json!(sec));
                t.insert("status".into(), json!("running"));
                t.insert("endsAt".into(), json!(end + sec * 1000));
            }
            notes.push((
                "Focus session done".to_string(),
                format!("Break starts now ({} min). Take a rest.", sec / 60),
            ));
        } else {
            let long_break = phase == "longBreak";
            let focus_sec = preset["focusMin"].as_i64().unwrap_or(25).max(1) * 60;
            {
                let t = value["timer"].as_object_mut().unwrap();
                if long_break {
                    t.insert("round".into(), json!(0));
                }
                t.insert("phase".into(), json!("focus"));
                t.insert("durationSec".into(), json!(focus_sec));
                t.insert("remainingSec".into(), json!(focus_sec));
                t.insert("status".into(), json!("idle"));
                t.insert("endsAt".into(), Value::Null);
            }
            notes.push((
                "Break is over".to_string(),
                "Ready for the next focus session.".to_string(),
            ));
        }
    }
    changed
}

#[tauri::command]
async fn load_state(backend: State<'_, Backend>) -> Result<Option<String>, String> {
    let backend = backend.inner().clone();
    tauri::async_runtime::spawn_blocking(move || backend.load_state())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn save_state(
    rt: State<'_, RuntimeCtl>,
    backend: State<'_, Backend>,
    json: String,
) -> Result<SaveResult, String> {
    let backend = backend.inner().clone();
    let rt = rt.inner().clone();
    let result = tauri::async_runtime::spawn_blocking(move || backend.save_state(&json))
        .await
        .map_err(|e| e.to_string())?;
    if result.is_ok() {
        rt.bump_state();
    }
    result
}

#[tauri::command]
async fn list_backups(backend: State<'_, Backend>) -> Result<Vec<BackupInfo>, String> {
    let backend = backend.inner().clone();
    tauri::async_runtime::spawn_blocking(move || backend.list_backups())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn create_backup(backend: State<'_, Backend>, kind: Option<String>) -> Result<BackupInfo, String> {
    let backend = backend.inner().clone();
    let kind = kind.unwrap_or_else(|| "manual".to_string());
    tauri::async_runtime::spawn_blocking(move || backend.create_backup(&kind))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn restore_backup(
    rt: State<'_, RuntimeCtl>,
    backend: State<'_, Backend>,
    id: i64,
) -> Result<String, String> {
    let backend = backend.inner().clone();
    let rt = rt.inner().clone();
    let result = tauri::async_runtime::spawn_blocking(move || backend.restore_backup(id))
        .await
        .map_err(|e| e.to_string())?;
    if result.is_ok() {
        rt.bump_state();
    }
    result
}

#[tauri::command]
fn take_pending_quick_add(rt: State<'_, RuntimeCtl>) -> bool {
    rt.inner.page_ready.store(true, Ordering::SeqCst);
    rt.inner.pending_quick_add.swap(false, Ordering::SeqCst)
}

/// Advance the Rust-owned focus timer up to now and return the saved state.
/// Called by the page after the timer deadline passes, on visibility/focus
/// changes and when a hidden WebView is restored.
#[tauri::command]
async fn sync_timer(app: AppHandle, rt: State<'_, RuntimeCtl>) -> Result<Option<String>, String> {
    let rt = rt.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (notes, changed) = match rt.inner.backend.advance_timer(now_ms()) {
            Ok((notes, _next, changed)) => (notes, changed),
            Err(e) => return Err(e),
        };
        for (title, body) in notes {
            show_notification(&app, &title, &body);
        }
        if changed {
            rt.inner.state_version.fetch_add(1, Ordering::SeqCst);
            rt.wake();
        }
        rt.inner.backend.load_state()
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Called by the page after it finished flushing its pending save. Hides the
/// window to the tray but keeps the WebView alive until the idle countdown
/// expires, so reopening is instant while it is still warm.
#[tauri::command]
fn hide_to_tray(app: AppHandle, rt: State<'_, RuntimeCtl>) -> Result<(), String> {
    let rt = rt.inner().clone();
    let token = rt.inner.pending_close.load(Ordering::SeqCst);
    if token == 0 {
        // A restore request arrived while the page was flushing; stay visible.
        return Ok(());
    }
    hide_main_to_tray_on_main(&app, &rt, token)
}

#[tauri::command]
fn set_webview_idle_timeout(rt: State<'_, RuntimeCtl>, minutes: i64) {
    rt.inner().set_idle_timeout_minutes(minutes);
}

#[tauri::command]
fn ai_key_status() -> bool {
    ai::has_key()
}

#[tauri::command]
fn ai_save_key(key: String) -> Result<(), ai::AiError> {
    ai::save_key(&key)
}

#[tauri::command]
fn ai_clear_key() -> Result<(), ai::AiError> {
    ai::clear_key()
}

#[tauri::command]
async fn ai_test_connection(base_url: String, model: String) -> Result<(), ai::AiError> {
    tauri::async_runtime::spawn_blocking(move || ai::test_connection(&base_url, &model))
        .await
        .map_err(|_| ai::AiError::new("server", "The test could not run. Try again."))?
}

#[tauri::command]
async fn ai_import_timetable(
    base_url: String,
    model: String,
    text: Option<String>,
    image_base64: Option<String>,
    image_mime: Option<String>,
) -> Result<String, ai::AiError> {
    tauri::async_runtime::spawn_blocking(move || {
        ai::import_timetable(
            &base_url,
            &model,
            text.as_deref(),
            image_base64.as_deref(),
            image_mime.as_deref(),
        )
    })
    .await
    .map_err(|_| ai::AiError::new("server", "The import could not run. Try again."))?
}

#[tauri::command]
fn clipboard_read_text() -> Result<String, String> {
    clipboard::read()
}

#[tauri::command]
fn clipboard_write_text(text: String) -> Result<(), String> {
    clipboard::write(&text)
}

#[tauri::command]
fn test_notification(app: AppHandle) -> Result<(), String> {
    app.notification()
        .builder()
        .title("Scaphe reminders are on")
        .body("This is how a class reminder will look.")
        .show()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    fs::write(&path, contents).map_err(|e| e.to_string())
}

#[tauri::command]
fn write_binary_file(path: String, base64: String) -> Result<(), String> {
    let bytes = B64.decode(base64.as_bytes()).map_err(|e| e.to_string())?;
    fs::write(&path, bytes).map_err(|e| e.to_string())
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// Read Flip's conventional board location without ever writing to it.
/// Missing APPDATA or a missing board asks the frontend to open a file picker.
fn read_flip_board_at(app_data: Option<PathBuf>) -> Result<Option<String>, String> {
    let Some(app_data) = app_data else {
        return Ok(None);
    };
    let path = app_data.join("FlipData").join("board.json");
    match fs::read_to_string(path) {
        Ok(contents) => Ok(Some(contents)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("Could not read Flip's board.json file.".to_string()),
    }
}

#[tauri::command]
fn read_flip_board() -> Result<Option<String>, String> {
    read_flip_board_at(std::env::var_os("APPDATA").map(PathBuf::from))
}

#[tauri::command]
fn set_keep_in_tray(rt: State<'_, RuntimeCtl>, keep: bool) {
    rt.inner.keep_in_tray.store(keep, Ordering::SeqCst);
}

#[cfg(target_os = "windows")]
fn windows_build_number() -> u32 {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;
    RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion")
        .and_then(|k| k.get_value::<String, _>("CurrentBuildNumber"))
        .ok()
        .and_then(|s| s.trim().parse::<u32>().ok())
        .unwrap_or(0)
}

#[cfg(not(target_os = "windows"))]
fn windows_build_number() -> u32 {
    0
}

#[allow(dead_code)]
fn is_windows11() -> bool {
    windows_build_number() >= 22000
}

#[cfg(target_os = "windows")]
fn read_personalize_u32(name: &str, fallback: u32) -> u32 {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize")
        .and_then(|k| k.get_value::<u32, _>(name))
        .unwrap_or(fallback)
}

#[cfg(target_os = "windows")]
#[link(name = "user32")]
unsafe extern "system" {
    fn SystemParametersInfoW(
        uiaction: u32,
        uiparam: u32,
        pvparam: *mut core::ffi::c_void,
        fwinini: u32,
    ) -> i32;
}

#[tauri::command]
fn get_system_preferences() -> SystemPreferences {
    let build = windows_build_number();
    #[cfg(target_os = "windows")]
    {
        let dark = read_personalize_u32("AppsUseLightTheme", 1) == 0;
        let transparency = read_personalize_u32("EnableTransparency", 1) != 0;
        let mut animations: i32 = 1;
        let ok = unsafe {
            SystemParametersInfoW(
                0x1042, // SPI_GETCLIENTAREAANIMATION
                0,
                &mut animations as *mut i32 as *mut core::ffi::c_void,
                0,
            )
        };
        let reduce_motion = ok != 0 && animations == 0;
        SystemPreferences {
            dark,
            transparency,
            reduce_motion,
            windows11: build >= 22000,
            build: build.to_string(),
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = build;
        SystemPreferences {
            dark: false,
            transparency: true,
            reduce_motion: false,
            windows11: false,
            build: String::new(),
        }
    }
}

fn apply_window_effect(window: &tauri::WebviewWindow, _dark: bool, _reduce_transparency: bool) -> String {
    // The flat design uses an opaque window. Clear any old Mica effect and keep it off,
    // so DWM does not composite and blur the window behind the webview.
    #[cfg(target_os = "windows")]
    {
        let _ = window_vibrancy::clear_mica(window);
    }
    let _ = window;
    "solid".to_string()
}

#[tauri::command]
fn set_window_theme(
    window: tauri::WebviewWindow,
    dark: bool,
    reduce_transparency: bool,
) -> String {
    apply_window_effect(&window, dark, reduce_transparency)
}

fn show_notification(app: &AppHandle, title: &str, body: &str) {
    let _ = app
        .notification()
        .builder()
        .title(title)
        .body(body)
        .show();
}

fn focus_window(win: &WebviewWindow) {
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
}

/// Hide the live window in the tray and (re)start the idle countdown.
/// `token` identifies the close request; if a restore cancelled it meanwhile,
/// the hide is skipped. Must run on the main thread.
fn hide_main_to_tray_on_main(app: &AppHandle, rt: &RuntimeCtl, token: u64) -> Result<(), String> {
    let gate = rt.inner.gate.lock().unwrap_or_else(|e| e.into_inner());
    if rt
        .inner
        .pending_close
        .compare_exchange(token, 0, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(());
    }
    let Some(win) = app.get_webview_window("main") else {
        rt.inner.lifecycle.lock().unwrap_or_else(|e| e.into_inner()).absent();
        drop(gate);
        rt.wake();
        return Ok(());
    };
    win.hide().map_err(|e| e.to_string())?;
    {
        let mut lifecycle = rt.inner.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        lifecycle.hide(now_ms());
    }
    drop(gate);
    rt.wake();
    Ok(())
}

/// Restore an existing window, cancelling any pending idle destruction and any
/// close-to-tray flush that has not hidden it yet. Must run on the main thread.
fn activate_main_on_main(rt: &RuntimeCtl, win: &WebviewWindow) {
    {
        let _gate = rt.inner.gate.lock().unwrap_or_else(|e| e.into_inner());
        rt.inner.pending_close.store(0, Ordering::SeqCst);
        rt.inner.pending_show.store(false, Ordering::SeqCst);
        let mut lifecycle = rt.inner.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        lifecycle.show();
    }
    focus_window(win);
    rt.wake();
    if rt.inner.page_ready.load(Ordering::SeqCst) {
        let _ = win.emit("window-restored", ());
    }
}

/// Destroy the hidden WebView once its idle deadline has passed. Queued on the
/// main thread so a restore message that was sent earlier is handled first.
fn schedule_idle_destroy(app: &AppHandle, deadline: i64) {
    let rt = app.state::<RuntimeCtl>().inner().clone();
    {
        let mut lifecycle = rt.inner.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        if lifecycle.due_destroy(now_ms()) != Some(deadline) {
            return;
        }
        lifecycle.mark_queued(deadline);
    }
    let handle = app.clone();
    let queued = app.run_on_main_thread(move || {
        let rt = handle.state::<RuntimeCtl>().inner().clone();
        let gate = rt.inner.gate.lock().unwrap_or_else(|e| e.into_inner());
        let should_destroy = {
            let mut lifecycle = rt.inner.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
            lifecycle.take_due_destroy(deadline, now_ms())
        };
        if should_destroy {
            rt.inner.page_ready.store(false, Ordering::SeqCst);
            rt.inner.window_gen.fetch_add(1, Ordering::SeqCst);
            if let Some(win) = handle.get_webview_window("main") {
                if let Err(e) = win.destroy() {
                    eprintln!("Could not destroy the idle WebView window: {e}");
                }
            }
        }
        drop(gate);
        rt.wake();
    });
    if queued.is_err() {
        rt.inner
            .lifecycle
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .cancel_queued(deadline);
    }
}

/// Create the main window if it does not exist yet. Runs on the main thread.
/// Returns true when a new window was built.
fn ensure_main_window(app: &AppHandle) -> bool {
    if app.get_webview_window("main").is_some() {
        return false;
    }
    let rt = app.state::<RuntimeCtl>().inner().clone();
    let gate = rt.inner.gate.lock().unwrap_or_else(|e| e.into_inner());
    if app.get_webview_window("main").is_some() {
        return false;
    }
    {
        let mut lifecycle = rt.inner.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        lifecycle.absent();
    }
    rt.inner.page_ready.store(false, Ordering::SeqCst);
    rt.inner.pending_close.store(0, Ordering::SeqCst);

    // Catch up on the focus timer before the page loads its state.
    let now = now_ms();
    match rt.inner.backend.advance_timer(now) {
        Ok((notes, _next, changed)) => {
            for (title, body) in notes {
                show_notification(app, &title, &body);
            }
            if changed {
                rt.inner.state_version.fetch_add(1, Ordering::SeqCst);
            }
        }
        Err(e) => eprintln!("Could not advance the focus timer: {e}"),
    }

    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned();
    let Some(config) = config else {
        eprintln!("The main window is missing from tauri.conf.json");
        drop(gate);
        rt.wake();
        return false;
    };
    let built = WebviewWindowBuilder::from_config(app, &config).and_then(|builder| builder.build());
    match built {
        Ok(window) => {
            {
                let mut lifecycle = rt.inner.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
                lifecycle.show();
            }
            rt.inner.pending_show.store(false, Ordering::SeqCst);
            rt.inner.window_gen.fetch_add(1, Ordering::SeqCst);
            let _ = window.set_focus();
            drop(gate);
            rt.wake();
            true
        }
        Err(e) => {
            eprintln!("Could not create the main window: {e}");
            rt.inner.lifecycle.lock().unwrap_or_else(|e| e.into_inner()).absent();
            drop(gate);
            rt.wake();
            false
        }
    }
}

fn show_main_on_main(app: &AppHandle) {
    let rt = app.state::<RuntimeCtl>().inner().clone();
    if let Some(win) = app.get_webview_window("main") {
        let phase = rt
            .inner
            .lifecycle
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .phase;
        if phase != WindowPhase::Absent {
            activate_main_on_main(&rt, &win);
            return;
        }
        // The idle destroy for this window is already in flight. Reopen as
        // soon as Tauri reports the window gone instead of dropping the click.
        rt.inner.pending_show.store(true, Ordering::SeqCst);
        return;
    }
    if ensure_main_window(app) {
        if let Some(win) = app.get_webview_window("main") {
            focus_window(&win);
        }
    }
}

fn show_main(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || show_main_on_main(&handle));
}

fn request_quick_add_on_main(app: &AppHandle) {
    let rt = app.state::<RuntimeCtl>().inner().clone();
    if let Some(win) = app.get_webview_window("main") {
        let phase = rt
            .inner
            .lifecycle
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .phase;
        if phase != WindowPhase::Absent {
            activate_main_on_main(&rt, &win);
            if rt.inner.page_ready.load(Ordering::SeqCst) {
                rt.inner.pending_quick_add.store(false, Ordering::SeqCst);
                let _ = win.emit("tray-quick-add", ());
            } else {
                rt.inner.pending_quick_add.store(true, Ordering::SeqCst);
            }
            return;
        }
        // Destroy in flight: reopen and run quick add once the new page is ready.
        rt.inner.pending_quick_add.store(true, Ordering::SeqCst);
        rt.inner.pending_show.store(true, Ordering::SeqCst);
        return;
    }
    rt.inner.pending_quick_add.store(true, Ordering::SeqCst);
    if ensure_main_window(app) {
        if let Some(win) = app.get_webview_window("main") {
            focus_window(&win);
        }
    }
}

fn request_quick_add(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || request_quick_add_on_main(&handle));
}

fn update_tray_mute_label(app: &AppHandle, muted: bool) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(tray) = handle.try_state::<TrayMenu>() {
            let label = if muted {
                "Unmute reminders for today"
            } else {
                "Mute reminders for today"
            };
            let _ = tray.mute_item.set_text(label);
        }
    });
}

/// Toggle reminders for today in the saved state. Works with or without a window.
fn toggle_mute_today(app: &AppHandle) {
    let rt = app.state::<RuntimeCtl>().inner().clone();
    match rt.inner.backend.toggle_muted_today() {
        Ok(muted) => {
            rt.bump_state();
            update_tray_mute_label(app, muted);
            if let Some(win) = app.get_webview_window("main") {
                if rt.inner.page_ready.load(Ordering::SeqCst) {
                    let _ = win.emit("tray-muted", muted);
                }
            }
        }
        Err(e) => eprintln!("Could not change the reminder mute: {e}"),
    }
}

fn sync_hotkey_from_state(app: &AppHandle, rt: &RuntimeCtl, accel: &str) {
    let accel = accel.trim().to_string();
    {
        let mut wanted = rt
            .inner
            .wanted_hotkey
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if wanted.as_deref() == Some(accel.as_str()) {
            return;
        }
        *wanted = Some(accel.clone());
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let rt = handle.state::<RuntimeCtl>().inner().clone();
        rt.apply_hotkey(&handle, &accel);
    });
}

/// Worker thread: owns the focus timer clock, reminders, hotkey registration
/// and the idle WebView countdown. Runs for the whole lifetime of the app, with
/// or without a WebView.
fn spawn_runtime_thread(app: AppHandle, rt: RuntimeCtl) {
    std::thread::spawn(move || {
        let mut loaded = false;
        let mut seen_version = u64::MAX;
        let mut plan: Vec<ReminderItem> = Vec::new();
        let mut fired: HashSet<String> = HashSet::new();
        let mut timer_deadline: Option<i64> = None;

        loop {
            let wake_gen = rt.inner.wake_gen.load(Ordering::SeqCst);
            let now = now_ms();
            let mut reload = false;
            let mut timer_changed = false;

            // 1. Rust is the timer authority: advance the focus timer in the
            // saved state at every deadline, whether the WebView is visible,
            // hidden in the tray or destroyed. Absolute end times keep this
            // correct across sleep and long pauses.
            match rt.inner.backend.advance_timer(now) {
                Ok((notes, next, changed)) => {
                    timer_deadline = next;
                    for (title, body) in notes {
                        show_notification(&app, &title, &body);
                    }
                    if changed {
                        reload = true;
                        timer_changed = true;
                        rt.inner.state_version.fetch_add(1, Ordering::SeqCst);
                    }
                }
                Err(e) => eprintln!("Could not advance the focus timer: {e}"),
            }

            // 2. Rebuild the reminder plan whenever the saved state changed.
            let version = rt.inner.state_version.load(Ordering::SeqCst);
            if !loaded || reload || version != seen_version {
                match rt.inner.backend.load_state() {
                    Ok(Some(json)) => match serde_json::from_str::<Value>(&json) {
                        Ok(value) => {
                            let mut fresh = build_reminder_plan(&value, now, 7);
                            fresh.truncate(2000);
                            let keys: HashSet<&str> = fresh.iter().map(|i| i.key.as_str()).collect();
                            fired.retain(|k| keys.contains(k.as_str()));
                            if fired.len() > 4000 {
                                fired.clear();
                            }
                            plan = fresh;
                            let accel = value
                                .pointer("/settings/quickAddHotkey")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            sync_hotkey_from_state(&app, &rt, &accel);
                            let muted_today =
                                value.get("mutedDate").and_then(|v| v.as_str()) == Some(today_local().as_str());
                            update_tray_mute_label(&app, muted_today);
                            let timeout_min = value
                                .pointer("/settings/webViewIdleTimeoutMin")
                                .and_then(|v| v.as_i64())
                                .unwrap_or(DEFAULT_IDLE_TIMEOUT_MIN);
                            rt.set_idle_timeout_minutes(timeout_min);
                            loaded = true;
                            seen_version = version;
                        }
                        Err(e) => {
                            eprintln!("Could not read the saved state for reminders: {e}");
                            plan.clear();
                            loaded = true;
                            seen_version = version;
                        }
                    },
                    Ok(None) => {
                        plan.clear();
                        loaded = true;
                        seen_version = version;
                    }
                    Err(e) => eprintln!("Could not load the saved state for reminders: {e}"),
                }
            }

            // 3. Let the live page know the timer moved on so it can merge the
            // new phase without overwriting unsaved edits.
            if timer_changed {
                if let Some(win) = app.get_webview_window("main") {
                    if rt.inner.page_ready.load(Ordering::SeqCst) {
                        let _ = win.emit("timer-sync", ());
                    }
                }
            }

            // 4. Fire anything that is due right now.
            let due = reminders::take_due(&plan, &mut fired, now);
            for item in due {
                show_notification(&app, &item.title, &item.body);
            }

            // 5. Destroy the hidden WebView once its idle deadline has passed.
            let now = now_ms();
            let due_idle = {
                let lifecycle = rt.inner.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
                lifecycle.due_destroy(now)
            };
            if let Some(deadline) = due_idle {
                schedule_idle_destroy(&app, deadline);
            }

            // 6. Sleep until the next reminder, timer deadline, idle deadline
            // or explicit wake. No polling loop.
            let mut wait_ms: i64 = 60_000;
            for item in &plan {
                if !fired.contains(&item.key) && item.fire_at + REMINDER_GRACE_MS > now {
                    wait_ms = wait_ms.min((item.fire_at - now).max(0) + 5);
                }
            }
            if let Some(deadline) = timer_deadline {
                wait_ms = wait_ms.min((deadline - now).max(0) + 5);
            }
            let idle_remaining = {
                let lifecycle = rt.inner.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
                lifecycle.remaining_ms(now)
            };
            if let Some(remaining) = idle_remaining {
                wait_ms = wait_ms.min(remaining + 5);
            }
            let wait_ms = wait_ms.clamp(5, 60_000);
            let guard = rt.inner.wake.0.lock().unwrap_or_else(|e| e.into_inner());
            if rt.inner.wake_gen.load(Ordering::SeqCst) == wake_gen {
                let _ = rt
                    .inner
                    .wake
                    .1
                    .wait_timeout(guard, Duration::from_millis(wait_ms as u64));
            }
        }
    });
}

fn setup_tray(app: &AppHandle, muted_today: bool) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, "open", "Open Scaphe", true, None::<&str>)?;
    let quick_item = MenuItem::with_id(app, "quick-add", "Quick add task", true, None::<&str>)?;
    let mute_label = if muted_today {
        "Unmute reminders for today"
    } else {
        "Mute reminders for today"
    };
    let mute_item = MenuItem::with_id(
        app,
        "mute-today",
        mute_label,
        true,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Scaphe", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[&open_item, &quick_item, &mute_item, &separator, &quit_item],
    )?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("Scaphe — study planner")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "quick-add" => request_quick_add(app),
            "mute-today" => toggle_mute_today(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });

    // Tray icons need explicit small, crisp PNG layers. The window icon may be
    // 256px or larger; using it directly for the 16px tray makes Windows scale
    // it at the wrong resolution and look blurry.
    match tauri::image::Image::from_bytes(include_bytes!("../icons/scaphe-32.png")) {
        Ok(icon) => builder = builder.icon(icon),
        Err(e) => {
            eprintln!("Could not load the dedicated 32px tray icon: {e}");
            if let Some(icon) = app.default_window_icon() {
                builder = builder.icon(icon.clone());
            }
        }
    }
    builder.build(app)?;
    app.manage(TrayMenu { mute_item });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        request_quick_add(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join("scaphe.sqlite");
            init_db(&db_path).map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            let backend = Backend {
                db_path,
                write_lock: Arc::new(Mutex::new(())),
            };
            app.manage(backend.clone());

            let saved = backend
                .load_state()
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok());
            let keep = saved
                .as_ref()
                .and_then(|v| v.pointer("/settings/keepInTray"))
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let muted_today = saved
                .as_ref()
                .and_then(|v| v.get("mutedDate"))
                .and_then(|v| v.as_str())
                == Some(today_local().as_str());
            let idle_timeout = saved
                .as_ref()
                .and_then(|v| v.pointer("/settings/webViewIdleTimeoutMin"))
                .and_then(|v| v.as_i64())
                .unwrap_or(DEFAULT_IDLE_TIMEOUT_MIN);

            let hidden = std::env::args().any(|a| a == "--hidden");
            let rt = RuntimeCtl::new(backend, keep, idle_timeout);
            app.manage(rt.clone());
            setup_tray(app.handle(), muted_today)?;
            spawn_runtime_thread(app.handle().clone(), rt);

            if !hidden {
                ensure_main_window(app.handle());
                if let Some(win) = app.get_webview_window("main") {
                    focus_window(&win);
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            let app = window.app_handle();
            let rt = app.state::<RuntimeCtl>().inner().clone();
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    if rt.inner.keep_in_tray.load(Ordering::SeqCst) {
                        api.prevent_close();
                        let token = rt.inner.close_token.fetch_add(1, Ordering::SeqCst) + 1;
                        let close_gen = rt.inner.window_gen.load(Ordering::SeqCst);
                        rt.inner.pending_close.store(token, Ordering::SeqCst);
                        let _ = window.emit("close-to-tray-request", ());
                        // Fallback: if the page cannot flush and answer, still hide to tray.
                        let handle = app.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(CLOSE_TO_TRAY_FALLBACK_MS));
                            let rt = handle.state::<RuntimeCtl>().inner().clone();
                            if rt.inner.pending_close.load(Ordering::SeqCst) == token
                                && rt.inner.window_gen.load(Ordering::SeqCst) == close_gen
                            {
                                let main_handle = handle.clone();
                                let _ = handle.run_on_main_thread(move || {
                                    let rt = main_handle.state::<RuntimeCtl>().inner().clone();
                                    if rt.inner.window_gen.load(Ordering::SeqCst) == close_gen {
                                        if let Err(e) =
                                            hide_main_to_tray_on_main(&main_handle, &rt, token)
                                        {
                                            eprintln!("Could not hide the main window to the tray: {e}");
                                        }
                                    }
                                });
                            }
                        });
                    } else {
                        app.exit(0);
                    }
                }
                WindowEvent::Destroyed => {
                    // Keep Rust's lifecycle in sync if the window disappears for
                    // any reason (idle destruction, OS shutdown or an error).
                    let reopen = {
                        let _gate = rt.inner.gate.lock().unwrap_or_else(|e| e.into_inner());
                        rt.inner.lifecycle.lock().unwrap_or_else(|e| e.into_inner()).absent();
                        rt.inner.page_ready.store(false, Ordering::SeqCst);
                        rt.inner.pending_close.store(0, Ordering::SeqCst);
                        rt.inner.window_gen.fetch_add(1, Ordering::SeqCst);
                        rt.inner.pending_show.swap(false, Ordering::SeqCst)
                    };
                    rt.wake();
                    if reopen {
                        let handle = app.clone();
                        let _ = app.run_on_main_thread(move || show_main_on_main(&handle));
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            load_state,
            save_state,
            list_backups,
            create_backup,
            restore_backup,
            test_notification,
            ai_key_status,
            ai_save_key,
            ai_clear_key,
            ai_test_connection,
            ai_import_timetable,
            clipboard_read_text,
            clipboard_write_text,
            write_text_file,
            write_binary_file,
            read_text_file,
            read_flip_board,
            set_keep_in_tray,
            get_system_preferences,
            set_window_theme,
            hide_to_tray,
            take_pending_quick_add,
            sync_timer,
            set_webview_idle_timeout
        ])
        .build(tauri::generate_context!())
        .expect("error while running Scaphe");

    app.run(|app, event| {
        if let RunEvent::ExitRequested { api, code, .. } = event {
            if code.is_none() {
                let rt = app.state::<RuntimeCtl>().inner().clone();
                if rt.inner.keep_in_tray.load(Ordering::SeqCst) {
                    api.prevent_exit();
                    rt.inner.page_ready.store(false, Ordering::SeqCst);
                    rt.inner.pending_quick_add.store(false, Ordering::SeqCst);
                    rt.wake();
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: i64 = 60_000;

    #[test]
    fn flip_reader_uses_picker_signal_when_missing_and_never_writes_source() {
        assert_eq!(read_flip_board_at(None).expect("no APPDATA"), None);

        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let root = std::env::temp_dir().join(format!("scaphe-flip-reader-{}-{unique}", std::process::id()));
        let flip_dir = root.join("FlipData");
        fs::create_dir_all(&flip_dir).expect("make FlipData");
        assert_eq!(read_flip_board_at(Some(root.clone())).expect("missing board"), None);

        let path = flip_dir.join("board.json");
        let original = br#"{"version":2,"days":["Mon"]}"#;
        fs::write(&path, original).expect("write fixture");
        let loaded = read_flip_board_at(Some(root.clone()))
            .expect("read board")
            .expect("board exists");
        assert_eq!(loaded.as_bytes(), original);
        assert_eq!(fs::read(&path).expect("source still exists"), original);

        fs::remove_file(path).expect("remove fixture");
        fs::remove_dir(flip_dir).expect("remove FlipData");
        fs::remove_dir(root).expect("remove test directory");
    }

    #[test]
    fn idle_timeout_only_accepts_offered_values() {
        assert_eq!(normalize_idle_timeout(0), 0);
        assert_eq!(normalize_idle_timeout(1), 1);
        assert_eq!(normalize_idle_timeout(2), 2);
        assert_eq!(normalize_idle_timeout(5), 5);
        assert_eq!(normalize_idle_timeout(10), 10);
        assert_eq!(normalize_idle_timeout(15), 15);
        assert_eq!(normalize_idle_timeout(-3), 5);
        assert_eq!(normalize_idle_timeout(7), 5);
        assert_eq!(normalize_idle_timeout(999), 5);
    }

    #[test]
    fn hide_starts_countdown_and_due_only_after_deadline() {
        let mut lc = Lifecycle::new(5);
        lc.show();
        let now = 1_000_000;
        lc.hide(now);
        assert_eq!(lc.phase, WindowPhase::Hidden);
        assert_eq!(lc.idle_deadline, Some(now + 5 * MIN));
        assert_eq!(lc.remaining_ms(now), Some(5 * MIN));
        assert_eq!(lc.due_destroy(now + 5 * MIN - 1), None);
        assert_eq!(lc.due_destroy(now + 5 * MIN), Some(now + 5 * MIN));
    }

    #[test]
    fn restore_before_timeout_cancels_destruction() {
        let mut lc = Lifecycle::new(2);
        let now = 50_000;
        lc.hide(now);
        let deadline = lc.idle_deadline.unwrap();
        // The window is restored before the deadline; a queued destroy that
        // reaches the main thread afterwards sees Visible and does nothing.
        lc.show();
        assert_eq!(lc.phase, WindowPhase::Visible);
        assert_eq!(lc.idle_deadline, None);
        assert_eq!(lc.due_destroy(deadline + 10), None);
        assert!(!lc.take_due_destroy(deadline, deadline + 10));
    }

    #[test]
    fn due_destroy_is_queued_once_and_executes_once() {
        let mut lc = Lifecycle::new(1);
        let now = 10_000;
        lc.hide(now);
        let deadline = lc.idle_deadline.unwrap();
        assert_eq!(lc.due_destroy(deadline), Some(deadline));
        lc.mark_queued(deadline);
        // No duplicate destroy tasks while the first one is still in flight.
        assert_eq!(lc.due_destroy(deadline + 500), None);
        assert!(lc.take_due_destroy(deadline, deadline + 500));
        assert_eq!(lc.phase, WindowPhase::Absent);
        assert_eq!(lc.idle_deadline, None);
        assert_eq!(lc.due_destroy(deadline + 501), None);
        assert!(!lc.take_due_destroy(deadline, deadline + 501));
    }

    #[test]
    fn changing_timeout_while_hidden_reschedules_or_disables() {
        let mut lc = Lifecycle::new(10);
        let now = 20_000;
        lc.hide(now);
        lc.set_timeout(2, now + MIN);
        assert_eq!(lc.idle_timeout_min, 2);
        let new_deadline = now + MIN + 2 * MIN;
        assert_eq!(lc.idle_deadline, Some(new_deadline));
        assert_eq!(lc.due_destroy(new_deadline - 1), None);
        assert_eq!(lc.due_destroy(new_deadline), Some(new_deadline));
        // A stale destroy task for the old (10 minute) deadline must be ignored.
        assert!(!lc.take_due_destroy(now + 10 * MIN, now + 10 * MIN));

        lc.set_timeout(0, now + 2 * MIN);
        assert_eq!(lc.idle_timeout_min, 0);
        assert_eq!(lc.idle_deadline, None);
        assert_eq!(lc.due_destroy(now + 100 * MIN), None);
        assert_eq!(lc.remaining_ms(now + 2 * MIN), None);

        // Never -> timed starts a new countdown while still hidden.
        lc.set_timeout(1, now + 3 * MIN);
        assert_eq!(lc.idle_deadline, Some(now + 4 * MIN));
        assert_eq!(lc.due_destroy(now + 4 * MIN), Some(now + 4 * MIN));
    }

    #[test]
    fn setting_the_same_timeout_does_not_restart_the_countdown() {
        let mut lc = Lifecycle::new(5);
        let now = 0;
        lc.hide(now);
        lc.set_timeout(5, now + 3 * MIN);
        assert_eq!(lc.idle_deadline, Some(5 * MIN));
        assert_eq!(lc.due_destroy(5 * MIN), Some(5 * MIN));
    }

    #[test]
    fn rapid_hide_show_hide_uses_latest_deadline() {
        let mut lc = Lifecycle::new(1);
        lc.hide(0);
        let first = lc.idle_deadline.unwrap();
        lc.show();
        lc.hide(30_000);
        let second = lc.idle_deadline.unwrap();
        assert_ne!(first, second);
        assert!(!lc.take_due_destroy(first, first + 1));
        assert_eq!(lc.due_destroy(first + 1), None);
        assert_eq!(lc.due_destroy(second), Some(second));
        assert!(lc.take_due_destroy(second, second));
    }

    #[test]
    fn absent_and_never_states_never_schedule_destroy() {
        let mut lc = Lifecycle::new(0);
        lc.show();
        lc.hide(100);
        assert_eq!(lc.idle_deadline, None);
        assert_eq!(lc.due_destroy(i64::MAX), None);
        lc.absent();
        assert_eq!(lc.phase, WindowPhase::Absent);
        lc.set_timeout(1, 200);
        assert_eq!(lc.idle_deadline, None);
        assert_eq!(lc.due_destroy(i64::MAX), None);
    }

    fn sample_timer() -> Value {
        json!({
            "timer": {
                "presetId": "p1",
                "phase": "focus",
                "durationSec": 1500,
                "remainingSec": 1500,
                "endsAt": 1_000_000,
                "status": "running",
                "round": 0,
                "taskId": "t1"
            },
            "timerPresets": [{
                "id": "p1", "name": "25/5", "focusMin": 25, "breakMin": 5,
                "longBreakMin": 15, "longBreakEvery": 4
            }],
            "tasks": [{ "id": "t1", "subjectId": "s1", "spentMinutes": 0 }],
            "sessions": []
        })
    }

    #[test]
    fn timer_finishes_focus_and_credits_task_spent_minutes() {
        let mut state = sample_timer();
        let mut notes = Vec::new();
        // Not due yet: nothing changes.
        assert!(!advance_timer_in_state(&mut state, 999_999, &mut notes));
        assert_eq!(state["timer"]["status"], "running");
        assert_eq!(state["tasks"][0]["spentMinutes"], 0.0);

        assert!(advance_timer_in_state(&mut state, 1_000_000, &mut notes));
        assert_eq!(state["timer"]["phase"], "break");
        assert_eq!(state["timer"]["status"], "running");
        assert_eq!(state["timer"]["endsAt"], 1_300_000);
        assert_eq!(state["timer"]["round"], 1);
        assert_eq!(state["timer"]["lastFinishedAt"], 1_000_000);
        assert_eq!(state["tasks"][0]["spentMinutes"], 25.0);
        assert_eq!(state["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(state["sessions"][0]["id"], "session_f4240");
        assert_eq!(state["sessions"][0]["taskId"], "t1");
        assert_eq!(state["sessions"][0]["subjectId"], "s1");
        assert_eq!(notes.len(), 1);
    }

    #[test]
    fn timer_advance_is_idempotent_for_replayed_focus_end() {
        let mut state = sample_timer();
        let mut notes = Vec::new();
        assert!(advance_timer_in_state(&mut state, 1_000_000, &mut notes));
        // Simulate a stale page save that restored the old running focus timer
        // but already contains the credited session (e.g. a retried advance).
        let sessions = state["sessions"].clone();
        let spent = state["tasks"][0]["spentMinutes"].clone();
        let mut replay = sample_timer();
        replay["sessions"] = sessions;
        replay["tasks"][0]["spentMinutes"] = spent;
        advance_timer_in_state(&mut replay, 1_000_000, &mut notes);
        assert_eq!(replay["tasks"][0]["spentMinutes"], 25.0);
        assert_eq!(replay["sessions"].as_array().unwrap().len(), 1);
        // Re-advancing the already-transitioned state does nothing.
        let before = replay.clone();
        assert!(!advance_timer_in_state(&mut replay, 1_000_000, &mut notes));
        assert_eq!(replay, before);
    }

    #[test]
    fn timer_catches_up_across_sleep_in_break() {
        let mut state = sample_timer();
        let mut notes = Vec::new();
        // Waking 2 minutes after the focus deadline lands in the 5-minute
        // break, whose end is computed from the absolute phase end time.
        assert!(advance_timer_in_state(&mut state, 1_000_000 + 2 * MIN, &mut notes));
        assert_eq!(state["timer"]["phase"], "break");
        assert_eq!(state["timer"]["status"], "running");
        assert_eq!(state["timer"]["round"], 1);
        assert_eq!(state["timer"]["endsAt"], 1_000_000 + 5 * MIN);
        assert_eq!(state["timer"]["remainingSec"], 300);
        assert_eq!(state["tasks"][0]["spentMinutes"], 25.0);
        assert_eq!(state["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(notes.len(), 1);
    }

    #[test]
    fn timer_catches_up_across_sleep_and_finished_break() {
        let mut state = sample_timer();
        let mut notes = Vec::new();
        // Sleep for 31 minutes: focus ends at +25, the break ends at +30 and
        // the timer rests in idle focus ready for the next session.
        assert!(advance_timer_in_state(&mut state, 1_000_000 + 31 * MIN, &mut notes));
        assert_eq!(state["timer"]["phase"], "focus");
        assert_eq!(state["timer"]["status"], "idle");
        assert_eq!(state["timer"]["round"], 1);
        assert!(state["timer"]["endsAt"].is_null());
        assert_eq!(state["timer"]["remainingSec"], 1500);
        assert_eq!(state["tasks"][0]["spentMinutes"], 25.0);
        assert_eq!(state["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(notes.len(), 2);
    }

    #[test]
    fn timer_long_break_after_configured_rounds_and_break_end_idles() {
        let mut state = sample_timer();
        state["timer"]["round"] = json!(3);
        let mut notes = Vec::new();
        assert!(advance_timer_in_state(&mut state, 1_000_000, &mut notes));
        assert_eq!(state["timer"]["phase"], "longBreak");
        assert_eq!(state["timer"]["round"], 4);
        assert_eq!(state["timer"]["durationSec"], 15 * 60);
        // Long break ends later with no task credit and returns to idle focus.
        assert!(advance_timer_in_state(&mut state, 1_000_000 + 15 * MIN, &mut notes));
        assert_eq!(state["timer"]["phase"], "focus");
        assert_eq!(state["timer"]["status"], "idle");
        assert_eq!(state["timer"]["round"], 0);
        assert!(state["timer"]["endsAt"].is_null());
        assert_eq!(state["tasks"][0]["spentMinutes"], 25.0);
    }

    #[test]
    fn paused_or_idle_timer_is_never_advanced() {
        let mut state = sample_timer();
        state["timer"]["status"] = json!("paused");
        let mut notes = Vec::new();
        assert!(!advance_timer_in_state(&mut state, i64::MAX / 2, &mut notes));
        assert_eq!(state["tasks"][0]["spentMinutes"], 0.0);
        state["timer"]["status"] = json!("idle");
        assert!(!advance_timer_in_state(&mut state, i64::MAX / 2, &mut notes));
        assert_eq!(state["sessions"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn focus_without_task_changes_phase_without_creating_session() {
        let mut state = sample_timer();
        state["timer"]["taskId"] = Value::Null;
        let mut notes = Vec::new();
        assert!(advance_timer_in_state(&mut state, 1_000_000, &mut notes));
        assert_eq!(state["timer"]["phase"], "break");
        assert_eq!(state["sessions"].as_array().unwrap().len(), 0);
        assert_eq!(state["tasks"][0]["spentMinutes"], 0.0);
    }
}
