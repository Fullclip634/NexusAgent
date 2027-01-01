use super::*;
use std::time::{SystemTime, UNIX_EPOCH};

fn make_temp_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("nexus_agent_cli_{label}_{nanos}"));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn git(dir: &Path, args: &[&str]) {
    let status = std::process::Command::new("git")
        .args(args)
        .current_dir(dir)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "git {:?} failed", args);
}

#[test]
fn quote_posix_shell_escapes_special_chars() {
    assert_eq!(quote_posix_shell("claude"), "claude");
    assert_eq!(
        quote_posix_shell("/usr/local/bin/my cli"),
        "'/usr/local/bin/my cli'"
    );
    assert_eq!(quote_posix_shell("a'b$(whoami)"), "'a'\\''b$(whoami)'");
    assert_eq!(quote_posix_shell(""), "''");
}

#[test]
fn build_cli_arg_variants_handles_claude_verbose_and_stdin() {
    let small = build_cli_arg_variants("claude", "hello", None);
    assert_eq!(
        small[0],
        CliInvocation {
            args: vec![
                "-p".to_string(),
                "hello".to_string(),
                "--output-format".to_string(),
                "stream-json".to_string(),
                "--verbose".to_string(),
                "--include-partial-messages".to_string(),
                "--permission-mode".to_string(),
                "acceptEdits".to_string(),
            ],
            stdin_prompt: None,
        }
    );

    let large_prompt = "x".repeat(STDIN_PROMPT_THRESHOLD_BYTES + 10);
    let large = build_cli_arg_variants("claude", &large_prompt, None);
    assert_eq!(
        large[0].stdin_prompt.as_deref(),
        Some(large_prompt.as_str())
    );
    assert!(!large[0].args.contains(&large_prompt));
}

#[test]
fn build_cli_arg_variants_preserves_prompt_when_override_omits_placeholder() {
    let custom = vec!["--model".to_string(), "fast".to_string()];
    let variants = build_cli_arg_variants("codex", "fix bug", Some(&custom));
    let mut expected_primary = vec!["exec".to_string()];
    expected_primary.extend(custom.clone());
    expected_primary.push("--json".to_string());
    expected_primary.extend(codex_permission_args("auto_edit"));
    expected_primary.push("-".to_string());
    assert_eq!(variants[0].args, expected_primary);
    assert_eq!(variants[0].stdin_prompt.as_deref(), Some("fix bug"));
    assert_eq!(variants[0].args.last().map(String::as_str), Some("-"));
    // Fallback must be a full normal invocation with permission flags, not a bare prompt.
    assert!(variants.len() >= 3);
    for fallback in variants.iter().skip(1) {
        assert!(fallback
            .args
            .windows(2)
            .any(|w| w == ["-s", "workspace-write"]));
        assert!(fallback
            .args
            .windows(2)
            .any(|w| w == ["-c", "approval_policy=\"never\""]));
        assert!(!fallback.args.contains(&"-a".to_string()));
    }

    let with_ph = vec!["exec".to_string(), "{{prompt}}".to_string()];
    let variants_ph = build_cli_arg_variants("codex", "fix bug", Some(&with_ph));
    assert_eq!(
        variants_ph[0].args.first().map(String::as_str),
        Some("exec")
    );
    assert!(variants_ph[0].args.contains(&"fix bug".to_string()));
    assert!(variants_ph[0].args.contains(&"--json".to_string()));
    assert!(variants_ph[0]
        .args
        .windows(2)
        .any(|w| w == ["-s", "workspace-write"]));
    assert!(variants_ph[0]
        .args
        .windows(2)
        .any(|w| w == ["-c", "approval_policy=\"never\""]));
    assert_eq!(variants_ph[0].stdin_prompt, None);
}

#[test]
fn custom_args_strip_conflicting_permission_flags_and_prevent_positional_prompt_leak() {
    let copilot_custom = vec![
        "-p".to_string(),
        "old inline prompt".to_string(),
        "--yes".to_string(),
        "--allow-tool".to_string(),
        "shell".to_string(),
    ];
    let v = build_cli_arg_variants_with_mode(
        "copilot",
        "real prompt",
        Some(&copilot_custom),
        false,
        Some("auto_edit"),
    );
    assert!(!v[0].args.contains(&"old".to_string()));
    assert!(!v[0].args.contains(&"prompt".to_string()));
    assert!(!v[0].args.contains(&"--yes".to_string()));
    assert!(v[0].args.windows(2).any(|w| w == ["--allow-tool", "write"]));
    assert!(v[0].args.windows(2).any(|w| w == ["--deny-tool", "shell"]));
    assert_eq!(v[0].stdin_prompt.as_deref(), Some("real prompt"));

    let cline_custom = vec!["-y".to_string(), "--model".to_string(), "gpt".to_string()];
    let cv = build_cli_arg_variants_with_mode(
        "cline",
        "cline prompt",
        Some(&cline_custom),
        false,
        Some("ask"),
    );
    assert_eq!(
        cv[0].args,
        vec![
            "--json",
            "--model",
            "gpt",
            "--auto-approve",
            "false",
            "cline prompt"
        ]
        .into_iter()
        .map(String::from)
        .collect::<Vec<_>>()
    );
    assert_eq!(cv[0].stdin_prompt, None);

    // `preview_cli_invocations` must reflect the exact builder output.
    let preview =
        preview_cli_invocations("cline".to_string(), Some("ask".to_string()), None, None).unwrap();
    let defaults =
        build_cli_arg_variants_with_mode("cline", "{{prompt}}", None, false, Some("ask"));
    assert_eq!(preview[0].args, defaults[0].args);
    assert_eq!(preview[0].prompt_transport, "argv-positional");
}

#[test]
fn validates_claude_session_ids() {
    assert!(is_valid_session_id("abc-123_DEF"));
    assert!(!is_valid_session_id(""));
    assert!(!is_valid_session_id("-evil-flag"));
    assert!(!is_valid_session_id("a b"));
    assert!(looks_like_stale_session_error(
        "Error: No conversation found with session ID"
    ));
    assert!(!looks_like_stale_session_error("Rate limit exceeded"));
}

#[test]
fn build_cli_arg_variants_force_stdin_for_cmd_wrappers() {
    let variants =
        build_cli_arg_variants_with_mode("claude", "echo & calc", None, true, Some("plan"));
    assert_eq!(
        variants[0].args,
        vec![
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--permission-mode",
            "plan"
        ]
    );
    assert_eq!(variants[0].stdin_prompt.as_deref(), Some("echo & calc"));

    let codex = build_cli_arg_variants_with_mode("codex", "echo & calc", None, true, Some("plan"));
    assert_eq!(
        codex[0].args,
        vec![
            "exec",
            "-s",
            "read-only",
            "-c",
            "approval_policy=\"never\"",
            "--json",
            "--skip-git-repo-check",
            "-"
        ]
    );
    assert_eq!(codex[0].stdin_prompt.as_deref(), Some("echo & calc"));
    for variant in &codex {
        assert!(variant.args.windows(2).any(|w| w == ["-s", "read-only"]));
        assert!(variant
            .args
            .windows(2)
            .any(|w| w == ["-c", "approval_policy=\"never\""]));
        assert!(!variant.args.contains(&"-a".to_string()));
    }

    let agy = build_cli_arg_variants_with_mode(
        "antigravity",
        "echo & calc",
        None,
        true,
        Some("auto_edit"),
    );
    assert_eq!(
        agy[0].args,
        vec![
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--mode",
            "accept-edits"
        ]
    );
    let payload: serde_json::Value =
        serde_json::from_str(agy[0].stdin_prompt.as_deref().unwrap()).unwrap();
    assert_eq!(payload["event"], "user");
    assert_eq!(payload["message"]["content"], "echo & calc");
    assert!(!agy[0].args.iter().any(|a| a.contains("calc")));
    for variant in &agy {
        assert!(variant
            .args
            .windows(2)
            .any(|w| w == ["--mode", "accept-edits"]));
    }
}

#[test]
fn cli_permission_flags_present_on_every_variant_for_all_providers() {
    let providers = [
        "claude",
        "codex",
        "antigravity",
        "opencode",
        "copilot",
        "codebuddy",
        "cline",
        "gemini",
        "kilo",
        "pi",
        "hermes",
        "cursor",
        "grok",
    ];
    for provider in providers {
        for mode in ["plan", "ask", "auto_edit", "full_auto"] {
            let variants =
                build_cli_arg_variants_with_mode(provider, "do the thing", None, true, Some(mode));
            assert!(!variants.is_empty(), "no variants for {provider} in {mode}");
            for variant in &variants {
                if provider == "opencode" {
                    continue; // OpenCode permissions are enforced via env config (plus --auto for full_auto)
                }
                if provider == "antigravity" && mode == "ask" {
                    // agy 1.6.4 has no "default" --mode value; Ask omits --mode and
                    // relies on the CLI's standard headless review behavior.
                    continue;
                }
                if provider == "kilo" && mode == "auto_edit" {
                    // Kilo's default agent is auto-edit; only plan/ask/full_auto need flags.
                    continue;
                }
                if provider == "pi" {
                    // Pi has no permission system: every mode runs with the same flags.
                    continue;
                }
                if provider == "hermes" && mode != "full_auto" {
                    // Hermes fails closed headlessly; only full_auto passes --yolo.
                    continue;
                }
                if provider == "cursor" && mode == "auto_edit" {
                    // Cursor's default agent mode is auto-edit; only plan/ask/full_auto need flags.
                    continue;
                }
                if provider == "grok" && mode == "ask" {
                    // Headless Grok always starts in ask mode; no flag is needed.
                    continue;
                }
                assert!(
                    variant
                        .args
                        .iter()
                        .any(|a| a.starts_with("--permission-mode")
                            || a == "-s"
                            || a.starts_with("--mode")
                            || a.starts_with("--approval-mode")
                            || a == "--agent"
                            || a == "--auto"
                            || a == "--no-ask-user"
                            || a.starts_with("--allow")
                            || a.starts_with("--deny")
                            || a.starts_with("--auto-approve")
                            || a == "-y"
                            || a == "--plan"
                            || a == "--yolo"
                            || a == "--force"
                            || a == "--always-approve"
                            || a == "--dangerously-skip-permissions"),
                    "missing permission flag for {provider}/{mode}: {:?}",
                    variant.args
                );
            }
        }
    }
    assert!(opencode_config_env("plan", None).0.contains("\"deny\""));
    assert!(
        opencode_config_env("auto_edit", None)
            .0
            .contains("\"accept\"")
            || opencode_config_env("auto_edit", None)
                .0
                .contains("\"allow\"")
    );
    assert!(opencode_config_env("full_auto", None)
        .0
        .contains("\"allow\""));
    let claude_plan = build_cli_arg_variants_with_mode("claude", "x", None, true, Some("plan"));
    assert_eq!(claude_plan.len(), 3);
    for variant in &claude_plan {
        assert!(variant
            .args
            .windows(2)
            .any(|w| w == ["--permission-mode", "plan"]));
    }
}

#[test]
fn codex_modes_map_explicitly() {
    assert_eq!(codex_sandbox_for_mode("plan"), "read-only");
    assert_eq!(codex_sandbox_for_mode("ask"), "read-only");
    assert_eq!(codex_sandbox_for_mode("auto_edit"), "workspace-write");
    assert_eq!(codex_sandbox_for_mode("full_auto"), "danger-full-access");
    let full = build_cli_arg_variants_with_mode("codex", "x", None, true, Some("full_auto"));
    assert!(full[0]
        .args
        .windows(2)
        .any(|w| w == ["-s", "danger-full-access"]));
    assert!(full[0]
        .args
        .windows(2)
        .any(|w| w == ["-c", "approval_policy=\"never\""]));
    let ask = build_cli_arg_variants_with_mode("codex", "x", None, true, Some("ask"));
    assert!(ask[0].args.windows(2).any(|w| w == ["-s", "read-only"]));
    assert!(ask[0]
        .args
        .windows(2)
        .any(|w| w == ["-c", "approval_policy=\"never\""]));
    assert!(!ask[0].args.contains(&"-a".to_string()));
}

#[test]
fn resume_invocation_places_codex_sandbox_before_resume_subcommand() {
    let base =
        build_cli_arg_variants_with_mode("codex", "next turn", None, false, Some("auto_edit"));
    let r = build_resume_invocation("codex", &base[0], "auto_edit", "019d-test_123", "next turn");
    assert_eq!(
        r.args,
        vec![
            "exec",
            "-s",
            "workspace-write",
            "--json",
            "resume",
            "019d-test_123",
            "--skip-git-repo-check",
            "-c",
            "approval_policy=\"never\"",
            "-"
        ]
        .into_iter()
        .map(String::from)
        .collect::<Vec<_>>()
    );
    assert_eq!(r.stdin_prompt.as_deref(), Some("next turn"));

    let copilot_base =
        build_cli_arg_variants_with_mode("copilot", "next", None, false, Some("auto_edit"));
    let cr = build_resume_invocation("copilot", &copilot_base[0], "auto_edit", "sess-123", "next");
    assert!(cr.args.contains(&"--resume=sess-123".to_string()));
    assert_eq!(cr.stdin_prompt.as_deref(), Some("next"));
}

#[test]
fn new_cli_providers_build_expected_invocations() {
    let opencode = build_cli_arg_variants_with_mode("opencode", "hello", None, true, Some("plan"));
    assert_eq!(opencode[0].args, vec!["run", "--format", "json"]);
    assert_eq!(opencode[0].stdin_prompt.as_deref(), Some("hello"));
    let opencode_full =
        build_cli_arg_variants_with_mode("opencode", "hello", None, true, Some("full_auto"));
    assert!(opencode_full[0].args.contains(&"--auto".to_string()));

    let copilot = build_cli_arg_variants_with_mode("copilot", "hello", None, true, Some("plan"));
    assert_eq!(copilot[0].args[0], "--output-format");
    assert!(!copilot[0].args.contains(&"-p".to_string()));
    assert!(copilot[0].args.contains(&"--output-format".to_string()));
    assert!(copilot[0].args.contains(&"--no-ask-user".to_string()));
    assert!(copilot[0].args.contains(&"--plan".to_string()));
    assert_eq!(copilot[0].stdin_prompt.as_deref(), Some("hello"));
    let copilot_full =
        build_cli_arg_variants_with_mode("copilot", "hello", None, true, Some("full_auto"));
    assert!(copilot_full[0]
        .args
        .contains(&"--allow-all-tools".to_string()));
    assert!(!copilot_full[0].args.contains(&"--yes".to_string()));

    let codebuddy =
        build_cli_arg_variants_with_mode("codebuddy", "hello", None, true, Some("plan"));
    assert_eq!(codebuddy[0].args[0], "-p");
    assert!(codebuddy[0]
        .args
        .windows(2)
        .any(|w| w == ["--permission-mode", "plan"]));
    let stdin_payload = codebuddy[0].stdin_prompt.as_deref().unwrap();
    assert!(stdin_payload.contains("\"type\":\"user\""));

    let cline = build_cli_arg_variants_with_mode("cline", "hello", None, true, Some("plan"));
    assert_eq!(cline[0].args, vec!["--json", "--plan", CLINE_STDIN_HEADER]);
    assert_eq!(cline[0].stdin_prompt.as_deref(), Some("hello"));
    let cline_default =
        build_cli_arg_variants_with_mode("cline", "hello", None, false, Some("plan"));
    assert_eq!(cline_default[0].args, vec!["--json", "--plan", "hello"]);
    assert_eq!(cline_default[0].stdin_prompt, None);
    let cline_full =
        build_cli_arg_variants_with_mode("cline", "hello", None, true, Some("full_auto"));
    assert_eq!(
        cline_full[0].args,
        vec!["--json", "--auto-approve", "true", CLINE_STDIN_HEADER]
    );
    assert_eq!(cline_full[0].stdin_prompt.as_deref(), Some("hello"));

    let kilo_plan = build_cli_arg_variants_with_mode("kilo", "hello", None, true, Some("plan"));
    assert_eq!(
        kilo_plan[0].args,
        vec!["run", "--format", "json", "--agent", "plan"]
    );
    assert_eq!(kilo_plan[0].stdin_prompt.as_deref(), Some("hello"));
    let kilo_edit =
        build_cli_arg_variants_with_mode("kilo", "hello", None, true, Some("auto_edit"));
    assert_eq!(kilo_edit[0].args, vec!["run", "--format", "json"]);
    let kilo_full =
        build_cli_arg_variants_with_mode("kilo", "hello", None, true, Some("full_auto"));
    assert!(kilo_full[0].args.contains(&"--auto".to_string()));

    let pi_plan = build_cli_arg_variants_with_mode("pi", "hello", None, true, Some("plan"));
    assert_eq!(pi_plan[0].args, vec!["-p", "--mode", "json", "--"]);
    assert_eq!(pi_plan[0].stdin_prompt.as_deref(), Some("hello"));
    let pi_full = build_cli_arg_variants_with_mode("pi", "hello", None, true, Some("full_auto"));
    assert_eq!(pi_full[0].args, pi_plan[0].args);

    let hermes_plan = build_cli_arg_variants_with_mode("hermes", "hello", None, true, Some("plan"));
    assert_eq!(
        hermes_plan[0].args,
        vec!["chat", "--format", "stream-json", "--query-file", "-"]
    );
    assert_eq!(hermes_plan[0].stdin_prompt.as_deref(), Some("hello"));
    let hermes_full =
        build_cli_arg_variants_with_mode("hermes", "hello", None, true, Some("full_auto"));
    assert!(hermes_full[0].args.contains(&"--yolo".to_string()));
    // Older Hermes builds lack --format/--query-file: the fallback variant keeps -Q -q <prompt>.
    assert!(hermes_plan
        .iter()
        .any(|v| v.args.first().map(String::as_str) == Some("chat")
            && v.args.contains(&"-Q".to_string())
            && v.args.contains(&"-q".to_string())
            && v.stdin_prompt.is_none()));
}

#[test]
fn looks_like_flag_error_matches_verbose_and_unknown_flags() {
    assert!(looks_like_flag_error("error: unknown option '--foo'"));
    assert!(looks_like_flag_error(
        "Error: --print with stream-json requires --verbose"
    ));
    assert!(looks_like_flag_error(
        "hermes: error: unrecognized arguments: --format stream-json --query-file -"
    ));
    assert!(!looks_like_flag_error(
        "Authentication failed: please login"
    ));
}

#[cfg(unix)]
#[test]
fn resolve_binary_requires_executable_permission() {
    use std::os::unix::fs::PermissionsExt;

    let dir = make_temp_dir("exec");
    let bin = dir.join("fake-cli");
    std::fs::write(&bin, "#!/bin/sh\necho ok\n").unwrap();

    let mut perms = std::fs::metadata(&bin).unwrap().permissions();
    perms.set_mode(0o644);
    std::fs::set_permissions(&bin, perms).unwrap();
    assert_eq!(
        resolve_binary("fake-cli", Some(bin.to_str().unwrap())),
        None
    );

    let mut perms = std::fs::metadata(&bin).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&bin, perms).unwrap();
    assert_eq!(
        resolve_binary("fake-cli", Some(bin.to_str().unwrap())),
        Some(bin.clone())
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn collects_new_deleted_and_already_dirty_modified_files() {
    let dir = make_temp_dir("gitdiff");
    git(&dir, &["init"]);
    git(&dir, &["config", "user.email", "test@example.com"]);
    git(&dir, &["config", "user.name", "Test"]);

    std::fs::write(dir.join("dirty.txt"), "v1\n").unwrap();
    std::fs::write(dir.join("remove_me.txt"), "bye\n").unwrap();
    git(&dir, &["add", "."]);
    git(&dir, &["commit", "-m", "init"]);

    // Make dirty.txt already modified BEFORE taking snapshot.
    std::fs::write(dir.join("dirty.txt"), "v2\n").unwrap();
    let snap = take_workspace_snapshot(&dir).await;

    // Simulate CLI edits: update dirty.txt again, create new.txt, delete remove_me.txt.
    std::fs::write(dir.join("dirty.txt"), "v3\n").unwrap();
    std::fs::write(dir.join("new.txt"), "hello\n").unwrap();
    std::fs::remove_file(dir.join("remove_me.txt")).unwrap();

    let (diffs, truncated) = collect_modified_files(&dir, snap).await;
    assert_eq!(diffs.len(), 3);
    assert!(!truncated);

    let dirty = diffs
        .iter()
        .find(|d| d.relative_path == "dirty.txt")
        .unwrap();
    assert_eq!(dirty.original_content, "v2\n");
    assert_eq!(dirty.current_content, "v3\n");
    assert!(!dirty.is_new);
    assert!(!dirty.is_deleted);

    let created = diffs.iter().find(|d| d.relative_path == "new.txt").unwrap();
    assert_eq!(created.original_content, "");
    assert_eq!(created.current_content, "hello\n");
    assert!(created.is_new);

    let deleted = diffs
        .iter()
        .find(|d| d.relative_path == "remove_me.txt")
        .unwrap();
    assert_eq!(deleted.original_content, "bye\n");
    assert_eq!(deleted.current_content, "");
    assert!(deleted.is_deleted);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn decode_utf8_streaming_reassembles_split_multibyte_chars() {
    let emoji = "hi 🚀!".as_bytes();
    let mut pending = Vec::new();
    // Split right through the 4-byte rocket emoji (bytes 3..7).
    let part1 = decode_utf8_streaming(&mut pending, &emoji[..5], false);
    let part2 = decode_utf8_streaming(&mut pending, &emoji[5..], true);
    assert_eq!(format!("{part1}{part2}"), "hi 🚀!");
    assert!(pending.is_empty());

    // Trailing truncated bytes flush as replacement char at EOF.
    let mut trunc = Vec::new();
    assert_eq!(decode_utf8_streaming(&mut trunc, &[0xF0, 0x9F], false), "");
    assert_eq!(decode_utf8_streaming(&mut trunc, &[], true), "\u{FFFD}");
}

#[test]
fn should_retry_without_resume_only_once_on_stale_session() {
    assert!(should_retry_without_resume(
        "claude",
        true,
        false,
        Some(1),
        "Error: No conversation found with session ID abc",
        "{\"type\":\"result\",\"is_error\":true}",
    ));
    assert!(!should_retry_without_resume(
        "claude",
        true,
        true,
        Some(1),
        "Error: No conversation found",
        "",
    ));
    // Codex stale rollout errors go to stderr after resume fails.
    assert!(should_retry_without_resume(
        "codex",
        true,
        false,
        Some(1),
        "Error: thread/resume: thread/resume failed: no rollout found for thread id 123 (code -32600)",
        "{\"type\":\"thread.started\"}\n",
    ));
    // Resume ids can come from variant 1+ and stdout carries the stale error JSON.
    assert!(should_retry_without_resume(
        "copilot",
        true,
        false,
        Some(1),
        "",
        "{\"type\":\"error\",\"message\":\"session not found\"}",
    ));
    assert!(!should_retry_without_resume(
        "cline",
        true,
        false,
        Some(1),
        "No conversation found",
        "",
    ));
    assert!(!should_retry_without_resume(
        "claude",
        false,
        false,
        Some(1),
        "No conversation found",
        "",
    ));
}

#[test]
fn antigravity_mode_is_stripped_and_enforced_once_per_mode() {
    // Verified against agy 1.6.4: --mode accepts only accept-edits, auto, plan.
    // Ask omits --mode (standard "request review" behavior in headless mode).
    for (mode, expected_mode_flag) in [
        ("plan", Some("plan")),
        ("ask", None),
        ("auto_edit", Some("accept-edits")),
        ("full_auto", None),
    ] {
        let custom = vec![
            "--mode".to_string(),
            "plan".to_string(),
            "--mode=accept-edits".to_string(),
        ];
        let v = build_cli_arg_variants_with_mode(
            "antigravity",
            "prompt",
            Some(&custom),
            false,
            Some(mode),
        );
        let args = &v[0].args;
        let mode_count = args.iter().filter(|a| a.as_str() == "--mode").count();
        match expected_mode_flag {
            Some(m) => {
                assert_eq!(mode_count, 1, "mode={mode} args={args:?}");
                assert!(args.windows(2).any(|w| w == ["--mode", m]));
                assert!(!args.contains(&"--dangerously-skip-permissions".to_string()));
            }
            None => {
                assert_eq!(mode_count, 0, "mode={mode} must not pass --mode: {args:?}");
                assert_eq!(
                    args.contains(&"--dangerously-skip-permissions".to_string()),
                    mode == "full_auto",
                    "unexpected skip-permissions for {mode}: {args:?}"
                );
            }
        }
    }
}

#[test]
fn antigravity_stdin_fallback_uses_print_flag_not_ndjson_text() {
    let variants =
        build_cli_arg_variants_with_mode("antigravity", "hello agy", None, true, Some("ask"));
    assert!(
        variants.len() >= 2,
        "expected primary + fallback: {variants:?}"
    );
    assert!(variants[0].stdin_prompt.is_some());
    let fallback = &variants[1];
    assert!(fallback.stdin_prompt.is_none());
    assert!(fallback.args.windows(2).any(|w| w == ["-p", "hello agy"]));
    assert!(!fallback.args.iter().any(|a| a == "--input-format"));
}

#[test]
fn mcp_config_json_supports_stdio_http_and_sse() {
    let servers = vec![
        crate::mcp_client::McpServerSpec {
            id: "a".into(),
            name: "local fs".into(),
            transport: None,
            command: "npx".into(),
            args: vec![
                "-y".into(),
                "@modelcontextprotocol/server-filesystem".into(),
            ],
            env: Some(HashMap::from([("ROOT".into(), "/work".into())])),
            url: None,
            headers: None,
            enabled: true,
        },
        crate::mcp_client::McpServerSpec {
            id: "b".into(),
            name: "remote http".into(),
            transport: Some("http".into()),
            command: String::new(),
            args: vec![],
            env: None,
            url: Some("https://mcp.example.com/mcp".into()),
            headers: Some(HashMap::from([(
                "Authorization".into(),
                "Bearer secret".into(),
            )])),
            enabled: true,
        },
        crate::mcp_client::McpServerSpec {
            id: "c".into(),
            name: "legacy sse".into(),
            transport: Some("sse".into()),
            command: String::new(),
            args: vec![],
            env: None,
            url: Some("https://sse.example.com/sse".into()),
            headers: None,
            enabled: true,
        },
    ];
    let json: serde_json::Value =
        serde_json::from_str(&build_mcp_servers_config_json(&servers, None).unwrap()).unwrap();
    let map = json["mcpServers"].as_object().unwrap();
    assert_eq!(map["local_fs"]["command"], "npx");
    assert_eq!(map["local_fs"]["env"]["ROOT"], "/work");
    assert_eq!(map["remote_http"]["type"], "http");
    assert_eq!(map["remote_http"]["url"], "https://mcp.example.com/mcp");
    assert_eq!(
        map["remote_http"]["headers"]["Authorization"],
        "Bearer secret"
    );
    assert_eq!(map["legacy_sse"]["type"], "sse");
    assert_eq!(map["legacy_sse"]["url"], "https://sse.example.com/sse");
}

#[test]
fn codex_mcp_args_emit_toml_overrides_and_skip_sse() {
    let servers = vec![
        crate::mcp_client::McpServerSpec {
            id: "a".into(),
            name: "fs".into(),
            transport: None,
            command: "npx".into(),
            args: vec!["-y".into(), "server".into()],
            env: Some(HashMap::from([("TOKEN".into(), "s3cret".into())])),
            url: None,
            headers: None,
            enabled: true,
        },
        crate::mcp_client::McpServerSpec {
            id: "b".into(),
            name: "web".into(),
            transport: Some("http".into()),
            command: String::new(),
            args: vec![],
            env: None,
            url: Some("http://127.0.0.1:9000/mcp".into()),
            headers: Some(HashMap::from([("X-Key".into(), "abc".into())])),
            enabled: true,
        },
        crate::mcp_client::McpServerSpec {
            id: "c".into(),
            name: "old".into(),
            transport: Some("sse".into()),
            command: String::new(),
            args: vec![],
            env: None,
            url: Some("http://127.0.0.1:9001/sse".into()),
            headers: None,
            enabled: true,
        },
    ];
    let args = codex_mcp_config_args(&servers);
    let joined = args.join(" ");
    assert!(joined.contains("mcp_servers.fs.command=\"npx\""));
    assert!(joined.contains("mcp_servers.fs.args=[\"-y\", \"server\"]"));
    assert!(joined.contains("mcp_servers.fs.env={TOKEN=\"s3cret\"}"));
    assert!(joined.contains("mcp_servers.web.url=\"http://127.0.0.1:9000/mcp\""));
    assert!(joined.contains("mcp_servers.web.http_headers={X-Key=\"abc\"}"));
    assert!(!joined.contains("mcp_servers.old"));
    assert_eq!(args.iter().filter(|a| *a == "-c").count(), 5);
}

#[test]
fn opencode_config_merges_mcp_servers() {
    let servers = vec![
        crate::mcp_client::McpServerSpec {
            id: "a".into(),
            name: "fs".into(),
            transport: None,
            command: "npx".into(),
            args: vec!["-y".into(), "server".into()],
            env: Some(HashMap::from([("TOKEN".into(), "s3cret".into())])),
            url: None,
            headers: None,
            enabled: true,
        },
        crate::mcp_client::McpServerSpec {
            id: "b".into(),
            name: "web".into(),
            transport: Some("http".into()),
            command: String::new(),
            args: vec![],
            env: None,
            url: Some("http://127.0.0.1:9000/mcp".into()),
            headers: Some(HashMap::from([("X-Key".into(), "abc".into())])),
            enabled: true,
        },
    ];
    let (content, _) = opencode_config_env("plan", Some(&servers));
    let json: serde_json::Value = serde_json::from_str(&content).unwrap();
    assert_eq!(json["permission"]["edit"], "deny");
    assert_eq!(json["mcp"]["fs"]["type"], "local");
    assert_eq!(json["mcp"]["fs"]["command"][0], "npx");
    assert_eq!(json["mcp"]["fs"]["environment"]["TOKEN"], "s3cret");
    assert_eq!(json["mcp"]["web"]["type"], "remote");
    assert_eq!(json["mcp"]["web"]["url"], "http://127.0.0.1:9000/mcp");
    assert_eq!(json["mcp"]["web"]["headers"]["X-Key"], "abc");
}

#[test]
fn posix_login_wait_script_is_posix_sh_syntax_clean() {
    let script = posix_login_wait_script("'/bin/echo' 'hello'");
    #[cfg(unix)]
    {
        let status = std::process::Command::new("sh")
            .args(["-n", "-c", &script])
            .status()
            .expect("sh -n runs");
        assert!(status.success(), "sh rejected script: {script}");
    }
    assert!(!script.contains("read -r -p"));
}

#[test]
fn mcp_temp_config_files_are_restricted_and_cleaned_on_drop() {
    let tracked = Arc::new(std::sync::Mutex::new(HashSet::new()));
    let servers = vec![crate::mcp_client::McpServerSpec {
        id: "m1".into(),
        name: "srv".into(),
        transport: None,
        command: "node".into(),
        args: vec![],
        env: Some(HashMap::from([("TOKEN".into(), "SECRET_VALUE".into())])),
        url: None,
        headers: None,
        enabled: true,
    }];
    let guard = write_mcp_config_file(&servers, "sess-1", &tracked, None)
        .unwrap()
        .expect("config written");
    let p = guard.path.clone();
    assert!(p.exists());
    assert!(tracked.lock().unwrap().contains(&p));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "MCP temp config must be 0600");
    }
    // File content holds the env secret on disk only (never argv), removed on drop.
    assert!(std::fs::read_to_string(&p)
        .unwrap()
        .contains("SECRET_VALUE"));
    drop(guard);
    assert!(!p.exists(), "guard drop removes temp config file");
    assert!(tracked.lock().unwrap().is_empty());
}

#[test]
fn approval_bridge_adapter_covers_claude_codebuddy_codex_only_in_prompt_modes() {
    use super::{approval_bridge_adapter, ApprovalBridgeAdapter};
    let enabled = Some(true);
    for mode in ["ask", "auto_edit"] {
        assert_eq!(
            approval_bridge_adapter("claude", mode, enabled, None),
            Some(ApprovalBridgeAdapter::Claude)
        );
        assert_eq!(
            approval_bridge_adapter("codebuddy", mode, enabled, None),
            Some(ApprovalBridgeAdapter::CodeBuddy)
        );
        assert_eq!(
            approval_bridge_adapter("codex", mode, enabled, None),
            Some(ApprovalBridgeAdapter::Codex)
        );
    }
    for mode in ["plan", "full_auto"] {
        for provider in ["claude", "codebuddy", "codex"] {
            assert_eq!(
                approval_bridge_adapter(provider, mode, enabled, None),
                None,
                "{provider} {mode}"
            );
        }
    }
    for provider in [
        "copilot",
        "opencode",
        "cline",
        "antigravity",
        "codebuddy-cli",
    ] {
        assert_eq!(
            approval_bridge_adapter(provider, "ask", enabled, None),
            None,
            "{provider}"
        );
    }
    for provider in ["claude", "codebuddy", "codex"] {
        assert_eq!(
            approval_bridge_adapter(provider, "ask", Some(false), None),
            None,
            "{provider} disabled"
        );
    }

    let mcp_custom = vec!["--mcp-config".to_string(), "mine.json".to_string()];
    let mcp_eq = vec!["--mcp-config=other.json".to_string()];
    assert_eq!(
        approval_bridge_adapter("claude", "ask", enabled, Some(&mcp_custom)),
        None
    );
    assert_eq!(
        approval_bridge_adapter("claude", "ask", enabled, Some(&mcp_eq)),
        None
    );
    // A custom MCP config is Claude-specific and must not disable other CLIs.
    assert_eq!(
        approval_bridge_adapter("codebuddy", "ask", enabled, Some(&mcp_custom)),
        Some(ApprovalBridgeAdapter::CodeBuddy)
    );
    assert_eq!(
        approval_bridge_adapter("codex", "ask", enabled, Some(&mcp_custom)),
        Some(ApprovalBridgeAdapter::Codex)
    );

    let settings_custom = vec!["--settings".to_string(), "mine.json".to_string()];
    let settings_eq = vec!["--settings={\"model\":\"x\"}".to_string()];
    assert_eq!(
        approval_bridge_adapter("codebuddy", "ask", enabled, Some(&settings_custom)),
        None
    );
    assert_eq!(
        approval_bridge_adapter("codebuddy", "ask", enabled, Some(&settings_eq)),
        None
    );
    assert_eq!(
        approval_bridge_adapter("claude", "ask", enabled, Some(&settings_custom)),
        Some(ApprovalBridgeAdapter::Claude)
    );
    // Codex hooks are injected through `-c`, which user args cannot replace.
    assert_eq!(
        approval_bridge_adapter("codex", "ask", enabled, Some(&settings_custom)),
        Some(ApprovalBridgeAdapter::Codex)
    );
}

#[test]
fn codebuddy_hook_settings_route_pretooluse_to_the_bridge() {
    let settings: serde_json::Value =
        serde_json::from_str(&super::codebuddy_hook_settings_json()).expect("valid settings");
    let hook = &settings["hooks"]["PreToolUse"][0];
    assert_eq!(hook["matcher"], "*");
    let command = hook["hooks"][0]["command"].as_str().expect("command");
    assert_eq!(hook["hooks"][0]["type"], "command");
    assert!(command.contains("curl -sS --max-time"));
    assert!(command.contains("$NEXUS_APPROVAL_URL"));
    assert!(command.contains("$NEXUS_APPROVAL_TOKEN"));
    assert!(command.contains("--data-binary @-"));
    assert_eq!(
        hook["hooks"][0]["timeout"],
        serde_json::json!(crate::approval_bridge::HOOK_WAIT_SECONDS)
    );
    // The bearer token itself is never written into the file; the command
    // reads it from the environment at hook time.
    assert!(command.contains("$NEXUS_APPROVAL_TOKEN"));
    assert!(!super::codebuddy_hook_settings_json().contains("nexus_"));
}

#[test]
fn codex_hook_config_is_valid_toml_and_pins_the_bridge_wait() {
    let args = super::codex_hook_config_args();
    assert_eq!(args.len(), 2);
    assert_eq!(args[0], "-c");
    let value = &args[1];
    assert!(value.contains("hooks.PermissionRequest=["));
    assert!(value.contains("command='curl -sS --max-time"));
    assert!(value.contains("$NEXUS_APPROVAL_URL"));
    assert!(value.contains("$NEXUS_APPROVAL_TOKEN"));
    assert!(value.contains("commandWindows='curl.exe -sS --max-time"));
    assert!(value.contains("%NEXUS_APPROVAL_URL%"));
    assert!(value.contains("timeout=605"));
    // Single-quoted TOML literals keep double quotes and $/% intact; the
    // generated command must not contain a single quote that would break them.
    assert!(!value.contains("'\''"));
    let parsed: toml::Value = toml::from_str(value).expect("valid TOML override");
    let handler = &parsed["hooks"]["PermissionRequest"][0]["hooks"][0];
    assert_eq!(handler["type"].as_str(), Some("command"));
    assert_eq!(handler["timeout"].as_integer(), Some(605));
    assert!(handler["command"].as_str().unwrap().contains("curl"));
    assert!(handler["commandWindows"]
        .as_str()
        .unwrap()
        .contains("curl.exe"));
}

#[test]
fn codex_options_are_inserted_before_the_stdin_marker() {
    let mut args: Vec<String> = ["exec", "-s", "read-only", "--json", "-"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let extra: Vec<String> = [
        "--dangerously-bypass-hook-trust",
        "-c",
        "hooks.PermissionRequest=[]",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    super::insert_before_codex_stdin(&mut args, &extra);
    assert_eq!(args.last().map(String::as_str), Some("-"));
    let flag_pos = args
        .iter()
        .position(|a| a == "--dangerously-bypass-hook-trust")
        .expect("flag present");
    assert!(
        flag_pos < args.len() - 1,
        "flag must precede the stdin marker"
    );
    assert_eq!(args[flag_pos + 1], "-c");

    let mut no_marker = vec!["exec".to_string()];
    super::insert_before_codex_stdin(&mut no_marker, &["-c".to_string()]);
    assert_eq!(no_marker, vec!["exec", "-c"]);
}

#[test]
fn claude_custom_args_cannot_override_approval_prompt_tool() {
    let custom = vec![
        "--permission-prompt-tool".to_string(),
        "mcp__other__approve".to_string(),
        "--model".to_string(),
        "opus".to_string(),
    ];
    let variants = build_cli_arg_variants_with_mode(
        "claude",
        "do the thing",
        Some(&custom),
        false,
        Some("ask"),
    );
    assert!(!variants[0].args.iter().any(|a| a == "mcp__other__approve"));
    assert!(variants[0].args.iter().any(|a| a == "--model"));
    assert!(variants[0]
        .args
        .windows(2)
        .any(|w| w == ["--permission-mode", "default"]));
}

#[test]
fn approval_bridge_entry_is_merged_into_claude_mcp_config() {
    let entry = serde_json::json!({
        "type": "http",
        "url": "http://127.0.0.1:43210/mcp",
        "headers": { "Authorization": "Bearer tok" }
    });
    // Bridge-only config (user has no MCP servers) still produces a file.
    let json: serde_json::Value =
        serde_json::from_str(&build_mcp_servers_config_json(&[], Some(entry.clone())).unwrap())
            .unwrap();
    assert_eq!(json["mcpServers"]["nexus_approvals"], entry);

    // User servers and the bridge coexist; a user server cannot shadow the bridge key.
    let servers = vec![crate::mcp_client::McpServerSpec {
        id: "a".into(),
        name: "nexus approvals".into(),
        transport: None,
        command: "node".into(),
        args: vec![],
        env: None,
        url: None,
        headers: None,
        enabled: true,
    }];
    let merged: serde_json::Value =
        serde_json::from_str(&build_mcp_servers_config_json(&servers, Some(entry)).unwrap())
            .unwrap();
    assert_eq!(
        merged["mcpServers"]["nexus_approvals"]["url"],
        "http://127.0.0.1:43210/mcp"
    );
    assert_eq!(merged["mcpServers"].as_object().unwrap().len(), 1);
    assert!(build_mcp_servers_config_json(&[], None).is_none());
}

#[test]
fn opencode_models_verbose_parser_reads_names_variants_and_context() {
    let output = r#"opencode/big-pickle
{
  "id": "big-pickle",
  "name": "Big Pickle",
  "limit": {
    "context": 200000
  },
  "variants": {}
}
opencode/muse
{
  "id": "muse",
  "name": "Muse Ember",
  "limit": {
    "context": 1048576
  },
  "variants": {
    "low": {"reasoningEffort": "low"},
    "high": {"reasoningEffort": "high"}
  }
}
"#;
    let models = parse_opencode_models(output);
    assert_eq!(models.len(), 2);
    assert_eq!(models[0].id, "opencode/big-pickle");
    assert_eq!(models[0].label.as_deref(), Some("Big Pickle"));
    assert_eq!(models[0].context_window.as_deref(), Some("200000"));
    assert!(models[0].effort_levels.is_empty());
    assert_eq!(models[1].id, "opencode/muse");
    assert_eq!(models[1].effort_levels.len(), 2);
    assert!(models[1].effort_levels.contains(&"low".to_string()));
    assert_eq!(models[1].context_window.as_deref(), Some("1048576"));
}

#[test]
fn opencode_models_plain_parser_keeps_provider_model_ids() {
    let output = "opencode/big-pickle\nopencode/deepseek-v4.1-flash-free\n";
    let models = parse_opencode_models(output);
    assert_eq!(models.len(), 2);
    assert_eq!(models[1].id, "opencode/deepseek-v4.1-flash-free");
    assert!(models[1].effort_levels.is_empty());
}

#[test]
fn codex_models_parser_reads_effort_levels_and_context_window() {
    let raw = r#"{"models":[{"slug":"gpt-6.3-astra","display_name":"GPT-6.3-Astra","context_window":272000,"default_reasoning_level":"low","supported_reasoning_levels":[{"effort":"low"},{"effort":"high"}]}]}"#;
    let models = parse_codex_models(raw);
    assert_eq!(models.len(), 1);
    assert_eq!(models[0].id, "gpt-6.3-astra");
    assert_eq!(models[0].label.as_deref(), Some("GPT-6.3-Astra"));
    assert_eq!(models[0].default_effort.as_deref(), Some("low"));
    assert_eq!(models[0].effort_levels, vec!["low", "high"]);
    assert_eq!(models[0].context_window.as_deref(), Some("272000"));
}

#[test]
fn effort_values_are_extracted_from_different_cli_help_formats() {
    let claude = "--effort <level>  Effort level for the current session\n                  (low, medium, high, xhigh, max)\n";
    assert_eq!(
        extract_effort_values(claude, "--effort"),
        vec!["low", "medium", "high", "xhigh", "max"]
    );
    let copilot = "--reasoning-effort <level>  Set reasoning effort [possible values: none, minimal, low, high]\n";
    assert_eq!(
        extract_effort_values(copilot, "--reasoning-effort"),
        vec!["none", "minimal", "low", "high"]
    );
    let cline = "--thinking <level>  Set reasoning effort:\n                      none|low|medium|high|xhigh.\n";
    assert_eq!(
        extract_effort_values(cline, "--thinking"),
        vec!["none", "low", "medium", "high", "xhigh"]
    );
    let pi = "--thinking <level>             Set thinking level: off, minimal, low, medium, high, xhigh, max\n";
    assert_eq!(
        extract_effort_values(pi, "--thinking"),
        vec!["off", "minimal", "low", "medium", "high", "xhigh", "max"]
    );
}

#[test]
fn unsupported_auth_probe_command_is_not_treated_as_signed_out() {
    assert!(looks_like_unsupported_probe(
        "error: unknown option '--status'"
    ));
    assert!(looks_like_unsupported_probe("Usage: agy login [options]"));
    assert!(!looks_like_unsupported_probe(
        "Error: Not signed in. Run `agy login`."
    ));
    assert!(!looks_like_unsupported_probe("Not logged in"));
}

#[test]
fn parse_codex_rate_limits_reads_windows_plan_and_auth_errors() {
    let raw = serde_json::json!({
        "id": 2,
        "result": {
            "rateLimits": {
                "limitId": "codex",
                "limitName": null,
                "planType": "plus",
                "primary": {
                    "usedPercent": 42.5,
                    "windowDurationMins": 300,
                    "resetsAt": 1_700_000_000
                },
                "secondary": {
                    "usedPercent": 12,
                    "windowDurationMins": 10080,
                    "resetsAt": 1_700_500_000
                }
            },
            "rateLimitsByLimitId": {
                "codex": {
                    "limitId": "codex",
                    "primary": { "usedPercent": 42.5, "windowDurationMins": 300 }
                }
            }
        }
    });
    let snapshot = parse_codex_rate_limits_response("codex", &raw);
    assert!(snapshot.error.is_none());
    assert_eq!(snapshot.plan.as_deref(), Some("plus"));
    assert_eq!(snapshot.windows.len(), 2);
    assert_eq!(snapshot.windows[0].id, "primary");
    assert_eq!(snapshot.windows[0].label, "5-hour limit");
    assert_eq!(snapshot.windows[0].used_percent, 42.5);
    assert_eq!(snapshot.windows[0].resets_at, Some(1_700_000_000));
    assert_eq!(snapshot.windows[1].label, "Weekly limit");
    assert_eq!(snapshot.windows[1].used_percent, 12.0);

    let auth_error = serde_json::json!({
        "id": 2,
        "error": {
            "code": -32600,
            "message": "codex account authentication required to read rate limits"
        }
    });
    let snapshot = parse_codex_rate_limits_response("codex", &auth_error);
    assert_eq!(
        snapshot.error.as_deref(),
        Some("Sign in to Codex CLI to view account limits.")
    );
    assert!(snapshot.windows.is_empty());
}

#[test]
fn parse_agy_usage_output_reads_quota_buckets_and_sign_in_errors() {
    let raw = r#"Fetching usage...
{"buckets":[
  {"bucketId":"gemini","displayName":"Gemini","refreshWindowLabel":"5 hours","remainingFraction":0.35,"resetTime":"2026-01-01T12:00:00Z"},
  {"bucketId":"disabled","displayName":"Disabled","remainingFraction":0.5,"disabled":true}
]}"#;
    let snapshot = parse_agy_usage_output("antigravity", raw);
    assert!(snapshot.error.is_none());
    assert_eq!(snapshot.windows.len(), 1);
    assert_eq!(snapshot.windows[0].id, "gemini");
    assert_eq!(snapshot.windows[0].label, "Gemini · 5 hours");
    assert!((snapshot.windows[0].used_percent - 65.0).abs() < 0.01);
    assert_eq!(snapshot.windows[0].remaining_percent, Some(35.0));
    assert_eq!(
        snapshot.windows[0].resets_at_text.as_deref(),
        Some("2026-01-01T12:00:00Z")
    );

    let signed_out = parse_agy_usage_output(
        "antigravity",
        "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.",
    );
    assert_eq!(
        signed_out.error.as_deref(),
        Some("Sign in to Antigravity CLI to view account limits.")
    );
}

#[test]
fn parse_claude_usage_output_reads_summary_text_and_errors() {
    let raw = r#"{"is_error":false,"subtype":"success","result":"Current session\nUsage: 12 input, 3 output"}"#;
    let snapshot = parse_claude_usage_output("claude", raw);
    assert!(snapshot.error.is_none());
    assert_eq!(
        snapshot.summary_text.as_deref(),
        Some("Current session\nUsage: 12 input, 3 output")
    );

    let error = r#"{"is_error":true,"subtype":"error_auth","result":"Not logged in"}"#;
    let snapshot = parse_claude_usage_output("claude", error);
    assert_eq!(snapshot.error.as_deref(), Some("Not logged in"));
    assert!(snapshot.summary_text.is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn codex_app_server_handshake_reads_rate_limit_response() {
    use std::os::unix::fs::PermissionsExt;
    let dir = make_temp_dir("codex_fake");
    let script = dir.join("codex");
    let content = r#"#!/bin/sh
read line
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"userAgent":"fake"}}'
read line
read line
printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"rateLimits":{"limitId":"codex","planType":"pro","primary":{"usedPercent":25,"windowDurationMins":300,"resetsAt":1700000000}}}}'
sleep 1
"#;
    std::fs::write(&script, content).unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let response = retry_while(
        || run_codex_rate_limits(&script),
        |result| !matches!(result, Err(message) if message.contains("Text file busy")),
    )
    .await
    .unwrap();
    let snapshot = parse_codex_rate_limits_response("codex", &response);
    assert!(snapshot.error.is_none());
    assert_eq!(snapshot.plan.as_deref(), Some("pro"));
    assert_eq!(snapshot.windows.len(), 1);
    assert_eq!(snapshot.windows[0].used_percent, 25.0);
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[tokio::test]
async fn kill_process_tree_terminates_child_and_grandchild() {
    let dir = make_temp_dir("kill_tree");
    let pid_file = dir.join("grandchild.pid");
    let script = format!("sleep 30 & echo $! > '{}'; wait", pid_file.display());
    let mut cmd = Command::new("sh");
    cmd.arg("-c")
        .arg(script)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);
    let mut child = cmd.spawn().unwrap();

    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    let grandchild_pid = loop {
        if let Ok(text) = std::fs::read_to_string(&pid_file) {
            if let Ok(pid) = text.trim().parse::<u32>() {
                break pid;
            }
        }
        if std::time::Instant::now() > deadline {
            let _ = child.kill().await;
            panic!("fake CLI never wrote its grandchild pid");
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    };

    kill_process_tree(&mut child).await;

    let mut gone = false;
    for _ in 0..40 {
        let alive = Command::new("kill")
            .arg("-0")
            .arg(grandchild_pid.to_string())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await
            .map(|status| status.success())
            .unwrap_or(false);
        if !alive {
            gone = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(
        gone,
        "grandchild process {grandchild_pid} survived kill_process_tree"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn gemini_models_parser_reads_json_array_object_and_text_fallback() {
    let array = r#"[
      {"modelId":"gemini-3.5-flash","displayName":"Gemini 3.5 Flash","contextLimits":{"inputTokens":1048576}},
      {"id":"gemini-2.5-pro","displayName":"Gemini 2.5 Pro"},
      {"name":"gemini-2.5-flash"},
      {"modelId":"gemini-3.5-flash"}
    ]"#;
    let models = parse_gemini_models(array);
    assert_eq!(
        models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        vec!["gemini-3.5-flash", "gemini-2.5-pro", "gemini-2.5-flash"]
    );
    assert_eq!(models[0].label.as_deref(), Some("Gemini 3.5 Flash"));
    assert_eq!(models[0].context_window.as_deref(), Some("1.05M"));
    assert_eq!(models[1].label.as_deref(), Some("Gemini 2.5 Pro"));
    assert_eq!(models[1].context_window, None);
    assert_eq!(models[2].label, None);

    // `gemini --list-models -o json` may wrap the catalog in an object.
    let wrapped = parse_gemini_models(r#"{"models":[{"modelId":"gemini-x","displayName":"X"}]}"#);
    assert_eq!(wrapped.len(), 1);
    assert_eq!(wrapped[0].id, "gemini-x");
    assert_eq!(wrapped[0].label.as_deref(), Some("X"));

    // A credentials notice on stderr / leading log line must not break parsing.
    let noisy = format!("Loaded cached credentials.\n{array}");
    assert_eq!(parse_gemini_models(&noisy).len(), 3);

    // Older builds print a table instead of JSON.
    let table = "Available Gemini Models:\n\ngemini-2.5-pro (Gemini 2.5 Pro)\n  Description:   Pro model\n  Context limit: 1,048,576 input tokens\n\ngemini-2.5-flash (Gemini 2.5 Flash)\n  Context limit: 1,048,576 input tokens / 65,536 output tokens\n\n";
    let text = parse_gemini_text_models(table);
    assert_eq!(text.len(), 2);
    assert_eq!(text[0].id, "gemini-2.5-pro");
    assert_eq!(text[0].label.as_deref(), Some("Gemini 2.5 Pro"));
    assert_eq!(text[0].context_window.as_deref(), Some("1.05M"));
    assert_eq!(text[1].id, "gemini-2.5-flash");

    // Garbage and empty output degrade to no models (caller falls back to aliases).
    assert!(parse_gemini_models("not json at all").is_empty());
    assert!(parse_gemini_models("").is_empty());
    assert!(parse_gemini_text_models("Available Gemini Models:\n").is_empty());
}

#[test]
fn pi_models_table_parser_reads_ids_and_context() {
    let output = "Provider   Model   Context   Max out   Thinking   Images\n\
anthropic  claude-sonnet-4  200K  64K  yes  yes\n\
openrouter  deepseek/deepseek-chat  128k  8k  no  no\n\
\n\
No models available.\n";
    let models = parse_pi_models(output);
    assert_eq!(
        models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        vec![
            "anthropic/claude-sonnet-4",
            "openrouter/deepseek/deepseek-chat"
        ]
    );
    assert_eq!(models[0].context_window.as_deref(), Some("200k"));
    assert_eq!(models[1].context_window.as_deref(), Some("128k"));

    // Output without the table header yields nothing instead of guessing.
    assert!(parse_pi_models("No models available. Use /login.\n").is_empty());
}

#[test]
fn kilo_models_verbose_parser_reads_names_variants_and_context() {
    let output = r#"kilo/~anthropic/claude-fable-latest
{
  "id": "~anthropic/claude-fable-latest",
  "providerID": "kilo",
  "name": "Anthropic: Claude Fable Latest ($$$$)",
  "variants": {
    "low": { "reasoning": { "enabled": true, "effort": "low" } },
    "high": { "reasoning": { "enabled": true, "effort": "high" } }
  },
  "limit": { "context": 1000000, "output": 128000 }
}
"#;
    let models = parse_opencode_models(output);
    assert_eq!(models.len(), 1);
    assert_eq!(models[0].id, "kilo/~anthropic/claude-fable-latest");
    assert_eq!(
        models[0].label.as_deref(),
        Some("Anthropic: Claude Fable Latest ($$$$)")
    );
    assert_eq!(
        models[0].effort_levels,
        vec!["low".to_string(), "high".to_string()]
    );
    assert_eq!(models[0].context_window.as_deref(), Some("1000000"));
}

#[test]
fn new_cli_provider_specs_and_auth_hints_are_present() {
    for (provider, bin) in [
        ("kilo", "kilo"),
        ("pi", "pi"),
        ("hermes", "hermes"),
        ("cursor", "cursor-agent"),
        ("grok", "grok"),
    ] {
        let spec = provider_spec(provider).unwrap();
        assert_eq!(spec.id, provider);
        assert_eq!(spec.default_bin, bin);
        assert!(!spec.auth_hint.is_empty(), "{provider} auth hint");
    }
    assert_eq!(
        provider_spec("kilo").unwrap().login_args,
        &["auth", "login"]
    );
    assert!(provider_spec("pi").unwrap().login_args.is_empty());
    assert_eq!(provider_spec("hermes").unwrap().login_args, &["auth"]);
    assert_eq!(provider_spec("cursor").unwrap().login_args, &["login"]);
    assert_eq!(provider_spec("grok").unwrap().login_args, &["login"]);
}

#[test]
fn install_specs_cover_every_cli_with_official_commands() {
    let expected = [
        (
            "claude",
            "npm",
            Some("@anthropic-ai/claude-code"),
            "npm install -g @anthropic-ai/claude-code",
        ),
        (
            "codex",
            "npm",
            Some("@openai/codex"),
            "npm install -g @openai/codex",
        ),
        (
            "antigravity",
            "manual",
            None,
            "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        ),
        (
            "opencode",
            "npm",
            Some("opencode-ai"),
            "npm install -g opencode-ai",
        ),
        (
            "copilot",
            "npm",
            Some("@github/copilot"),
            "npm install -g @github/copilot",
        ),
        (
            "codebuddy",
            "npm",
            Some("@tencent-ai/codebuddy-code"),
            "npm install -g @tencent-ai/codebuddy-code",
        ),
        ("cline", "npm", Some("cline"), "npm install -g cline"),
        (
            "gemini",
            "npm",
            Some("@google/gemini-cli"),
            "npm install -g @google/gemini-cli",
        ),
        (
            "kilo",
            "npm",
            Some("@kilocode/cli"),
            "npm install -g @kilocode/cli",
        ),
        (
            "pi",
            "npm",
            Some("@earendil-works/pi-coding-agent"),
            "npm install -g @earendil-works/pi-coding-agent",
        ),
        (
            "hermes",
            "manual",
            None,
            "curl -fsSL https://hermesagent.com/install.sh | bash",
        ),
        (
            "cursor",
            "manual",
            None,
            "curl https://cursor.com/install -fsS | bash",
        ),
        (
            "grok",
            "manual",
            None,
            "curl -fsSL https://x.ai/cli/unified/install.sh | bash",
        ),
    ];
    for (provider, method, package, command) in expected {
        let spec = install_spec(provider).unwrap();
        assert_eq!(spec.method, method, "{provider} method");
        assert_eq!(spec.package, package, "{provider} package");
        assert_eq!(spec.command, command, "{provider} command");
    }
    assert!(install_spec("unknown").is_err());
}

#[test]
fn parse_node_version_orders_releases_numerically() {
    assert_eq!(parse_node_version("v22.22.3"), Some((22, 22, 3)));
    assert_eq!(parse_node_version("20.11.0"), Some((20, 11, 0)));
    assert_eq!(parse_node_version("v18"), Some((18, 0, 0)));
    assert_eq!(parse_node_version("lts"), None);
    assert_eq!(parse_node_version(""), None);
    assert!(parse_node_version("v9.11.2") < parse_node_version("v22.0.0"));
}

#[test]
fn npm_global_bin_dir_follows_platform_layout() {
    let dir = npm_global_bin_dir("  /usr/local  ").unwrap();
    if cfg!(windows) {
        assert_eq!(dir, PathBuf::from("/usr/local"));
    } else {
        assert_eq!(dir, PathBuf::from("/usr/local/bin"));
    }
    assert_eq!(npm_global_bin_dir("   "), None);
}

#[test]
fn install_failure_hint_explains_permission_and_network_errors() {
    let permission = vec!["npm ERR! code EACCES".to_string()];
    assert!(install_failure_hint(&permission)
        .unwrap()
        .contains("user-writable prefix"));
    let network = vec!["npm ERR! code ENOTFOUND".to_string()];
    assert!(install_failure_hint(&network)
        .unwrap()
        .contains("could not reach the registry"));
    assert_eq!(install_failure_hint(&["npm ERR! weird".to_string()]), None);
}

#[cfg(unix)]
#[test]
fn npm_command_puts_npm_bin_dir_first_on_path() {
    let cmd = npm_command(Path::new("/opt/node/bin/npm"), &["--version".to_string()]);
    let std_cmd = cmd.as_std();
    let path = std_cmd
        .get_envs()
        .find(|(key, _)| *key == "PATH")
        .and_then(|(_, value)| value)
        .expect("PATH is set for npm commands");
    assert!(path.to_string_lossy().starts_with("/opt/node/bin:"));
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "manual check against the local Node installation"]
async fn manual_npm_fallback_finds_nvm_install_without_path() {
    let original = std::env::var_os("PATH");
    std::env::remove_var("PATH");
    let npm = resolve_npm();
    let version = match &npm {
        Some(path) => probe_npm_version(path).await,
        None => None,
    };
    let dir = match &npm {
        Some(path) => register_npm_global_bin_dir(path).await,
        None => None,
    };
    if let Some(original) = original {
        std::env::set_var("PATH", original);
    }
    eprintln!("npm={npm:?} version={version:?} bin_dir={dir:?}");
    let npm = npm.expect("npm should be found via nvm fallback");
    assert_eq!(npm.file_name().and_then(|name| name.to_str()), Some("npm"));
    assert!(version.is_some());
    assert!(dir.is_some());
}

#[test]
fn parse_agy_usage_output_reads_grouped_command_data_buckets() {
    let raw = r#"{"command":{"name":"usage","data":{"description":"Model quota","groups":[
      {"name":"Gemini Models","description":"Gemini family","buckets":[
        {"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.69,"reset_time":"2026-12-16T12:16:58Z"},
        {"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":0.97,"reset_time":"2026-12-16T01:24:32Z"}
      ]},
      {"name":"Claude and GPT models","description":"Third-party models","buckets":[
        {"id":"3p-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":1}
      ]}
    ]}}}"#;
    let snapshot = parse_agy_usage_output("antigravity", raw);
    assert!(snapshot.error.is_none());
    assert_eq!(snapshot.windows.len(), 3);
    assert_eq!(snapshot.windows[0].id, "gemini-weekly");
    assert_eq!(
        snapshot.windows[0].label,
        "Gemini Models · Weekly Limit Remaining"
    );
    assert!((snapshot.windows[0].used_percent - 31.0).abs() < 0.01);
    assert_eq!(snapshot.windows[0].remaining_percent, Some(69.0));
    assert_eq!(
        snapshot.windows[0].resets_at_text.as_deref(),
        Some("2026-12-16T12:16:58Z")
    );
    assert_eq!(snapshot.windows[1].id, "gemini-5h");
    assert!((snapshot.windows[1].used_percent - 3.0).abs() < 0.01);
    assert_eq!(snapshot.windows[2].id, "3p-weekly");
    assert_eq!(snapshot.windows[2].used_percent, 0.0);
    assert_eq!(snapshot.windows[2].remaining_percent, Some(100.0));
}

#[test]
fn parse_agy_usage_output_still_reads_legacy_flat_buckets() {
    let raw = r#"{"buckets":[{"bucketId":"gemini","displayName":"Gemini","refreshWindowLabel":"5 hours","remainingFraction":0.5}]}"#;
    let snapshot = parse_agy_usage_output("antigravity", raw);
    assert!(snapshot.error.is_none());
    assert_eq!(snapshot.windows.len(), 1);
    assert_eq!(snapshot.windows[0].label, "Gemini · 5 hours");
}

#[test]
fn parse_agy_models_groups_effort_variants_into_base_models() {
    let raw = "\
gemini-4-neon-high             Gemini 4 Neon (High)
gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)
gemini-4-neon-medium           Gemini 4 Neon (Medium)
gemini-4-neon-low              Gemini 4 Neon (Low)
gemini-pro-orchestrator-neon   Orchestrator (Neon)
gemini-pro-orchestrator        Orchestrator (Carbon)
gemini-pro-orchestrator-argon  Orchestrator (Argon)
";
    let models = parse_agy_models(raw);
    assert_eq!(models.len(), 4);
    assert_eq!(models[0].id, "gemini-4-neon");
    assert_eq!(models[0].label.as_deref(), Some("Gemini 4 Neon"));
    assert_eq!(models[0].default_effort.as_deref(), Some("high"));
    assert_eq!(
        models[0].effort_levels,
        vec!["low", "medium", "high", "xhigh"]
    );
    // Fixed models keep their own id and expose no effort tiers.
    let orchestrator = models
        .iter()
        .find(|m| m.id == "gemini-pro-orchestrator-neon")
        .expect("orchestrator neon listed");
    assert_eq!(orchestrator.label.as_deref(), Some("Orchestrator (Neon)"));
    assert!(orchestrator.effort_levels.is_empty());
}

#[test]
fn managed_args_use_config_override_for_codex_when_effort_flag_is_a_template() {
    let (model_args, effort_args) = build_managed_args(
        "codex",
        Some("gpt-6.1-sol"),
        Some("high"),
        None,
        Some(CODEX_EFFORT_FLAG),
    );
    assert_eq!(model_args, vec!["-m", "gpt-6.1-sol"]);
    assert_eq!(effort_args, vec!["-c", "model_reasoning_effort=high"]);

    let (_, effort_args) = build_managed_args("codex", None, Some("low"), None, Some("--effort"));
    assert_eq!(effort_args, vec!["--effort", "low"]);
}

#[test]
fn managed_args_never_combine_antigravity_suffixed_model_with_effort_flag() {
    let (model_args, effort_args) =
        build_managed_args("antigravity", Some("gemini-4-neon-high"), None, None, None);
    assert_eq!(model_args, vec!["--model", "gemini-4-neon"]);
    assert_eq!(effort_args, vec!["--effort", "high"]);

    let (model_args, effort_args) = build_managed_args(
        "antigravity",
        Some("gemini-4-neon-high"),
        Some("low"),
        None,
        None,
    );
    assert_eq!(model_args, vec!["--model", "gemini-4-neon"]);
    assert_eq!(effort_args, vec!["--effort", "low"]);

    let (model_args, effort_args) = build_managed_args(
        "antigravity",
        Some("gemini-pro-orchestrator"),
        None,
        None,
        None,
    );
    assert_eq!(model_args, vec!["--model", "gemini-pro-orchestrator"]);
    assert!(effort_args.is_empty());
}

#[test]
fn apply_managed_args_does_not_duplicate_codex_effort_override() {
    let mut args = vec![
        "exec".to_string(),
        "-c".to_string(),
        "model_reasoning_effort=low".to_string(),
        "-".to_string(),
    ];
    let effort_args = vec!["-c".to_string(), "model_reasoning_effort=high".to_string()];
    apply_managed_args("codex", &mut args, &[], &effort_args);
    assert_eq!(
        args.iter()
            .filter(|a| a.contains("model_reasoning_effort"))
            .count(),
        1
    );

    // Codex config overrides are global flags and go before the `exec` subcommand.
    let mut args = vec!["exec".to_string(), "-".to_string()];
    apply_managed_args("codex", &mut args, &[], &effort_args);
    assert_eq!(
        args,
        vec![
            "-c".to_string(),
            "model_reasoning_effort=high".to_string(),
            "exec".to_string(),
            "-".to_string()
        ]
    );
}

#[test]
fn parse_opencode_auth_json_and_table() {
    let json = r#"[
      {"id":"anthropic","name":"Anthropic","connections":[{"type":"credential","label":"API key"}]},
      {"id":"openai","name":"OpenAI","connections":[]}
    ]"#;
    let (count, providers) = parse_opencode_auth_json(json).unwrap();
    assert_eq!(count, 1);
    assert_eq!(providers, vec!["Anthropic"]);

    assert_eq!(parse_opencode_auth_json("[]").unwrap(), (0, vec![]));

    let table = "Anthropic   API key   stored\nOpenAI      env       environment\n";
    let (count, providers) = parse_opencode_auth_table(table).unwrap();
    assert_eq!(count, 2);
    assert_eq!(providers, vec!["Anthropic", "OpenAI"]);

    assert_eq!(
        parse_opencode_auth_table("No authenticated integrations").unwrap(),
        (0, vec![])
    );
    assert!(parse_opencode_auth_table("some unrelated error").is_none());
}

#[test]
fn cline_models_merge_models_json_and_providers_json() {
    let models_json = r#"{
      "version": 1,
      "providers": {
        "openai-compatible": {
          "provider": { "name": "Local", "baseUrl": "http://localhost:8080/v1" },
          "models": {
            "muse_glimmer": { "id": "muse_glimmer", "name": "Muse Glimmer", "contextWindow": 200000 },
            "nemo_chonk": { "name": "Nemo Chonk", "contextWindow": 128000 }
          }
        }
      }
    }"#;
    let providers_json = r#"{
      "providers": {
        "anthropic": { "settings": { "apiKey": "sk-ant-x", "model": "claude-sonnet-5-5" } }
      }
    }"#;
    let models = parse_cline_models(Some(models_json), Some(providers_json));
    assert_eq!(models.len(), 3);
    assert_eq!(models[0].id, "muse_glimmer");
    assert_eq!(models[0].label.as_deref(), Some("Muse Glimmer"));
    assert_eq!(models[0].context_window.as_deref(), Some("200000"));
    assert_eq!(models[1].id, "nemo_chonk");
    assert_eq!(models[1].label.as_deref(), Some("Nemo Chonk"));
    assert_eq!(models[2].id, "claude-sonnet-5-5");
    assert_eq!(
        models[2].label.as_deref(),
        Some("claude-sonnet-5-5 (anthropic)")
    );

    // Same model in both files is not duplicated.
    let duplicate = parse_cline_models(
        Some(r#"{"providers":{"p":{"models":{"m1":{"id":"m1","name":"M1"}}}}}"#),
        Some(r#"{"providers":{"p":{"settings":{"model":"m1"}}}}"#),
    );
    assert_eq!(duplicate.len(), 1);
    assert_eq!(duplicate[0].label.as_deref(), Some("M1"));
    assert!(parse_cline_models(None, None).is_empty());
    assert!(parse_cline_models(Some("not json"), Some("{}")).is_empty());
}

#[test]
fn provider_specs_declare_logout_commands_and_fallbacks() {
    // Non-interactive logout commands run directly.
    let direct = [
        ("claude", vec!["auth", "logout"]),
        ("codex", vec!["logout"]),
        ("antigravity", vec!["logout"]),
        ("hermes", vec!["logout"]),
        ("cursor", vec!["logout"]),
    ];
    for (provider, expected) in direct {
        let spec = provider_spec(provider).unwrap();
        assert_eq!(spec.logout_args, expected.as_slice(), "{provider}");
        assert!(!spec.logout_interactive, "{provider}");
    }
    // Interactive logout commands open a terminal (file fallback if no terminal).
    let interactive = [
        ("opencode", vec!["auth", "logout"]),
        ("kilo", vec!["auth", "logout"]),
        ("pi", vec!["auth", "logout"]),
    ];
    for (provider, expected) in interactive {
        let spec = provider_spec(provider).unwrap();
        assert_eq!(spec.logout_args, expected.as_slice(), "{provider}");
        assert!(spec.logout_interactive, "{provider}");
    }
    // No CLI logout command: credentials are cleared from files.
    for provider in ["copilot", "codebuddy", "cline", "gemini", "grok"] {
        let spec = provider_spec(provider).unwrap();
        assert!(spec.logout_args.is_empty(), "{provider}");
        assert!(!spec.logout_interactive, "{provider}");
    }
}

#[test]
fn scrubs_only_secret_fields_from_cline_providers_json() {
    let dir = make_temp_dir("cline_scrub");
    let path = dir.join("providers.json");
    let original = r#"{
      "providers": {
        "anthropic": {
          "settings": {
            "apiKey": "sk-ant-secret",
            "model": "claude-sonnet-5-5",
            "baseUrl": "https://api.anthropic.com"
          }
        },
        "openrouter": {
          "settings": {
            "apiKey": "",
            "model": "deepseek/deepseek-chat",
            "awsAccessKey": "AKIA-secret"
          }
        }
      }
    }"#;
    std::fs::write(&path, original).unwrap();
    assert!(scrub_cline_providers_file(&path));
    let after: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let anthropic = &after["providers"]["anthropic"]["settings"];
    assert!(anthropic.get("apiKey").is_none());
    assert_eq!(anthropic["model"], "claude-sonnet-5-5");
    assert_eq!(anthropic["baseUrl"], "https://api.anthropic.com");
    let openrouter = &after["providers"]["openrouter"]["settings"];
    assert!(openrouter.get("awsAccessKey").is_none());
    assert_eq!(openrouter["model"], "deepseek/deepseek-chat");
    // Nothing left to scrub the second time.
    assert!(!scrub_cline_providers_file(&path));
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
fn write_fake_cli(dir: &Path, name: &str, body: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = dir.join(name);
    std::fs::write(&path, body).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

/// Retries an exec of a freshly written script. On Linux a concurrently forked
/// child from another parallel test can briefly hold the script's write fd,
/// which makes exec fail with ETXTBSY until that child exits; retrying keeps
/// these fake-CLI tests deterministic on loaded CI runners.
#[cfg(unix)]
async fn retry_while<T, F, Fut>(mut run: F, acceptable: impl Fn(&T) -> bool) -> T
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = T>,
{
    let mut last = run().await;
    for _ in 0..8 {
        if acceptable(&last) {
            return last;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        last = run().await;
    }
    last
}

#[cfg(unix)]
#[tokio::test]
async fn opencode_auth_probe_reads_json_list_and_no_integrations_output() {
    let dir = make_temp_dir("opencode_auth");
    let signed_in = write_fake_cli(
        &dir,
        "opencode",
        r#"#!/bin/sh
if [ "$1" = "auth" ] && [ "$2" = "list" ] && [ "$3" = "--format" ]; then
  printf '%s\n' '[{"id":"anthropic","name":"Anthropic","connections":[{"type":"credential","label":"API key"}]}]'
  exit 0
fi
if [ "$1" = "auth" ] && [ "$2" = "list" ]; then
  echo 'No authenticated integrations'
  exit 0
fi
exit 1
"#,
    );
    let info = retry_while(
        || probe_opencode_auth(&signed_in),
        |i| i.state == "signed_in",
    )
    .await;
    assert_eq!(info.state, "signed_in");
    assert!(info.detail.unwrap_or_default().contains("Anthropic"));

    let signed_out = write_fake_cli(
        &dir,
        "opencode-out",
        r#"#!/bin/sh
if [ "$1" = "auth" ] && [ "$2" = "list" ]; then
  echo 'No authenticated integrations'
  exit 0
fi
exit 1
"#,
    );
    let info = retry_while(
        || probe_opencode_auth(&signed_out),
        |i| i.state == "signed_out",
    )
    .await;
    assert_eq!(info.state, "signed_out");
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[tokio::test]
async fn agy_auth_probe_treats_sign_in_wording_as_signed_out_even_on_exit_zero() {
    let dir = make_temp_dir("agy_auth");
    let signed_out = write_fake_cli(
        &dir,
        "agy-please-sign-in",
        r#"#!/bin/sh
if [ "$1" = "login" ] && [ "$2" = "--status" ]; then
  echo "Please sign in to continue."
  exit 0
fi
exit 1
"#,
    );
    let info = retry_while(|| probe_agy_auth(&signed_out), |i| i.state == "signed_out").await;
    assert_eq!(info.state, "signed_out");

    let not_logged_in = write_fake_cli(
        &dir,
        "agy-not-logged-in",
        r#"#!/bin/sh
if [ "$1" = "login" ] && [ "$2" = "--status" ]; then
  echo "Not logged in"
  exit 0
fi
exit 1
"#,
    );
    let info = retry_while(
        || probe_agy_auth(&not_logged_in),
        |i| i.state == "signed_out",
    )
    .await;
    assert_eq!(info.state, "signed_out");

    let signed_in = write_fake_cli(
        &dir,
        "agy-signed-in",
        r#"#!/bin/sh
if [ "$1" = "login" ] && [ "$2" = "--status" ]; then
  echo "Signed in as dev@example.com"
  exit 0
fi
exit 1
"#,
    );
    let info = retry_while(|| probe_agy_auth(&signed_in), |i| i.state == "signed_in").await;
    assert_eq!(info.state, "signed_in");
    assert!(info.detail.unwrap_or_default().contains("dev@example.com"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[tokio::test]
async fn launch_cli_logout_runs_non_interactive_logout_command() {
    let dir = make_temp_dir("cli_logout");
    let claude = write_fake_cli(
        &dir,
        "claude",
        r#"#!/bin/sh
if [ "$1" = "auth" ] && [ "$2" = "logout" ]; then
  echo "Successfully logged out."
  exit 0
fi
exit 1
"#,
    );
    let result = retry_while(
        || async {
            launch_cli_logout(
                "claude".to_string(),
                Some(claude.to_string_lossy().to_string()),
            )
            .await
        },
        |r| r.is_ok(),
    )
    .await
    .unwrap();
    assert!(result.ok);
    assert!(result.used_command);
    assert!(!result.interactive);
    assert!(result.removed.is_empty());
    assert!(result.message.to_lowercase().contains("logged out"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn launch_cli_logout_rejects_unknown_provider() {
    let err = launch_cli_logout("not-a-cli".to_string(), None)
        .await
        .unwrap_err();
    assert!(err.contains("Unsupported CLI provider"));
}

#[test]
fn cursor_cli_builds_headless_stream_json_invocations() {
    let plan = build_cli_arg_variants_with_mode("cursor", "fix it", None, false, Some("plan"));
    assert_eq!(plan.len(), 3);
    let first = plan[0].args.iter().map(String::as_str).collect::<Vec<_>>();
    assert_eq!(
        first,
        vec![
            "-p",
            "--output-format",
            "stream-json",
            "--stream-partial-output",
            "--trust",
            "--mode",
            "plan",
            "--",
            "fix it",
        ]
    );
    assert!(plan[0].stdin_prompt.is_none());
    assert!(
        !plan[1].args.iter().any(|a| a == "--stream-partial-output"),
        "fallback variant must drop the partial-output flag"
    );
    assert!(plan[1].args.iter().any(|a| a == "stream-json"));
    // Last resort variant also drops `--trust` for builds that reject it.
    assert!(!plan[2].args.iter().any(|a| a == "--trust"));
    assert!(plan[2].args.iter().any(|a| a == "stream-json"));

    let ask = build_cli_arg_variants_with_mode("cursor", "q", None, false, Some("ask"));
    assert!(ask[0].args.windows(2).any(|w| w == ["--mode", "ask"]));

    // Auto-edit is Cursor's default agent mode: no mode/force flag.
    let auto = build_cli_arg_variants_with_mode("cursor", "q", None, false, Some("auto_edit"));
    assert!(!auto[0]
        .args
        .iter()
        .any(|a| a == "--force" || a == "--mode" || a == "--yolo"));

    let full = build_cli_arg_variants_with_mode("cursor", "q", None, false, Some("full_auto"));
    assert!(full[0].args.iter().any(|a| a == "--force"));

    // The prompt is positional after `--`, so a leading dash stays a prompt.
    let dashed =
        build_cli_arg_variants_with_mode("cursor", "-weird prompt", None, false, Some("ask"));
    let args = dashed[0]
        .args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>();
    assert_eq!(args[args.len() - 2], "--");
    assert_eq!(args[args.len() - 1], "-weird prompt");
}

#[test]
fn grok_cli_builds_headless_streaming_json_invocations() {
    let auto = build_cli_arg_variants_with_mode("grok", "fix it", None, false, Some("auto_edit"));
    assert_eq!(auto.len(), 3);
    let first = auto[0].args.iter().map(String::as_str).collect::<Vec<_>>();
    assert_eq!(
        first,
        vec![
            "--output-format",
            "streaming-json",
            "--no-auto-update",
            "--allow",
            "Edit",
            "--allow",
            "Write",
            "--single=fix it",
        ]
    );
    assert!(auto[0].stdin_prompt.is_none());
    // Fallback variants for builds without streaming-json / --no-auto-update.
    assert!(auto[1].args.iter().any(|a| a == "json"));
    assert!(!auto[2].args.iter().any(|a| a == "--no-auto-update"));

    let plan = build_cli_arg_variants_with_mode("grok", "q", None, false, Some("plan"));
    assert!(plan[0]
        .args
        .windows(2)
        .any(|w| w == ["--permission-mode", "plan"]));

    let full = build_cli_arg_variants_with_mode("grok", "q", None, false, Some("full_auto"));
    assert!(full[0].args.iter().any(|a| a == "--always-approve"));

    // Headless Grok starts in ask mode already: no permission flags.
    let ask = build_cli_arg_variants_with_mode("grok", "q", None, false, Some("ask"));
    assert!(!ask[0].args.iter().any(|a| {
        a.starts_with("--permission-mode") || a.starts_with("--allow") || a == "--always-approve"
    }));

    // The prompt is attached with `=` so a leading dash is never a flag.
    let dashed = build_cli_arg_variants_with_mode("grok", "-weird", None, false, Some("ask"));
    assert!(dashed[0].args.iter().any(|a| a == "--single=-weird"));
}

#[test]
fn cursor_and_grok_resume_invocations_keep_the_prompt_safe() {
    let cursor = build_cli_arg_variants_with_mode("cursor", "again", None, false, Some("ask"));
    let resumed = build_resume_invocation("cursor", &cursor[0], "ask", "chat-123", "again");
    let args = resumed.args.iter().map(String::as_str).collect::<Vec<_>>();
    let dash = args.iter().position(|a| *a == "--").expect("-- marker");
    assert_eq!(&args[dash - 2..dash], &["--resume", "chat-123"]);
    assert_eq!(args[dash + 1], "again");

    let grok = build_cli_arg_variants_with_mode("grok", "again", None, false, Some("ask"));
    let resumed = build_resume_invocation("grok", &grok[0], "ask", "abc123", "again");
    assert!(resumed.args.windows(2).any(|w| w == ["--resume", "abc123"]));
}

#[test]
fn cursor_custom_args_keep_the_prompt_after_double_dash() {
    let override_args = vec!["--mode".to_string(), "plan".to_string()];
    let variants = build_cli_arg_variants_with_mode(
        "cursor",
        "hello",
        Some(&override_args),
        false,
        Some("plan"),
    );
    let args = variants[0]
        .args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>();
    assert!(args.contains(&"-p"));
    assert!(args.contains(&"stream-json"));
    assert!(args.contains(&"--trust"));
    let dash = args.iter().position(|a| *a == "--").expect("-- marker");
    assert_eq!(args[dash + 1], "hello");
}

#[test]
fn parses_cursor_and_grok_model_lists() {
    let cursor = parse_cursor_models(
        "Available models\n\nauto - Auto\ngpt-5.3-codex-low - Codex 5.3 Low\n\nTip: use --model <id> (or /model <id> in interactive mode) to switch.\n",
    );
    assert_eq!(cursor.len(), 2);
    assert_eq!(cursor[0].id, "auto");
    assert_eq!(cursor[0].label.as_deref(), Some("Auto"));
    assert_eq!(cursor[1].id, "gpt-5.3-codex-low");
    assert!(parse_cursor_models("").is_empty());
    assert!(parse_cursor_models("Available models\nTip: nothing here\n").is_empty());

    let grok = parse_grok_models(
        "You are using XAI_API_KEY.\n\nDefault model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-build\n  - grok-4.5\n",
    );
    assert_eq!(grok.len(), 3);
    assert_eq!(grok[0].id, "grok-4.6");
    assert_eq!(grok[0].label.as_deref(), Some("Default"));
    assert_eq!(grok[1].id, "grok-build");
    assert_eq!(grok[2].id, "grok-4.5");
    assert!(parse_grok_models("You are not authenticated.\n").is_empty());

    // Tolerant of a future JSON catalogue from `cursor-agent models`.
    let cursor_json =
        parse_cursor_models(r#"[{"id":"gpt-5.3","name":"GPT 5.3"},{"id":"auto"},"composer-2"]"#);
    assert_eq!(cursor_json.len(), 3);
    assert_eq!(cursor_json[0].id, "gpt-5.3");
    assert_eq!(cursor_json[0].label.as_deref(), Some("GPT 5.3"));
    assert_eq!(cursor_json[2].id, "composer-2");

    // Tolerant of plain ids after the Grok header and of unicode bullets.
    let grok_plain = parse_grok_models("Available models:\ngrok-4.5\n• grok-build\n");
    assert_eq!(grok_plain.len(), 2);
    assert_eq!(grok_plain[0].id, "grok-4.5");
    assert_eq!(grok_plain[1].id, "grok-build");
}
