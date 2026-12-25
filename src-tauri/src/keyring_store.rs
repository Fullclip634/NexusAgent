use serde::Serialize;
#[cfg(all(unix, not(target_os = "macos")))]
use std::path::PathBuf;
#[cfg(unix)]
use std::process::{Command, Stdio};

const SERVICE_NAME: &str = "com.nexusagent.desktop";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeychainStatus {
    pub available: bool,
    pub backend: String,
}

fn validate_account(account: &str) -> Result<String, String> {
    let trimmed = account.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || trimmed.contains('\0')
        || trimmed.contains('\n')
        || trimmed.contains('\r')
    {
        return Err("Invalid keychain account identifier.".to_string());
    }
    Ok(trimmed.to_string())
}

fn target_name(account: &str) -> Result<String, String> {
    Ok(format!("{}:{}", SERVICE_NAME, validate_account(account)?))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn find_binary_in_path(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            let exe = dir.join(format!("{name}.exe"));
            if exe.is_file() {
                return Some(exe);
            }
        }
    }
    None
}

#[tauri::command]
pub fn get_keychain_status() -> KeychainStatus {
    #[cfg(windows)]
    {
        return KeychainStatus {
            available: true,
            backend: "Windows Credential Manager".to_string(),
        };
    }
    #[cfg(target_os = "macos")]
    {
        return KeychainStatus {
            available: true,
            backend: "macOS Keychain".to_string(),
        };
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let available = find_binary_in_path("secret-tool").is_some();
        KeychainStatus {
            available,
            backend: if available {
                "libsecret (secret-tool)".to_string()
            } else {
                "Unavailable (install libsecret-tools)".to_string()
            },
        }
    }
    #[cfg(not(any(windows, unix)))]
    {
        KeychainStatus {
            available: false,
            backend: "Unsupported platform".to_string(),
        }
    }
}

#[tauri::command]
pub fn set_api_key(account: String, secret: String) -> Result<(), String> {
    let account = validate_account(&account)?;
    if secret.is_empty() {
        return platform_delete(&account);
    }
    platform_set(&account, &secret)
}

#[tauri::command]
pub fn get_api_key(account: String) -> Result<Option<String>, String> {
    let account = validate_account(&account)?;
    platform_get(&account)
}

#[tauri::command]
pub fn delete_api_key(account: String) -> Result<(), String> {
    let account = validate_account(&account)?;
    platform_delete(&account)
}

// ---------------------------------------------------------------------------
// Windows: native Credential Manager generic credentials via advapi32
// ---------------------------------------------------------------------------
#[cfg(windows)]
mod win_cred {
    use std::ffi::c_void;
    use std::ptr::null_mut;

    const CRED_TYPE_GENERIC: u32 = 1;
    const CRED_PERSIST_LOCAL_MACHINE: u32 = 2;
    const ERROR_NOT_FOUND: i32 = 1168;
    const MAX_BLOB_BYTES: usize = 2560;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[repr(C)]
    struct CredentialW {
        flags: u32,
        credential_type: u32,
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
    extern "system" {
        fn CredWriteW(credential: *const CredentialW, flags: u32) -> i32;
        fn CredReadW(
            target_name: *const u16,
            credential_type: u32,
            flags: u32,
            credential: *mut *mut CredentialW,
        ) -> i32;
        fn CredDeleteW(target_name: *const u16, credential_type: u32, flags: u32) -> i32;
        fn CredFree(buffer: *mut c_void);
    }

    fn to_wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn set(target: &str, secret: &str) -> Result<(), String> {
        let mut bytes = secret.as_bytes().to_vec();
        if bytes.len() > MAX_BLOB_BYTES {
            return Err(format!(
                "API key is too large for Windows Credential Manager ({} bytes, max {}).",
                bytes.len(),
                MAX_BLOB_BYTES
            ));
        }
        let mut target_wide = to_wide(target);
        let mut user_wide = to_wide("NexusAgent");
        let cred = CredentialW {
            flags: 0,
            credential_type: CRED_TYPE_GENERIC,
            target_name: target_wide.as_mut_ptr(),
            comment: null_mut(),
            last_written: FileTime::default(),
            credential_blob_size: bytes.len() as u32,
            credential_blob: if bytes.is_empty() {
                null_mut()
            } else {
                bytes.as_mut_ptr()
            },
            persist: CRED_PERSIST_LOCAL_MACHINE,
            attribute_count: 0,
            attributes: null_mut(),
            target_alias: null_mut(),
            user_name: user_wide.as_mut_ptr(),
        };
        // SAFETY: `cred` points to valid UTF-16 null-terminated strings and a
        // byte buffer that live for the duration of the synchronous call.
        let ok = unsafe { CredWriteW(&cred, 0) };
        if ok == 0 {
            return Err(format!(
                "Windows Credential Manager write failed: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }

    pub fn get(target: &str) -> Result<Option<String>, String> {
        let target_wide = to_wide(target);
        let mut ptr: *mut CredentialW = null_mut();
        // SAFETY: `ptr` is a valid out-pointer; on success CredFree releases it.
        let ok = unsafe { CredReadW(target_wide.as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) };
        if ok == 0 {
            let err = std::io::Error::last_os_error();
            if err.raw_os_error() == Some(ERROR_NOT_FOUND) {
                return Ok(None);
            }
            return Err(format!("Windows Credential Manager read failed: {err}"));
        }
        if ptr.is_null() {
            return Ok(None);
        }
        // SAFETY: pointer was returned by CredReadW and is non-null.
        let result = unsafe {
            let size = (*ptr).credential_blob_size as usize;
            let blob_ptr = (*ptr).credential_blob;
            if size == 0 || blob_ptr.is_null() {
                Ok(Some(String::new()))
            } else {
                let slice = std::slice::from_raw_parts(blob_ptr, size);
                Ok(Some(String::from_utf8_lossy(slice).into_owned()))
            }
        };
        // SAFETY: free the credential buffer allocated by Credential Manager.
        unsafe { CredFree(ptr as *mut c_void) };
        result
    }

    pub fn delete(target: &str) -> Result<(), String> {
        let target_wide = to_wide(target);
        // SAFETY: target_wide is a valid null-terminated UTF-16 string.
        let ok = unsafe { CredDeleteW(target_wide.as_ptr(), CRED_TYPE_GENERIC, 0) };
        if ok == 0 {
            let err = std::io::Error::last_os_error();
            if err.raw_os_error() == Some(ERROR_NOT_FOUND) {
                return Ok(());
            }
            return Err(format!("Windows Credential Manager delete failed: {err}"));
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// macOS: built-in `/usr/bin/security` CLI
// ---------------------------------------------------------------------------
#[cfg(target_os = "macos")]
fn run_security(args: &[&str]) -> Result<std::process::Output, String> {
    Command::new("/usr/bin/security")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Failed to run macOS security tool: {e}"))
}

// ---------------------------------------------------------------------------
// Cross-platform dispatch
// ---------------------------------------------------------------------------
#[cfg(windows)]
fn platform_set(account: &str, secret: &str) -> Result<(), String> {
    win_cred::set(&target_name(account)?, secret)
}

#[cfg(windows)]
fn platform_get(account: &str) -> Result<Option<String>, String> {
    win_cred::get(&target_name(account)?)
}

#[cfg(windows)]
fn platform_delete(account: &str) -> Result<(), String> {
    win_cred::delete(&target_name(account)?)
}

#[cfg(target_os = "macos")]
fn platform_set(account: &str, secret: &str) -> Result<(), String> {
    let target = target_name(account)?;
    let out = run_security(&[
        "add-generic-password",
        "-U",
        "-s",
        &target,
        "-a",
        &account,
        "-w",
        &secret,
    ])?;
    if !out.status.success() {
        return Err(format!(
            "macOS Keychain write failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn platform_get(account: &str) -> Result<Option<String>, String> {
    let target = target_name(account)?;
    let out = run_security(&["find-generic-password", "-s", &target, "-a", &account, "-w"])?;
    if !out.status.success() {
        return Ok(None);
    }
    let raw = String::from_utf8_lossy(&out.stdout).to_string();
    Ok(Some(raw.trim_end_matches(['\r', '\n']).to_string()))
}

#[cfg(target_os = "macos")]
fn platform_delete(account: &str) -> Result<(), String> {
    let target = target_name(account)?;
    let out = run_security(&["delete-generic-password", "-s", &target, "-a", &account])?;
    if !out.status.success() {
        // Exit code 44 is errSecItemNotFound — treat missing items as already deleted.
        let stderr = String::from_utf8_lossy(&out.stderr);
        if out.status.code() != Some(44) && !stderr.contains("could not be found") {
            return Err(format!("macOS Keychain delete failed: {}", stderr.trim()));
        }
    }
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn platform_set(account: &str, secret: &str) -> Result<(), String> {
    use std::io::Write;
    let target = target_name(account)?;
    let label = format!("NexusAgent API Key ({account})");
    let mut child = Command::new("secret-tool")
        .args([
            "store",
            &format!("--label={label}"),
            "service",
            &target,
            "account",
            &account,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to run secret-tool (install libsecret-tools): {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(secret.as_bytes())
            .map_err(|e| format!("Failed to write secret to secret-tool: {e}"))?;
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("secret-tool failed: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "Linux keyring (secret-tool) store failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn platform_get(account: &str) -> Result<Option<String>, String> {
    let target = target_name(account)?;
    let out = Command::new("secret-tool")
        .args(["lookup", "service", &target, "account", &account])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Failed to run secret-tool (install libsecret-tools): {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if stderr.is_empty() {
            return Ok(None);
        }
        return Err(format!("Linux keyring lookup failed: {stderr}"));
    }
    let raw = String::from_utf8_lossy(&out.stdout).to_string();
    Ok(Some(raw.trim_end_matches(['\r', '\n']).to_string()))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn platform_delete(account: &str) -> Result<(), String> {
    let target = target_name(account)?;
    let out = Command::new("secret-tool")
        .args(["clear", "service", &target, "account", &account])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Failed to run secret-tool: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if !stderr.is_empty() {
            return Err(format!("Linux keyring delete failed: {stderr}"));
        }
    }
    Ok(())
}

#[cfg(not(any(windows, unix)))]
fn platform_set(_account: &str, _secret: &str) -> Result<(), String> {
    Err("OS keychain is not supported on this platform.".to_string())
}

#[cfg(not(any(windows, unix)))]
fn platform_get(_account: &str) -> Result<Option<String>, String> {
    Err("OS keychain is not supported on this platform.".to_string())
}

#[cfg(not(any(windows, unix)))]
fn platform_delete(_account: &str) -> Result<(), String> {
    Err("OS keychain is not supported on this platform.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_keychain_accounts() {
        assert_eq!(validate_account("anthropic").unwrap(), "anthropic");
        assert!(validate_account("").is_err());
        assert!(validate_account("  ").is_err());
        assert!(validate_account("bad\nname").is_err());
        assert!(target_name("openai").unwrap().ends_with(":openai"));
    }
}
