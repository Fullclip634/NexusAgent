use serde::Serialize;
#[cfg(all(unix, not(target_os = "macos")))]
use std::io::Read;
#[cfg(all(unix, not(target_os = "macos")))]
use std::path::PathBuf;
#[cfg(all(unix, not(target_os = "macos")))]
use std::process::{Command, Stdio};
#[cfg(all(unix, not(target_os = "macos")))]
use std::time::{Duration, Instant};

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

/// `secret-tool lookup` exits 1 with empty stderr when the Secret Service is
/// reachable but the entry does not exist; D-Bus / locked-keyring failures
/// write an error to stderr (or fail to start). Treat only a silent lookup
/// (or a successful one) as an available keyring.
#[cfg(all(unix, not(target_os = "macos")))]
fn secret_probe_available(success: bool, stderr: &str) -> bool {
    success || stderr.trim().is_empty()
}

#[cfg(all(unix, not(target_os = "macos")))]
fn probe_secret_service() -> bool {
    let mut child = match Command::new("secret-tool")
        .args([
            "lookup",
            "service",
            SERVICE_NAME,
            "account",
            "__nexus_keyring_probe__",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(_) => return false,
    };
    let deadline = Instant::now() + Duration::from_millis(1500);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut stderr = String::new();
                if let Some(mut pipe) = child.stderr.take() {
                    let _ = pipe.read_to_string(&mut stderr);
                }
                return secret_probe_available(status.success(), &stderr);
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return false;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

#[tauri::command]
pub async fn get_keychain_status() -> KeychainStatus {
    #[cfg(windows)]
    {
        KeychainStatus {
            available: true,
            backend: "Windows Credential Manager".to_string(),
        }
    }
    #[cfg(target_os = "macos")]
    {
        KeychainStatus {
            available: true,
            backend: "macOS Keychain".to_string(),
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        tauri::async_runtime::spawn_blocking(|| {
            let binary = find_binary_in_path("secret-tool").is_some();
            let available = binary && probe_secret_service();
            KeychainStatus {
                available,
                backend: if available {
                    "libsecret (secret-tool)".to_string()
                } else if binary {
                    "Unavailable (Secret Service locked or not running)".to_string()
                } else {
                    "Unavailable (install libsecret-tools)".to_string()
                },
            }
        })
        .await
        .unwrap_or_else(|_| KeychainStatus {
            available: false,
            backend: "Unavailable (keychain probe failed)".to_string(),
        })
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
// macOS: direct Security.framework / CoreFoundation FFI
//
// Secrets are passed as CFData in memory — never on process argv (`security -w`
// exposes secrets via `ps`). Only `errSecItemNotFound` maps to `Ok(None)` /
// `Ok(())`; locked keychain, permission denied, and other OSStatus errors are
// propagated to the caller so failed reads cannot wipe stored secrets.
// ---------------------------------------------------------------------------
#[cfg(target_os = "macos")]
mod mac_keychain {
    use std::ffi::{c_char, c_void, CString};
    use std::ptr::{addr_of, null, null_mut};

    type CFIndex = isize;
    type OSStatus = i32;
    type CFTypeRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFDataRef = *const c_void;
    type CFDictionaryRef = *const c_void;

    const ERR_SEC_SUCCESS: OSStatus = 0;
    const ERR_SEC_DUPLICATE_ITEM: OSStatus = -25299;
    const ERR_SEC_ITEM_NOT_FOUND: OSStatus = -25300;
    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

    #[repr(C)]
    struct CFDictionaryKeyCallBacks {
        version: CFIndex,
        retain: *const c_void,
        release: *const c_void,
        copy_description: *const c_void,
        equal: *const c_void,
        hash: *const c_void,
    }

    #[repr(C)]
    struct CFDictionaryValueCallBacks {
        version: CFIndex,
        retain: *const c_void,
        release: *const c_void,
        copy_description: *const c_void,
        equal: *const c_void,
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFTypeDictionaryKeyCallBacks: CFDictionaryKeyCallBacks;
        static kCFTypeDictionaryValueCallBacks: CFDictionaryValueCallBacks;
        static kCFBooleanTrue: CFTypeRef;

        fn CFStringCreateWithCString(
            alloc: *const c_void,
            cstr: *const c_char,
            encoding: u32,
        ) -> CFStringRef;
        fn CFStringGetCString(
            string: CFStringRef,
            buffer: *mut c_char,
            buffer_size: CFIndex,
            encoding: u32,
        ) -> u8;
        fn CFDataCreate(alloc: *const c_void, bytes: *const u8, length: CFIndex) -> CFDataRef;
        fn CFDataGetBytePtr(data: CFDataRef) -> *const u8;
        fn CFDataGetLength(data: CFDataRef) -> CFIndex;
        fn CFDictionaryCreate(
            allocator: *const c_void,
            keys: *const CFTypeRef,
            values: *const CFTypeRef,
            num_values: CFIndex,
            key_callbacks: *const CFDictionaryKeyCallBacks,
            value_callbacks: *const CFDictionaryValueCallBacks,
        ) -> CFDictionaryRef;
        fn CFRelease(cf: CFTypeRef);
    }

    #[link(name = "Security", kind = "framework")]
    extern "C" {
        static kSecClass: CFStringRef;
        static kSecClassGenericPassword: CFTypeRef;
        static kSecAttrService: CFStringRef;
        static kSecAttrAccount: CFStringRef;
        static kSecValueData: CFTypeRef;
        static kSecReturnData: CFTypeRef;
        static kSecMatchLimit: CFStringRef;
        static kSecMatchLimitOne: CFTypeRef;

        fn SecItemCopyMatching(query: CFDictionaryRef, result: *mut CFTypeRef) -> OSStatus;
        fn SecItemAdd(attributes: CFDictionaryRef, result: *mut CFTypeRef) -> OSStatus;
        fn SecItemUpdate(query: CFDictionaryRef, attributes_to_update: CFDictionaryRef)
            -> OSStatus;
        fn SecItemDelete(query: CFDictionaryRef) -> OSStatus;
        fn SecCopyErrorMessageString(status: OSStatus, reserved: *mut c_void) -> CFStringRef;
    }

    struct OwnedCf(CFTypeRef);

    impl Drop for OwnedCf {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: pointer was returned by a Core Foundation Create/Copy function.
                unsafe { CFRelease(self.0) };
            }
        }
    }

    fn cf_string(value: &str) -> Result<OwnedCf, String> {
        let c =
            CString::new(value).map_err(|_| "Keychain string contains NUL byte.".to_string())?;
        // SAFETY: valid NUL-terminated C string; default allocator on null.
        let ptr =
            unsafe { CFStringCreateWithCString(null(), c.as_ptr(), K_CF_STRING_ENCODING_UTF8) };
        if ptr.is_null() {
            Err("Failed to allocate CFString for keychain item.".to_string())
        } else {
            Ok(OwnedCf(ptr))
        }
    }

    fn cf_data(value: &[u8]) -> Result<OwnedCf, String> {
        // SAFETY: bytes pointer is valid for value.len() during the call; CFData copies.
        let ptr = unsafe { CFDataCreate(null(), value.as_ptr(), value.len() as CFIndex) };
        if ptr.is_null() {
            Err("Failed to allocate CFData for keychain item.".to_string())
        } else {
            Ok(OwnedCf(ptr))
        }
    }

    fn cf_dict(pairs: &[(CFTypeRef, CFTypeRef)]) -> Result<OwnedCf, String> {
        let keys: Vec<CFTypeRef> = pairs.iter().map(|p| p.0).collect();
        let vals: Vec<CFTypeRef> = pairs.iter().map(|p| p.1).collect();
        // SAFETY: arrays live for the call; standard CFType callbacks retain entries.
        let ptr = unsafe {
            CFDictionaryCreate(
                null(),
                keys.as_ptr(),
                vals.as_ptr(),
                pairs.len() as CFIndex,
                addr_of!(kCFTypeDictionaryKeyCallBacks),
                addr_of!(kCFTypeDictionaryValueCallBacks),
            )
        };
        if ptr.is_null() {
            Err("Failed to allocate CFDictionary for keychain query.".to_string())
        } else {
            Ok(OwnedCf(ptr))
        }
    }

    fn status_message(status: OSStatus) -> String {
        // SAFETY: SecCopyErrorMessageString returns a +1 retained CFStringRef (or null).
        let msg_ref = unsafe { SecCopyErrorMessageString(status, null_mut()) };
        if msg_ref.is_null() {
            return format!("OSStatus {status}");
        }
        let owned = OwnedCf(msg_ref);
        let mut buf = [0u8; 256];
        // SAFETY: owned.0 is a live CFStringRef and buf has buf.len() bytes capacity.
        let ok = unsafe {
            CFStringGetCString(
                owned.0 as CFStringRef,
                buf.as_mut_ptr() as *mut c_char,
                buf.len() as CFIndex,
                K_CF_STRING_ENCODING_UTF8,
            )
        };
        if ok != 0 {
            let end = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
            if let Ok(s) = std::str::from_utf8(&buf[..end]) {
                if !s.is_empty() {
                    return format!("{s} (OSStatus {status})");
                }
            }
        }
        format!("OSStatus {status}")
    }

    struct BaseItems {
        _service: OwnedCf,
        _account: OwnedCf,
        service_ptr: CFTypeRef,
        account_ptr: CFTypeRef,
    }

    fn base_items(service_target: &str, account: &str) -> Result<BaseItems, String> {
        let service = cf_string(service_target)?;
        let account_cf = cf_string(account)?;
        let service_ptr = service.0;
        let account_ptr = account_cf.0;
        Ok(BaseItems {
            _service: service,
            _account: account_cf,
            service_ptr,
            account_ptr,
        })
    }

    fn class_pair() -> (CFTypeRef, CFTypeRef) {
        // SAFETY: reading immutable framework global CFTypeRef constants.
        unsafe { (kSecClass as CFTypeRef, kSecClassGenericPassword) }
    }

    pub fn set(service_target: &str, account: &str, secret: &str) -> Result<(), String> {
        let base = base_items(service_target, account)?;
        let data = cf_data(secret.as_bytes())?;
        let (cls_key, cls_val) = class_pair();
        // SAFETY: framework global CFTypeRef constants are valid non-null pointers.
        let (svc_key, acct_key, val_key) =
            unsafe { (kSecAttrService, kSecAttrAccount, kSecValueData) };

        let query = cf_dict(&[
            (cls_key, cls_val),
            (svc_key, base.service_ptr),
            (acct_key, base.account_ptr),
        ])?;
        let attrs = cf_dict(&[(val_key, data.0)])?;
        // SAFETY: query and attributes are valid CFDictionaryRefs that outlive the call.
        let update_status = unsafe { SecItemUpdate(query.0, attrs.0) };
        if update_status == ERR_SEC_SUCCESS {
            return Ok(());
        }
        if update_status != ERR_SEC_ITEM_NOT_FOUND {
            return Err(format!(
                "macOS Keychain update failed: {}",
                status_message(update_status)
            ));
        }

        let add_dict = cf_dict(&[
            (cls_key, cls_val),
            (svc_key, base.service_ptr),
            (acct_key, base.account_ptr),
            (val_key, data.0),
        ])?;
        // SAFETY: add_dict is a valid CFDictionaryRef; result pointer is not needed.
        let add_status = unsafe { SecItemAdd(add_dict.0, null_mut()) };
        if add_status == ERR_SEC_SUCCESS {
            return Ok(());
        }
        if add_status == ERR_SEC_DUPLICATE_ITEM {
            // Concurrent writer inserted the item between Update and Add — retry update once.
            let retry = unsafe { SecItemUpdate(query.0, attrs.0) };
            if retry == ERR_SEC_SUCCESS {
                return Ok(());
            }
            return Err(format!(
                "macOS Keychain write failed: {}",
                status_message(retry)
            ));
        }
        Err(format!(
            "macOS Keychain add failed: {}",
            status_message(add_status)
        ))
    }

    pub fn get(service_target: &str, account: &str) -> Result<Option<String>, String> {
        let base = base_items(service_target, account)?;
        let (cls_key, cls_val) = class_pair();
        // SAFETY: reading immutable framework global CFTypeRef constants.
        let (svc_key, acct_key, ret_key, lim_key, lim_one, bool_true) = unsafe {
            (
                kSecAttrService,
                kSecAttrAccount,
                kSecReturnData,
                kSecMatchLimit,
                kSecMatchLimitOne,
                kCFBooleanTrue,
            )
        };
        let query = cf_dict(&[
            (cls_key, cls_val),
            (svc_key, base.service_ptr),
            (acct_key, base.account_ptr),
            (ret_key, bool_true),
            (lim_key, lim_one),
        ])?;
        let mut result: CFTypeRef = null();
        // SAFETY: query is a valid CFDictionaryRef; result receives a +1 CFDataRef on success.
        let status = unsafe { SecItemCopyMatching(query.0, &mut result) };
        if status == ERR_SEC_ITEM_NOT_FOUND {
            return Ok(None);
        }
        if status != ERR_SEC_SUCCESS {
            return Err(format!(
                "macOS Keychain read failed: {}",
                status_message(status)
            ));
        }
        if result.is_null() {
            return Ok(None);
        }
        let data = OwnedCf(result);
        // SAFETY: on success with kSecReturnData and generic password class, result is CFDataRef.
        let (ptr, len) = unsafe {
            (
                CFDataGetBytePtr(data.0 as CFDataRef),
                CFDataGetLength(data.0 as CFDataRef),
            )
        };
        if ptr.is_null() || len <= 0 {
            return Ok(Some(String::new()));
        }
        // SAFETY: ptr points to len valid bytes owned by `data` which outlives the slice.
        let slice = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
        Ok(Some(String::from_utf8_lossy(slice).into_owned()))
    }

    pub fn delete(service_target: &str, account: &str) -> Result<(), String> {
        let base = base_items(service_target, account)?;
        let (cls_key, cls_val) = class_pair();
        // SAFETY: framework global CFTypeRef constants are valid non-null pointers.
        let (svc_key, acct_key) = unsafe { (kSecAttrService, kSecAttrAccount) };
        let query = cf_dict(&[
            (cls_key, cls_val),
            (svc_key, base.service_ptr),
            (acct_key, base.account_ptr),
        ])?;
        // SAFETY: query is a valid CFDictionaryRef.
        let status = unsafe { SecItemDelete(query.0) };
        if status == ERR_SEC_SUCCESS || status == ERR_SEC_ITEM_NOT_FOUND {
            return Ok(());
        }
        Err(format!(
            "macOS Keychain delete failed: {}",
            status_message(status)
        ))
    }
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
    mac_keychain::set(&target, account, secret)
}

#[cfg(target_os = "macos")]
fn platform_get(account: &str) -> Result<Option<String>, String> {
    let target = target_name(account)?;
    mac_keychain::get(&target, account)
}

#[cfg(target_os = "macos")]
fn platform_delete(account: &str) -> Result<(), String> {
    let target = target_name(account)?;
    mac_keychain::delete(&target, account)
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
            account,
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
        .args(["lookup", "service", &target, "account", account])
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
        .args(["clear", "service", &target, "account", account])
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

    #[cfg(all(unix, not(target_os = "macos")))]
    #[test]
    fn secret_probe_treats_only_silent_or_successful_lookup_as_available() {
        assert!(secret_probe_available(true, ""));
        // Missing entry: secret-tool exits 1 with empty stderr when the service works.
        assert!(secret_probe_available(false, ""));
        assert!(!secret_probe_available(
            false,
            "Cannot autolaunch D-Bus without X11 $DISPLAY"
        ));
        // Exit code 0 is treated as available even if stderr contains warnings.
        assert!(secret_probe_available(true, "warning"));
    }

    #[test]
    fn validates_keychain_accounts() {
        assert_eq!(validate_account("anthropic").unwrap(), "anthropic");
        assert!(validate_account("").is_err());
        assert!(validate_account("  ").is_err());
        assert!(validate_account("bad\nname").is_err());
        assert!(target_name("openai").unwrap().ends_with(":openai"));
    }
}
