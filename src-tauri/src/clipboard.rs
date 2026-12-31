//! System clipboard helpers for the in-app text menu (Cut / Copy / Paste).
//! Uses Win32 directly so no extra crate or webview permission is needed.

#[cfg(target_os = "windows")]
mod win {
    use std::ffi::c_void;
    use std::ptr::null_mut;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenClipboard(hwnd: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn GetClipboardData(format: u32) -> *mut c_void;
        fn SetClipboardData(format: u32, mem: *mut c_void) -> *mut c_void;
        fn IsClipboardFormatAvailable(format: u32) -> i32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalLock(mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(mem: *mut c_void) -> i32;
        fn GlobalFree(mem: *mut c_void) -> *mut c_void;
    }

    const CF_UNICODETEXT: u32 = 13;
    const GMEM_MOVEABLE: u32 = 0x0002;

    fn open_retry() -> bool {
        for _ in 0..12 {
            if unsafe { OpenClipboard(null_mut()) } != 0 {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        false
    }

    pub fn read() -> Result<String, String> {
        if !open_retry() {
            return Err("The clipboard is busy. Try again.".to_string());
        }
        let result = (|| {
            if unsafe { IsClipboardFormatAvailable(CF_UNICODETEXT) } == 0 {
                return Ok(String::new());
            }
            let handle = unsafe { GetClipboardData(CF_UNICODETEXT) };
            if handle.is_null() {
                return Ok(String::new());
            }
            let ptr = unsafe { GlobalLock(handle) } as *const u16;
            if ptr.is_null() {
                return Ok(String::new());
            }
            let mut len = 0usize;
            unsafe {
                while *ptr.add(len) != 0 {
                    len += 1;
                    if len > 4_000_000 {
                        break;
                    }
                }
            }
            let text = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(ptr, len) });
            unsafe { GlobalUnlock(handle) };
            Ok(text)
        })();
        unsafe { CloseClipboard() };
        result
    }

    pub fn write(text: &str) -> Result<(), String> {
        if !open_retry() {
            return Err("The clipboard is busy. Try again.".to_string());
        }
        let result = (|| {
            if unsafe { EmptyClipboard() } == 0 {
                return Err("Could not clear the clipboard.".to_string());
            }
            let mut utf16: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
            let bytes = utf16.len() * std::mem::size_of::<u16>();
            let mem = unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes) };
            if mem.is_null() {
                return Err("Could not copy to the clipboard.".to_string());
            }
            let dst = unsafe { GlobalLock(mem) } as *mut u16;
            if dst.is_null() {
                unsafe { GlobalFree(mem) };
                return Err("Could not copy to the clipboard.".to_string());
            }
            unsafe {
                std::ptr::copy_nonoverlapping(utf16.as_ptr(), dst, utf16.len());
                GlobalUnlock(mem);
            }
            if unsafe { SetClipboardData(CF_UNICODETEXT, mem) }.is_null() {
                unsafe { GlobalFree(mem) };
                return Err("Could not copy to the clipboard.".to_string());
            }
            utf16.clear();
            Ok(())
        })();
        unsafe { CloseClipboard() };
        result
    }
}

#[cfg(target_os = "windows")]
pub fn read() -> Result<String, String> {
    win::read()
}

#[cfg(target_os = "windows")]
pub fn write(text: &str) -> Result<(), String> {
    win::write(text)
}

#[cfg(not(target_os = "windows"))]
pub fn read() -> Result<String, String> {
    Err("The clipboard works in the Windows app.".to_string())
}

#[cfg(not(target_os = "windows"))]
pub fn write(_text: &str) -> Result<(), String> {
    Err("The clipboard works in the Windows app.".to_string())
}
