//! AI timetable import helpers.
//!
//! The API key is stored only in Windows Credential Manager. It is never
//! written to the database, logged, or returned to the page. HTTP requests go
//! through WinHTTP so the key and the timetable photo never pass through the
//! webview.

use serde::Serialize;

const KEY_TARGET: &str = "Scaphe/AI-API-Key";
const KEY_USER: &str = "scaphe";
const DEFAULT_BASE_URL: &str = "https://generativelanguage.googleapis.com/v1beta/openai/";
const DEFAULT_MODEL: &str = "gemini-helium";

#[derive(Debug, Clone, Serialize)]
pub struct AiError {
    pub code: String,
    pub message: String,
}

impl AiError {
    pub fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.to_string(),
            message: message.to_string(),
        }
    }
}

const PROMPT: &str = r#"You read a school timetable from a photo, screenshot or pasted text and return it as JSON.
Return ONLY one JSON object. No markdown, no code fences, no comments, no extra text.
Use exactly this shape:
{
  "days": ["Mon", "Tue", "Wed", "Thu", "Fri"],
  "periods": [
    { "start": "07:30", "end": "08:15", "break": false },
    { "start": "08:25", "end": "09:10", "break": false }
  ],
  "subjects": [
    { "name": "Math", "room": "A201" }
  ],
  "cells": [
    { "day": "Mon", "period": 0, "subject": "Math" }
  ]
}
Rules:
- Days must be short English weekday names: Mon, Tue, Wed, Thu, Fri, Sat, Sun. List only days that appear in the timetable.
- Times must be 24-hour "HH:MM" taken from the source. Never guess or round a time. If a period has no visible time, leave that period out.
- Periods are in time order. "break": true marks a break row that is not a lesson. "period" in a cell is the zero-based index into "periods".
- Subjects list each subject once with its name and room exactly as written. Use "" when no room is shown.
- Cells link a day, a period index and a subject name. Only include lessons that are clearly in the source.
- Never invent a lesson, a subject, a room, a day or a time that is not in the source. If something is missing or unreadable, leave it out.
- Keep names in their original language. Do not translate them."#;

pub fn has_key() -> bool {
    matches!(read_key(), Ok(Some(k)) if !k.trim().is_empty())
}

pub fn save_key(key: &str) -> Result<(), AiError> {
    let key = key.trim();
    if key.is_empty() {
        return Err(AiError::new(
            "noKey",
            "Enter an API key before saving.",
        ));
    }
    if key.chars().any(|c| c == '\r' || c == '\n') {
        return Err(AiError::new(
            "auth",
            "The API key contains characters that are not allowed.",
        ));
    }
    write_key(key)
}

pub fn clear_key() -> Result<(), AiError> {
    delete_key()
}

pub fn test_connection(base_url: &str, model: &str) -> Result<(), AiError> {
    let key = require_key()?;
    let (base, model) = resolve_provider(base_url, model);
    let body = serde_json::json!({
        "model": model,
        "messages": [{ "role": "user", "content": "Reply with OK." }]
    });
    let reply = post_chat(&base, &key, &body)?;
    let value: serde_json::Value = serde_json::from_str(&reply).map_err(|_| {
        AiError::new(
            "unreadableReply",
            "The AI provider sent a reply that was not readable. Check the Base URL and Model.",
        )
    })?;
    if value.get("choices").and_then(|c| c.as_array()).is_some() {
        Ok(())
    } else {
        Err(AiError::new(
            "unreadableReply",
            "The AI provider sent a reply that was not readable. Check the Base URL and Model.",
        ))
    }
}

pub fn import_timetable(
    base_url: &str,
    model: &str,
    text: Option<&str>,
    image_base64: Option<&str>,
    image_mime: Option<&str>,
) -> Result<String, AiError> {
    let key = require_key()?;
    let text = text.unwrap_or("").trim();
    let image = image_base64.map(str::trim).filter(|s| !s.is_empty());
    if text.is_empty() && image.is_none() {
        return Err(AiError::new(
            "noInput",
            "Add a timetable photo or paste timetable text first.",
        ));
    }
    let (base, model) = resolve_provider(base_url, model);

    let user_content = if let Some(image) = image {
        let mime = match image_mime.unwrap_or("image/png") {
            "image/jpeg" | "image/jpg" => "image/jpeg",
            "image/webp" => "image/webp",
            _ => "image/png",
        };
        let mut parts: Vec<serde_json::Value> = Vec::new();
        if !text.is_empty() {
            parts.push(serde_json::json!({
                "type": "text",
                "text": format!("Extra information from the user:\n{text}")
            }));
        }
        parts.push(serde_json::json!({
            "type": "image_url",
            "image_url": { "url": format!("data:{mime};base64,{image}") }
        }));
        serde_json::Value::Array(parts)
    } else {
        serde_json::Value::String(format!("Timetable text:\n{text}"))
    };

    let body = serde_json::json!({
        "model": model,
        "temperature": 0,
        "messages": [
            { "role": "system", "content": PROMPT },
            { "role": "user", "content": user_content }
        ]
    });
    let reply = post_chat(&base, &key, &body)?;
    let value: serde_json::Value = serde_json::from_str(&reply).map_err(|_| {
        AiError::new(
            "unreadableReply",
            "The AI reply was not readable. Try again or use a different model.",
        )
    })?;
    let content = value
        .pointer("/choices/0/message/content")
        .and_then(content_text)
        .ok_or_else(|| {
            AiError::new(
                "unreadableReply",
                "The AI reply did not contain a timetable. Try again or use a different model.",
            )
        })?;
    if content.trim().is_empty() {
        return Err(AiError::new(
            "unreadableReply",
            "The AI reply was empty. Try again or use a different model.",
        ));
    }
    Ok(content)
}

fn content_text(value: &serde_json::Value) -> Option<String> {
    if let Some(s) = value.as_str() {
        return Some(s.to_string());
    }
    let parts = value.as_array()?;
    let mut out = String::new();
    for part in parts {
        if let Some(s) = part.as_str() {
            out.push_str(s);
        } else if let Some(s) = part.get("text").and_then(|t| t.as_str()) {
            out.push_str(s);
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn resolve_provider(base_url: &str, model: &str) -> (String, String) {
    let base = base_url.trim();
    let base = if base.is_empty() { DEFAULT_BASE_URL } else { base };
    let model = model.trim();
    let model = if model.is_empty() { DEFAULT_MODEL } else { model };
    (base.to_string(), model.to_string())
}

fn require_key() -> Result<String, AiError> {
    match read_key()? {
        Some(key) if !key.trim().is_empty() => Ok(key.trim().to_string()),
        _ => Err(AiError::new(
            "noKey",
            "No API key is saved. Add one in Settings > AI import.",
        )),
    }
}

// ---------------------------------------------------------------------------
// Windows Credential Manager + WinHTTP
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
mod win {
    use super::{AiError, KEY_TARGET, KEY_USER};
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};

    type Handle = *mut c_void;

    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[repr(C)]
    struct CredentialW {
        flags: u32,
        cred_type: u32,
        target_name: *mut u16,
        comment: *mut u16,
        last_written: FileTime,
        credential_blob_size: u32,
        credential_blob: *mut u8,
        persist: u32,
        attribute_count: u32,
        attributes: *mut c_void,
        target_alias: *mut u16,
        user_name: *mut u16,
    }

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn CredReadW(
            target: *const u16,
            cred_type: u32,
            flags: u32,
            credential: *mut *mut CredentialW,
        ) -> i32;
        fn CredWriteW(credential: *const CredentialW, flags: u32) -> i32;
        fn CredDeleteW(target: *const u16, cred_type: u32, flags: u32) -> i32;
        fn CredFree(buffer: *mut c_void);
    }

    #[link(name = "winhttp")]
    unsafe extern "system" {
        fn WinHttpOpen(
            agent: *const u16,
            access_type: u32,
            proxy: *const u16,
            proxy_bypass: *const u16,
            flags: u32,
        ) -> Handle;
        fn WinHttpConnect(
            session: Handle,
            server: *const u16,
            port: u16,
            reserved: u32,
        ) -> Handle;
        fn WinHttpOpenRequest(
            connect: Handle,
            verb: *const u16,
            object: *const u16,
            version: *const u16,
            referrer: *const u16,
            accept_types: *const *const u16,
            flags: u32,
        ) -> Handle;
        fn WinHttpSetTimeouts(
            internet: Handle,
            resolve: i32,
            connect: i32,
            send: i32,
            receive: i32,
        ) -> i32;
        fn WinHttpSendRequest(
            request: Handle,
            headers: *const u16,
            headers_len: u32,
            optional: *const c_void,
            optional_len: u32,
            total_len: u32,
            context: usize,
        ) -> i32;
        fn WinHttpReceiveResponse(request: Handle, reserved: *mut c_void) -> i32;
        fn WinHttpQueryHeaders(
            request: Handle,
            info_level: u32,
            name: *const u16,
            buffer: *mut c_void,
            buffer_len: *mut u32,
            index: *mut u32,
        ) -> i32;
        fn WinHttpReadData(
            request: Handle,
            buffer: *mut c_void,
            to_read: u32,
            read: *mut u32,
        ) -> i32;
        fn WinHttpCloseHandle(internet: Handle) -> i32;
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn last_error() -> u32 {
        std::io::Error::last_os_error().raw_os_error().unwrap_or(0) as u32
    }

    struct Internet(Handle);
    impl Drop for Internet {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { WinHttpCloseHandle(self.0) };
            }
        }
    }

    // ---- Credential Manager ----

    pub fn read_key() -> Result<Option<String>, AiError> {
        let target = wide(KEY_TARGET);
        let mut cred: *mut CredentialW = null_mut();
        let ok = unsafe { CredReadW(target.as_ptr(), 1, 0, &mut cred) };
        if ok == 0 {
            let err = last_error();
            if err == 1168 {
                // ERROR_NOT_FOUND
                return Ok(None);
            }
            return Err(AiError::new(
                "auth",
                "Could not read the saved API key from Windows Credential Manager.",
            ));
        }
        let key = if cred.is_null() {
            None
        } else {
            let c = unsafe { &*cred };
            let blob = if c.credential_blob.is_null() || c.credential_blob_size == 0 {
                Vec::new()
            } else {
                unsafe {
                    std::slice::from_raw_parts(c.credential_blob, c.credential_blob_size as usize)
                }
                .to_vec()
            };
            unsafe { CredFree(cred as *mut c_void) };
            String::from_utf8(blob).ok()
        };
        Ok(key)
    }

    pub fn write_key(key: &str) -> Result<(), AiError> {
        let mut target = wide(KEY_TARGET);
        let mut user = wide(KEY_USER);
        let mut blob = key.as_bytes().to_vec();
        let credential = CredentialW {
            flags: 0,
            cred_type: 1, // CRED_TYPE_GENERIC
            target_name: target.as_mut_ptr(),
            comment: null_mut(),
            last_written: FileTime { low: 0, high: 0 },
            credential_blob_size: blob.len() as u32,
            credential_blob: blob.as_mut_ptr(),
            persist: 2, // CRED_PERSIST_LOCAL_MACHINE
            attribute_count: 0,
            attributes: null_mut(),
            target_alias: null_mut(),
            user_name: user.as_mut_ptr(),
        };
        let ok = unsafe { CredWriteW(&credential, 0) };
        // Wipe the local copy of the key bytes.
        for b in blob.iter_mut() {
            *b = 0;
        }
        if ok == 0 {
            return Err(AiError::new(
                "auth",
                "Could not save the API key in Windows Credential Manager.",
            ));
        }
        Ok(())
    }

    pub fn delete_key() -> Result<(), AiError> {
        let target = wide(KEY_TARGET);
        let ok = unsafe { CredDeleteW(target.as_ptr(), 1, 0) };
        if ok == 0 {
            let err = last_error();
            if err != 1168 {
                return Err(AiError::new(
                    "auth",
                    "Could not remove the API key from Windows Credential Manager.",
                ));
            }
        }
        Ok(())
    }

    // ---- HTTP ----

    struct ParsedUrl {
        https: bool,
        host: String,
        port: u16,
        path: String,
    }

    fn parse_url(url: &str) -> Result<ParsedUrl, AiError> {
        let bad = || {
            AiError::new(
                "badUrl",
                "The Base URL is not valid. Use an address that starts with https:// or http://.",
            )
        };
        let url = url.trim();
        let (https, rest) = if let Some(r) = url.strip_prefix("https://") {
            (true, r)
        } else if let Some(r) = url.strip_prefix("http://") {
            (false, r)
        } else {
            return Err(bad());
        };
        let (authority, path) = match rest.find('/') {
            Some(i) => (&rest[..i], &rest[i..]),
            None => (rest, "/"),
        };
        if authority.is_empty() || authority.contains('@') || authority.contains(' ') {
            return Err(bad());
        }
        let (host, port) = if let Some((h, p)) = authority.rsplit_once(':') {
            let port: u16 = p.parse().map_err(|_| bad())?;
            (h, port)
        } else {
            (authority, if https { 443 } else { 80 })
        };
        if host.is_empty() || host.contains(' ') {
            return Err(bad());
        }
        Ok(ParsedUrl {
            https,
            host: host.to_string(),
            port,
            path: path.to_string(),
        })
    }

    fn status_error(status: u32) -> AiError {
        match status {
            401 | 403 => AiError::new(
                "auth",
                "The API key was not accepted. Check the key in Settings > AI import.",
            ),
            404 => AiError::new(
                "badUrl",
                "The AI provider could not find that model or address (HTTP 404). Check the Base URL and Model in Settings > AI import.",
            ),
            429 => AiError::new(
                "rateLimit",
                "The AI provider is busy (rate limit). Wait a moment and try again.",
            ),
            s if s >= 500 => AiError::new(
                "server",
                &format!("The AI provider had a server error (HTTP {s}). Try again later."),
            ),
            s => AiError::new(
                "server",
                &format!("The AI provider refused the request (HTTP {s}). Check the Base URL and Model."),
            ),
        }
    }

    fn network_error(code: u32) -> AiError {
        match code {
            12002 => AiError::new(
                "timeout",
                "The AI provider took too long to answer. Try again.",
            ),
            12001 | 12005 | 12006 | 12007 | 12029 | 12030 | 12031 | 12157 | 12159 | 12163 | 12169 => {
                AiError::new(
                    "offline",
                    "Could not reach the AI provider. Check your internet connection and the Base URL.",
                )
            }
            _ => AiError::new(
                "offline",
                "Could not reach the AI provider. Check your internet connection and the Base URL.",
            ),
        }
    }

    pub fn post_chat(base_url: &str, key: &str, body: &serde_json::Value) -> Result<String, AiError> {
        let endpoint = format!("{}/chat/completions", base_url.trim_end_matches('/'));
        let url = parse_url(&endpoint)?;
        let agent = wide("Scaphe/1.0");
        let session = Internet(unsafe {
            WinHttpOpen(
                agent.as_ptr(),
                4, // WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY
                null(),
                null(),
                0,
            )
        });
        if session.0.is_null() {
            return Err(network_error(last_error()));
        }
        unsafe {
            WinHttpSetTimeouts(session.0, 8000, 10000, 20000, 60000);
        }
        let host = wide(&url.host);
        let connect = Internet(unsafe { WinHttpConnect(session.0, host.as_ptr(), url.port, 0) });
        if connect.0.is_null() {
            return Err(network_error(last_error()));
        }
        let verb = wide("POST");
        let path = wide(&url.path);
        let request = Internet(unsafe {
            WinHttpOpenRequest(
                connect.0,
                verb.as_ptr(),
                path.as_ptr(),
                null(),
                null(),
                null(),
                if url.https { 0x0080_0000 } else { 0 },
            )
        });
        if request.0.is_null() {
            return Err(network_error(last_error()));
        }

        let payload = serde_json::to_vec(body)
            .map_err(|_| AiError::new("server", "Could not build the request."))?;
        let headers = wide(&format!(
            "Content-Type: application/json\r\nAccept: application/json\r\nAuthorization: Bearer {key}\r\n"
        ));
        let sent = unsafe {
            WinHttpSendRequest(
                request.0,
                headers.as_ptr(),
                u32::MAX, // -1: null-terminated headers
                payload.as_ptr() as *const c_void,
                payload.len() as u32,
                payload.len() as u32,
                0,
            )
        };
        if sent == 0 {
            return Err(network_error(last_error()));
        }
        let received = unsafe { WinHttpReceiveResponse(request.0, null_mut()) };
        if received == 0 {
            return Err(network_error(last_error()));
        }

        let mut status: u32 = 0;
        let mut status_len: u32 = std::mem::size_of::<u32>() as u32;
        let ok = unsafe {
            WinHttpQueryHeaders(
                request.0,
                19 | 0x2000_0000, // WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER
                null(),
                &mut status as *mut u32 as *mut c_void,
                &mut status_len,
                null_mut(),
            )
        };
        if ok == 0 {
            return Err(network_error(last_error()));
        }

        let mut raw: Vec<u8> = Vec::new();
        let mut buf = [0u8; 8192];
        loop {
            let mut read: u32 = 0;
            let got = unsafe {
                WinHttpReadData(
                    request.0,
                    buf.as_mut_ptr() as *mut c_void,
                    buf.len() as u32,
                    &mut read,
                )
            };
            if got == 0 {
                let code = last_error();
                if code == 12004 {
                    // ERROR_WINHTTP_INTERNAL_ERROR can still finish the body;
                    // treat as end of data when some bytes arrived.
                    if !raw.is_empty() {
                        break;
                    }
                }
                if code != 0 && raw.is_empty() {
                    return Err(network_error(code));
                }
                break;
            }
            if read == 0 {
                break;
            }
            raw.extend_from_slice(&buf[..read as usize]);
            if raw.len() > 4 * 1024 * 1024 {
                break;
            }
        }

        if !(200..300).contains(&status) {
            // Some providers report a bad key as HTTP 400 with a reason in the body
            // (for example Google's API_KEY_INVALID). Never echo the body back.
            let lower = String::from_utf8_lossy(&raw).to_lowercase();
            let bad_key = lower.contains("api_key_invalid")
                || lower.contains("api key not valid")
                || lower.contains("invalid_api_key")
                || lower.contains("incorrect api key")
                || lower.contains("invalid authentication")
                || lower.contains("invalid api key")
                || lower.contains("valid api key")
                || lower.contains("api key expired")
                || lower.contains("api key missing");
            if bad_key {
                return Err(AiError::new(
                    "auth",
                    "The API key was not accepted. Check the key in Settings > AI import.",
                ));
            }
            if status == 400 {
                return Err(AiError::new(
                    "server",
                    "The AI provider could not use this request (HTTP 400). Check the Model name and Base URL in Settings > AI import.",
                ));
            }
            return Err(status_error(status));
        }
        String::from_utf8(raw).map_err(|_| {
            AiError::new(
                "unreadableReply",
                "The AI provider sent a reply that was not readable.",
            )
        })
    }
}

#[cfg(target_os = "windows")]
fn read_key() -> Result<Option<String>, AiError> {
    win::read_key()
}

#[cfg(target_os = "windows")]
fn write_key(key: &str) -> Result<(), AiError> {
    win::write_key(key)
}

#[cfg(target_os = "windows")]
fn delete_key() -> Result<(), AiError> {
    win::delete_key()
}

#[cfg(target_os = "windows")]
fn post_chat(base_url: &str, key: &str, body: &serde_json::Value) -> Result<String, AiError> {
    win::post_chat(base_url, key, body)
}

#[cfg(not(target_os = "windows"))]
fn read_key() -> Result<Option<String>, AiError> {
    Ok(None)
}

#[cfg(not(target_os = "windows"))]
fn write_key(_key: &str) -> Result<(), AiError> {
    Err(AiError::new(
        "auth",
        "The API key can only be saved in Windows Credential Manager on Windows.",
    ))
}

#[cfg(not(target_os = "windows"))]
fn delete_key() -> Result<(), AiError> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn post_chat(_base_url: &str, _key: &str, _body: &serde_json::Value) -> Result<String, AiError> {
    Err(AiError::new(
        "offline",
        "AI import works in the Windows app.",
    ))
}
