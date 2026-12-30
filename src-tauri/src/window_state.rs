//! Persists the main window's logical size/position between launches in a small
//! JSON file under the app data directory. Implemented in-house so the app does
//! not need another Tauri plugin for window geometry.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const MIN_WIDTH: f64 = 760.0;
pub const MIN_HEIGHT: f64 = 620.0;
const DEFAULT_WIDTH: f64 = 1360.0;
const DEFAULT_HEIGHT: f64 = 860.0;
const STATE_FILE: &str = "window-state.json";
/// How much of the window must stay on the primary monitor for a saved
/// position to be trusted (e.g. after a second display is unplugged).
const MIN_VISIBLE: f64 = 80.0;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct WindowBounds {
    /// Inner (content) size in logical pixels.
    pub width: f64,
    pub height: f64,
    /// Outer top-left corner in logical pixels, when known.
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
}

/// Default size fitted to the primary monitor (the original 1360x860 rule).
pub fn default_bounds(screen_width: f64, screen_height: f64) -> WindowBounds {
    let width = if screen_width.is_finite() {
        (screen_width * 0.92).clamp(MIN_WIDTH, DEFAULT_WIDTH)
    } else {
        DEFAULT_WIDTH
    };
    let height = if screen_height.is_finite() {
        (screen_height * 0.92).clamp(MIN_HEIGHT, DEFAULT_HEIGHT)
    } else {
        DEFAULT_HEIGHT
    };
    WindowBounds {
        width,
        height,
        x: None,
        y: None,
    }
}

/// Validates saved bounds against the current primary monitor: the size is
/// clamped to the monitor and the minimums, and the saved position is kept only
/// when the window's top-left corner lands inside the monitor. Returns `None`
/// for unusable values (non-finite, non-positive).
pub fn sanitize_bounds(
    saved: WindowBounds,
    screen_width: f64,
    screen_height: f64,
) -> Option<WindowBounds> {
    if !saved.width.is_finite()
        || !saved.height.is_finite()
        || saved.width <= 0.0
        || saved.height <= 0.0
    {
        return None;
    }
    let width = saved.width.clamp(MIN_WIDTH, screen_width.max(MIN_WIDTH));
    let height = saved
        .height
        .clamp(MIN_HEIGHT, screen_height.max(MIN_HEIGHT));
    let position = match (saved.x, saved.y) {
        (Some(x), Some(y))
            if x.is_finite()
                && y.is_finite()
                && x >= 0.0
                && y >= 0.0
                && x <= screen_width - MIN_VISIBLE
                && y <= screen_height - MIN_VISIBLE =>
        {
            Some((x, y))
        }
        _ => None,
    };
    Some(WindowBounds {
        width,
        height,
        x: position.map(|p| p.0),
        y: position.map(|p| p.1),
    })
}

fn state_path(data_dir: &Path) -> PathBuf {
    data_dir.join(STATE_FILE)
}

/// Reads saved bounds from `data_dir` and sanitizes them for the given monitor.
pub fn load_bounds(data_dir: &Path, screen_width: f64, screen_height: f64) -> Option<WindowBounds> {
    let raw = fs::read_to_string(state_path(data_dir)).ok()?;
    let saved: WindowBounds = serde_json::from_str(&raw).ok()?;
    sanitize_bounds(saved, screen_width, screen_height)
}

/// Best-effort write; failures are ignored (restoring geometry is a convenience).
pub fn save_bounds(data_dir: &Path, bounds: WindowBounds) {
    let Ok(json) = serde_json::to_string(&bounds) else {
        return;
    };
    if fs::create_dir_all(data_dir).is_err() {
        return;
    }
    let _ = fs::write(state_path(data_dir), json);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("nexus-window-state-{name}-{nanos}"));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn default_bounds_fit_the_monitor_and_respect_the_minimum() {
        let small = default_bounds(1024.0, 700.0);
        assert!(small.width <= 1024.0 && small.height <= 700.0);
        assert_eq!(small.x, None);
        let tiny = default_bounds(600.0, 400.0);
        assert_eq!(tiny.width, MIN_WIDTH);
        assert_eq!(tiny.height, MIN_HEIGHT);
        let large = default_bounds(2560.0, 1440.0);
        assert_eq!(large.width, DEFAULT_WIDTH);
        assert_eq!(large.height, DEFAULT_HEIGHT);
    }

    #[test]
    fn sanitize_clamps_size_and_drops_offscreen_positions() {
        let ok = sanitize_bounds(
            WindowBounds {
                width: 1200.0,
                height: 800.0,
                x: Some(100.0),
                y: Some(50.0),
            },
            1920.0,
            1080.0,
        )
        .unwrap();
        assert_eq!((ok.width, ok.height), (1200.0, 800.0));
        assert_eq!((ok.x, ok.y), (Some(100.0), Some(50.0)));

        // Unplugged second display: a position far off the primary monitor is dropped.
        let off = sanitize_bounds(
            WindowBounds {
                width: 1200.0,
                height: 800.0,
                x: Some(5000.0),
                y: Some(40.0),
            },
            1920.0,
            1080.0,
        )
        .unwrap();
        assert_eq!((off.x, off.y), (None, None));
        assert_eq!((off.width, off.height), (1200.0, 800.0));

        // Oversized / undersized dimensions are clamped to the monitor & minimums.
        let big = sanitize_bounds(
            WindowBounds {
                width: 9000.0,
                height: 9000.0,
                x: None,
                y: None,
            },
            1600.0,
            900.0,
        )
        .unwrap();
        assert_eq!((big.width, big.height), (1600.0, 900.0));
        let tiny = sanitize_bounds(
            WindowBounds {
                width: 300.0,
                height: 200.0,
                x: None,
                y: None,
            },
            1600.0,
            900.0,
        )
        .unwrap();
        assert_eq!((tiny.width, tiny.height), (MIN_WIDTH, MIN_HEIGHT));

        assert!(sanitize_bounds(
            WindowBounds {
                width: f64::NAN,
                height: 700.0,
                x: None,
                y: None,
            },
            1600.0,
            900.0
        )
        .is_none());
        assert!(sanitize_bounds(
            WindowBounds {
                width: 0.0,
                height: 700.0,
                x: None,
                y: None,
            },
            1600.0,
            900.0
        )
        .is_none());
    }

    #[test]
    fn save_and_load_round_trip() {
        let dir = temp_dir("roundtrip");
        let saved = WindowBounds {
            width: 1100.0,
            height: 740.0,
            x: Some(80.0),
            y: Some(60.0),
        };
        save_bounds(&dir, saved);
        assert_eq!(load_bounds(&dir, 1920.0, 1080.0), Some(saved));
        // Garbage in the file is ignored, not fatal.
        let _ = fs::write(state_path(&dir), "not json");
        assert_eq!(load_bounds(&dir, 1920.0, 1080.0), None);
        // Missing directory/file yields None.
        assert_eq!(
            load_bounds(Path::new("/nonexistent-nexus-dir"), 1920.0, 1080.0),
            None
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
