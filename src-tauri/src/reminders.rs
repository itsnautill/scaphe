//! Reminder planning without the webview.
//!
//! This mirrors `buildReminderPlan` in `src/lib/timetable.ts` so that class and
//! task reminders keep firing while the window is destroyed (tray-only mode).

use chrono::{Datelike, Duration as ChronoDuration, Local, NaiveDate, TimeZone, Timelike};
use serde_json::Value;
use std::collections::HashSet;

const REMINDER_GRACE_MS: i64 = 120_000;

#[derive(Debug, Clone)]
pub struct ReminderItem {
    pub key: String,
    pub fire_at: i64,
    pub title: String,
    pub body: String,
}

fn arr<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key)
        .and_then(|x| x.as_array())
        .map(|a| a.as_slice())
        .unwrap_or(&[])
}

fn str_field<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(|x| x.as_str()).unwrap_or("")
}

fn opt_str<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(|x| x.as_str())
}

fn num_i64(v: &Value) -> Option<i64> {
    if let Some(i) = v.as_i64() {
        Some(i)
    } else if let Some(f) = v.as_f64() {
        if f.is_finite() {
            Some(f.trunc() as i64)
        } else {
            None
        }
    } else if let Some(s) = v.as_str() {
        s.trim()
            .parse::<f64>()
            .ok()
            .filter(|f| f.is_finite())
            .map(|f| f.trunc() as i64)
    } else {
        None
    }
}

fn parse_date(s: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()
}

fn fmt_date(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

fn add_days(date: &str, n: i64) -> String {
    parse_date(date)
        .map(|d| fmt_date(d + ChronoDuration::days(n)))
        .unwrap_or_else(|| date.to_string())
}

/// Monday = 1 ... Sunday = 7
fn weekday_of(d: NaiveDate) -> i64 {
    d.weekday().number_from_monday() as i64
}

fn start_of_week(d: NaiveDate) -> NaiveDate {
    d - ChronoDuration::days(weekday_of(d) - 1)
}

fn time_to_min(time: &str) -> i64 {
    let mut parts = time.split(':');
    let h = parts.next().and_then(|s| s.trim().parse::<i64>().ok());
    let m = parts.next().and_then(|s| s.trim().parse::<i64>().ok());
    match (h, m) {
        (Some(h), Some(m)) => h * 60 + m,
        _ => 0,
    }
}

fn min_to_time(min: i64) -> String {
    let clamped = min.clamp(0, 1440);
    format!("{:02}:{:02}", clamped / 60, clamped % 60)
}

/// Local wall-clock time for a date and minutes since midnight.
fn date_time_ms(date: &str, minutes: i64) -> i64 {
    let Some(d) = parse_date(date) else {
        return 0;
    };
    let day_offset = minutes.div_euclid(1440);
    let in_day = minutes.rem_euclid(1440);
    let d2 = d + ChronoDuration::days(day_offset);
    let Some(naive) = d2.and_hms_opt((in_day / 60) as u32, (in_day % 60) as u32, 0) else {
        return 0;
    };
    Local
        .from_local_datetime(&naive)
        .earliest()
        .or_else(|| Local.from_local_datetime(&naive).latest())
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0)
}

fn iso_from_ms(ms: i64) -> String {
    Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|dt| dt.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| Local::now().format("%Y-%m-%d").to_string())
}

fn ms_to_minutes_of_day(ms: i64) -> f64 {
    match Local.timestamp_millis_opt(ms).single() {
        Some(dt) => (dt.hour() * 60 + dt.minute()) as f64 + dt.second() as f64 / 60.0,
        None => 0.0,
    }
}

/// Same rule as `clamp` in `src/lib/date.ts`: max(min, min(max, n)).
fn clamp_js(n: i64, min: i64, max: i64) -> i64 {
    std::cmp::max(min, std::cmp::min(max, n))
}

fn active_term(state: &Value) -> Option<&Value> {
    let terms = arr(state, "terms");
    let active_id = state.get("activeTermId").and_then(|v| v.as_str());
    terms
        .iter()
        .find(|t| t.get("id").and_then(|v| v.as_str()) == active_id)
        .or_else(|| terms.first())
}

fn week_type_for_date(state: &Value, date: &str, term: &Value) -> String {
    if term.get("weekMode").and_then(|v| v.as_str()) != Some("ab") {
        return "all".to_string();
    }
    let Some(d) = parse_date(date) else {
        return "all".to_string();
    };
    let Some(term_start) = term.get("startDate").and_then(|v| v.as_str()).and_then(parse_date) else {
        return "all".to_string();
    };
    let _ = state;
    let idx = (start_of_week(d) - start_of_week(term_start))
        .num_days()
        .div_euclid(7);
    let parity = idx.rem_euclid(2);
    let a_is_even = term.get("abStart").and_then(|v| v.as_str()) == Some("A");
    if (parity == 0) == a_is_even {
        "A".to_string()
    } else {
        "B".to_string()
    }
}

fn is_holiday_on(state: &Value, date: &str) -> bool {
    arr(state, "holidays").iter().any(|h| {
        let Some(s) = h.get("startDate").and_then(|v| v.as_str()) else {
            return false;
        };
        let Some(e) = h.get("endDate").and_then(|v| v.as_str()) else {
            return false;
        };
        !s.is_empty() && !e.is_empty() && date >= s && date <= e
    })
}

fn find_subject<'a>(state: &'a Value, id: &str) -> Option<&'a Value> {
    arr(state, "subjects")
        .iter()
        .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(id))
}

fn schedule_id_for_date(state: &Value, date: &str) -> String {
    let schedules = arr(state, "bellSchedules");
    let has = |id: &str| {
        schedules
            .iter()
            .any(|s| s.get("id").and_then(|v| v.as_str()) == Some(id))
    };
    let assignments = state.get("scheduleAssignments");
    if let Some(dated) = assignments
        .and_then(|a| a.get("dates"))
        .and_then(|d| d.get(date))
        .and_then(|v| v.as_str())
    {
        if has(dated) {
            return dated.to_string();
        }
    }
    if let Some(d) = parse_date(date) {
        let wd = weekday_of(d).to_string();
        if let Some(weekday) = assignments
            .and_then(|a| a.get("weekdays"))
            .and_then(|w| w.get(&wd))
            .and_then(|v| v.as_str())
        {
            if has(weekday) {
                return weekday.to_string();
            }
        }
    }
    let default_id = state
        .pointer("/settings/defaultScheduleId")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if has(default_id) {
        return default_id.to_string();
    }
    schedules
        .first()
        .and_then(|s| s.get("id"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

fn periods_for_date<'a>(state: &'a Value, date: &str) -> &'a [Value] {
    let id = schedule_id_for_date(state, date);
    let schedules = arr(state, "bellSchedules");
    let schedule = schedules
        .iter()
        .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
        .or_else(|| schedules.first());
    schedule
        .and_then(|s| s.get("periods"))
        .and_then(|p| p.as_array())
        .map(|v| v.as_slice())
        .unwrap_or(&[])
}

#[derive(Clone)]
struct Occ {
    key: String,
    period_index: i64,
    span: i64,
    subject_id: String,
    room: String,
    canceled: bool,
    paused: bool,
}

fn set_occ(result: &mut Vec<Occ>, occ: Occ) {
    if let Some(existing) = result.iter_mut().find(|o| o.key == occ.key) {
        *existing = occ;
    } else {
        result.push(occ);
    }
}

fn span_value(v: Option<&Value>) -> i64 {
    v.and_then(num_i64).unwrap_or(1)
}

/// Base occurrence for a slot on its own weekday (used by moved classes).
fn base_occurrence_for_date(state: &Value, date: &str, slot_id: &str) -> Option<Occ> {
    let slot = arr(state, "slots")
        .iter()
        .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(slot_id))?;
    let term = active_term(state)?;
    if opt_str(slot, "termId") != term.get("id").and_then(|v| v.as_str()) {
        return None;
    }
    if let Some(sd) = opt_str(slot, "startDate") {
        if !sd.is_empty() && date < sd {
            return None;
        }
    }
    if let Some(ed) = opt_str(slot, "endDate") {
        if !ed.is_empty() && date > ed {
            return None;
        }
    }
    let subject = find_subject(state, str_field(slot, "subjectId"))?;
    let periods = periods_for_date(state, date);
    let period_index = slot.get("periodIndex").and_then(num_i64).unwrap_or(0);
    if period_index < 0 || period_index >= periods.len() as i64 {
        return None;
    }
    let span = clamp_js(
        span_value(slot.get("span")),
        1,
        periods.len() as i64 - period_index,
    );
    let subject_room = str_field(subject, "room").to_string();
    let ov = opt_str(slot, "roomOverride").unwrap_or("");
    let mut room = if !ov.is_empty() {
        ov.to_string()
    } else {
        subject_room.clone()
    };
    for c in arr(state, "changes") {
        if opt_str(c, "date") != Some(date) {
            continue;
        }
        if opt_str(c, "slotId") != Some(slot_id) {
            continue;
        }
        if c.get("type").and_then(|v| v.as_str()) == Some("room") {
            room = opt_str(c, "room").unwrap_or(&subject_room).to_string();
        }
    }
    Some(Occ {
        key: format!("{}|slot:{}", date, slot_id),
        period_index,
        span,
        subject_id: str_field(subject, "id").to_string(),
        room,
        canceled: false,
        paused: is_holiday_on(state, date),
    })
}

#[allow(clippy::too_many_arguments)]
fn move_copy(
    state: &Value,
    term_id: &str,
    date: &str,
    holiday: bool,
    n_periods: i64,
    source_slot: Option<&Value>,
    change: &Value,
    target_period: i64,
    source_occ: Option<&Occ>,
) -> Option<Occ> {
    let source_slot = source_slot?;
    let subject = find_subject(state, str_field(source_slot, "subjectId"))?;
    if str_field(source_slot, "termId") != term_id {
        return None;
    }
    if target_period < 0 || target_period >= n_periods {
        return None;
    }
    let ov = opt_str(source_slot, "roomOverride").unwrap_or("");
    let data_room = if !ov.is_empty() {
        ov.to_string()
    } else {
        str_field(subject, "room").to_string()
    };
    let span_base = match source_occ {
        Some(o) => o.span,
        None => span_value(source_slot.get("span")),
    };
    let span = clamp_js(span_base, 1, n_periods - target_period);
    let subject_id = source_occ
        .map(|o| o.subject_id.clone())
        .unwrap_or_else(|| str_field(source_slot, "subjectId").to_string());
    let room = source_occ
        .map(|o| o.room.clone())
        .unwrap_or(data_room);
    let key = format!(
        "{}|{}:{}:{}",
        date,
        str_field(change, "type"),
        str_field(change, "id"),
        str_field(source_slot, "id")
    );
    Some(Occ {
        key,
        period_index: target_period,
        span,
        subject_id,
        room,
        canceled: false,
        paused: holiday,
    })
}

/// Every class that takes place on one date (port of `getOccurrences`).
fn occurrences(state: &Value, date: &str) -> Vec<Occ> {
    let Some(term) = active_term(state) else {
        return Vec::new();
    };
    let term_id = str_field(term, "id");
    let Some(d) = parse_date(date) else {
        return Vec::new();
    };
    let term_start = str_field(term, "startDate");
    let term_end = str_field(term, "endDate");
    if date < term_start || date > term_end {
        return Vec::new();
    }
    let day = weekday_of(d);
    let week_type = week_type_for_date(state, date, term);
    let periods = periods_for_date(state, date);
    let holiday = is_holiday_on(state, date);
    let n_periods = periods.len() as i64;
    let subjects = arr(state, "subjects");
    let find_subj = |id: &str| {
        subjects
            .iter()
            .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(id))
    };

    let mut by_slot: Vec<(String, Occ)> = Vec::new();
    for slot in arr(state, "slots") {
        if opt_str(slot, "termId") != Some(term_id) {
            continue;
        }
        if slot.get("day").and_then(num_i64) != Some(day) {
            continue;
        }
        if let Some(sd) = opt_str(slot, "startDate") {
            if !sd.is_empty() && date < sd {
                continue;
            }
        }
        if let Some(ed) = opt_str(slot, "endDate") {
            if !ed.is_empty() && date > ed {
                continue;
            }
        }
        let wt = slot.get("weekType").and_then(|v| v.as_str()).unwrap_or("all");
        if wt != "all" && wt != week_type {
            continue;
        }
        let Some(subject) = find_subj(str_field(slot, "subjectId")) else {
            continue;
        };
        let pi = slot.get("periodIndex").and_then(num_i64).unwrap_or(0);
        if pi < 0 || pi >= n_periods {
            continue;
        }
        let raw_span = span_value(slot.get("span"));
        let span = clamp_js(if raw_span == 0 { 1 } else { raw_span }, 1, n_periods - pi);
        if span < 1 {
            continue;
        }
        let ov = opt_str(slot, "roomOverride").unwrap_or("");
        let room = if !ov.is_empty() {
            ov.to_string()
        } else {
            str_field(subject, "room").to_string()
        };
        let slot_id = str_field(slot, "id").to_string();
        by_slot.push((
            slot_id.clone(),
            Occ {
                key: format!("{}|slot:{}", date, slot_id),
                period_index: pi,
                span,
                subject_id: str_field(subject, "id").to_string(),
                room,
                canceled: false,
                paused: holiday,
            },
        ));
    }

    let mut day_changes: Vec<&Value> = arr(state, "changes")
        .iter()
        .filter(|c| {
            let cdate = opt_str(c, "date").unwrap_or("");
            let todate = opt_str(c, "toDate");
            let swapdate = opt_str(c, "swapDate").unwrap_or(cdate);
            cdate == date || todate == Some(date) || swapdate == date
        })
        .collect();
    day_changes.sort_by_key(|c| c.get("createdAt").and_then(num_i64).unwrap_or(0));

    // 1. Per-class adjustments on this date.
    for change in &day_changes {
        if opt_str(change, "date") != Some(date) {
            continue;
        }
        let ctype = change.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if !matches!(ctype, "room" | "substitute" | "cancel" | "extend") {
            continue;
        }
        let Some(slot_id) = opt_str(change, "slotId") else {
            continue;
        };
        let Some((_, occ)) = by_slot.iter_mut().find(|(id, _)| id == slot_id) else {
            continue;
        };
        match ctype {
            "extend" => {
                let span_opt = change.get("span").and_then(num_i64).unwrap_or(occ.span);
                occ.span = clamp_js(span_opt, 1, n_periods - occ.period_index);
            }
            "room" => {
                let subj_room = find_subj(&occ.subject_id)
                    .map(|s| str_field(s, "room"))
                    .unwrap_or("");
                occ.room = opt_str(change, "room").unwrap_or(subj_room).to_string();
            }
            "substitute" => {}
            _ => {
                occ.canceled = true;
            }
        }
    }
    let mut result: Vec<Occ> = by_slot.iter().map(|(_, o)| o.clone()).collect();

    // 2. Moves: hide the original slot and show a copy at the new place.
    for change in &day_changes {
        if change.get("type").and_then(|v| v.as_str()) != Some("move") {
            continue;
        }
        let Some(slot_id) = opt_str(change, "slotId") else {
            continue;
        };
        let change_date = opt_str(change, "date").unwrap_or("");
        if change_date == date {
            if let Some((_, origin)) = by_slot.iter_mut().find(|(id, _)| id == slot_id) {
                if !origin.canceled {
                    origin.canceled = true;
                }
            }
        }
        if opt_str(change, "toDate") == Some(date) {
            let slots = arr(state, "slots");
            let source_slot = slots
                .iter()
                .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(slot_id));
            let source_occ = if source_slot.is_some() {
                base_occurrence_for_date(state, change_date, slot_id)
            } else {
                None
            };
            let to_period = change
                .get("toPeriodIndex")
                .and_then(num_i64)
                .or_else(|| {
                    source_slot
                        .and_then(|s| s.get("periodIndex"))
                        .and_then(num_i64)
                })
                .unwrap_or(0);
            if let Some(occ) = move_copy(
                state,
                term_id,
                date,
                holiday,
                n_periods,
                source_slot,
                change,
                to_period,
                source_occ.as_ref(),
            ) {
                set_occ(&mut result, occ);
            }
        }
    }

    // 3. Swaps: two classes exchange their places.
    for change in &day_changes {
        if change.get("type").and_then(|v| v.as_str()) != Some("swap") {
            continue;
        }
        let (Some(slot_a_id), Some(slot_b_id)) = (
            opt_str(change, "slotId"),
            opt_str(change, "swapSlotId"),
        ) else {
            continue;
        };
        let date_a = opt_str(change, "date").unwrap_or("");
        let date_b = opt_str(change, "swapDate").unwrap_or(date_a);
        let slots = arr(state, "slots");
        let Some(slot_a) = slots
            .iter()
            .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(slot_a_id))
        else {
            continue;
        };
        let Some(slot_b) = slots
            .iter()
            .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(slot_b_id))
        else {
            continue;
        };
        if date_a == date {
            let origin_a_period = if let Some((_, origin_a)) =
                by_slot.iter_mut().find(|(id, _)| id == slot_a_id)
            {
                if !origin_a.canceled {
                    origin_a.canceled = true;
                }
                Some(origin_a.period_index)
            } else {
                None
            };
            let target = origin_a_period.unwrap_or_else(|| {
                slot_a.get("periodIndex").and_then(num_i64).unwrap_or(0)
            });
            if let Some(mut occ_b) = move_copy(
                state,
                term_id,
                date,
                holiday,
                n_periods,
                Some(slot_b),
                change,
                target,
                None,
            ) {
                occ_b.key = format!("{}|swap:{}:toA", date, str_field(change, "id"));
                set_occ(&mut result, occ_b);
            }
        }
        if date_b == date {
            let origin_b_period = if let Some((_, origin_b)) =
                by_slot.iter_mut().find(|(id, _)| id == slot_b_id)
            {
                if !origin_b.canceled {
                    origin_b.canceled = true;
                }
                Some(origin_b.period_index)
            } else {
                None
            };
            let target = origin_b_period.unwrap_or_else(|| {
                slot_b.get("periodIndex").and_then(num_i64).unwrap_or(0)
            });
            if let Some(mut occ_a) = move_copy(
                state,
                term_id,
                date,
                holiday,
                n_periods,
                Some(slot_a),
                change,
                target,
                None,
            ) {
                occ_a.key = format!("{}|swap:{}:toB", date, str_field(change, "id"));
                set_occ(&mut result, occ_a);
            }
        }
    }

    // 4. Extra classes.
    for change in &day_changes {
        if change.get("type").and_then(|v| v.as_str()) != Some("extra") {
            continue;
        }
        if opt_str(change, "date") != Some(date) {
            continue;
        }
        let Some(subject_id) = opt_str(change, "subjectId") else {
            continue;
        };
        let Some(subject) = find_subj(subject_id) else {
            continue;
        };
        let period_index = change
            .get("periodIndex")
            .and_then(num_i64)
            .unwrap_or(-1);
        if period_index < 0 || period_index >= n_periods {
            continue;
        }
        let span = clamp_js(
            span_value(change.get("span")),
            1,
            n_periods - period_index,
        );
        let room = opt_str(change, "room")
            .map(|s| s.to_string())
            .unwrap_or_else(|| str_field(subject, "room").to_string());
        set_occ(
            &mut result,
            Occ {
                key: format!("{}|extra:{}", date, str_field(change, "id")),
                period_index,
                span,
                subject_id: str_field(subject, "id").to_string(),
                room,
                canceled: false,
                paused: holiday,
            },
        );
    }

    result.sort_by(|a, b| {
        a.period_index
            .cmp(&b.period_index)
            .then_with(|| a.key.cmp(&b.key))
    });
    result
}

/// Build the reminder plan for the next `horizon_days` days.
pub fn build_reminder_plan(state: &Value, now_ms: i64, horizon_days: i64) -> Vec<ReminderItem> {
    let Some(settings) = state.get("settings") else {
        return Vec::new();
    };
    if settings.get("remindersEnabled").and_then(|v| v.as_bool()) != Some(true) {
        return Vec::new();
    }
    let mut items: Vec<ReminderItem> = Vec::new();
    let today = iso_from_ms(now_ms);
    let horizon_end = now_ms + horizon_days * 86_400_000;
    let muted_date = state.get("mutedDate").and_then(|v| v.as_str());
    let quiet_enabled = settings
        .get("quietEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let quiet_start = time_to_min(opt_str(settings, "quietStart").unwrap_or(""));
    let quiet_end = time_to_min(opt_str(settings, "quietEnd").unwrap_or(""));
    let default_lead = settings
        .get("reminderLeadMinutes")
        .and_then(num_i64)
        .unwrap_or(0);
    let is_quiet = |minutes: f64| -> bool {
        if !quiet_enabled || quiet_start == quiet_end {
            return false;
        }
        let mut m = minutes % 1440.0;
        if m < 0.0 {
            m += 1440.0;
        }
        if quiet_start < quiet_end {
            m >= quiet_start as f64 && m < quiet_end as f64
        } else {
            m >= quiet_start as f64 || m < quiet_end as f64
        }
    };

    for i in 0..horizon_days {
        let date = add_days(&today, i);
        if muted_date == Some(date.as_str()) {
            continue;
        }
        let periods = periods_for_date(state, &date);
        for occ in occurrences(state, &date) {
            if occ.canceled || occ.paused {
                continue;
            }
            let Some(subject) = find_subject(state, &occ.subject_id) else {
                continue;
            };
            let lead = subject
                .get("reminderMinutes")
                .and_then(num_i64)
                .unwrap_or(default_lead);
            if lead < 0 {
                continue;
            }
            let start_str = periods
                .get(occ.period_index as usize)
                .and_then(|p| p.get("start"))
                .and_then(|v| v.as_str())
                .unwrap_or("00:00");
            let start_min = time_to_min(start_str);
            let start_ms = date_time_ms(&date, start_min);
            let fire_at = start_ms - lead * 60_000;
            if fire_at < now_ms - REMINDER_GRACE_MS || fire_at > horizon_end {
                continue;
            }
            if is_quiet(start_min as f64) || is_quiet(ms_to_minutes_of_day(fire_at)) {
                continue;
            }
            let name = str_field(subject, "name");
            let title = if lead > 0 {
                format!("{} in {} min", name, lead)
            } else {
                format!("{} starts now", name)
            };
            let bring: Vec<&str> = arr(subject, "bring")
                .iter()
                .filter_map(|v| v.as_str())
                .collect();
            let bring_text = if bring.is_empty() {
                "nothing listed".to_string()
            } else {
                bring.join(", ")
            };
            let body = format!(
                "Room {} · Starts {} · Bring: {}",
                if occ.room.is_empty() {
                    "not set"
                } else {
                    occ.room.as_str()
                },
                min_to_time(start_min),
                bring_text
            );
            items.push(ReminderItem {
                key: format!("class:{}:{}:{}:{}", date, occ.key, start_min, lead),
                fire_at,
                title,
                body,
            });
        }
    }

    for task in arr(state, "tasks") {
        if task.get("done").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        let lead = task
            .get("remindMinutes")
            .and_then(num_i64)
            .unwrap_or(default_lead);
        if lead < 0 {
            continue;
        }
        let due_date = str_field(task, "dueDate");
        let due_time_raw = task.get("dueTime").and_then(|v| v.as_str()).unwrap_or("");
        let due_time = if due_time_raw.is_empty() {
            "23:59"
        } else {
            due_time_raw
        };
        let due_ms = date_time_ms(due_date, time_to_min(due_time));
        let fire_at = due_ms - lead * 60_000;
        if fire_at < now_ms - REMINDER_GRACE_MS || fire_at > horizon_end {
            continue;
        }
        let fire_date = iso_from_ms(fire_at);
        if muted_date == Some(fire_date.as_str()) || muted_date == Some(due_date) {
            continue;
        }
        if is_quiet(ms_to_minutes_of_day(fire_at)) {
            continue;
        }
        let subject = find_subject(state, str_field(task, "subjectId"));
        let due_text = format!(
            "{} at {}",
            if due_date == today {
                "today".to_string()
            } else {
                due_date.to_string()
            },
            due_time_raw
        );
        let title_raw = str_field(task, "title");
        let title = if lead > 0 {
            format!("Task due in {} min: {}", lead, title_raw)
        } else {
            format!("Task due now: {}", title_raw)
        };
        let mut body = format!(
            "{} · Due {}",
            subject
                .map(|s| str_field(s, "name"))
                .unwrap_or("No subject"),
            due_text
        );
        if task.get("priority").and_then(|v| v.as_str()) == Some("high") {
            body.push_str(" · High priority");
        }
        items.push(ReminderItem {
            key: format!(
                "task:{}:{}:{}:{}",
                str_field(task, "id"),
                due_date,
                due_time_raw,
                lead
            ),
            fire_at,
            title,
            body,
        });
    }

    items.sort_by_key(|i| i.fire_at);
    items
}

/// Keys of reminders that should fire at `now_ms`, marking them as fired.
pub fn take_due(
    plan: &[ReminderItem],
    fired: &mut HashSet<String>,
    now_ms: i64,
) -> Vec<ReminderItem> {
    let mut due = Vec::new();
    for item in plan {
        if item.fire_at <= now_ms
            && now_ms - item.fire_at <= REMINDER_GRACE_MS
            && !fired.contains(&item.key)
        {
            fired.insert(item.key.clone());
            due.push(item.clone());
        }
    }
    due
}
