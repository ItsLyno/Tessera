const SYSTEM_BACKDROP_BUILD: u32 = 22523;

#[tauri::command]
pub fn set_window_glass(window: tauri::WebviewWindow, enabled: bool) -> bool {
    #[cfg(windows)]
    {
        if enabled && !system_backdrop(sysinfo::System::kernel_version().as_deref()) {
            log::info!("window glass unavailable: Windows build {:?}", sysinfo::System::kernel_version());
            return false;
        }
        let result =
            if enabled { window_vibrancy::apply_acrylic(&window, None) } else { window_vibrancy::clear_acrylic(&window) };
        match result {
            Ok(()) => enabled,
            Err(e) => {
                log::info!("window glass {}: {e}", if enabled { "unavailable" } else { "not cleared" });
                false
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (window, enabled);
        false
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn system_backdrop(build: Option<&str>) -> bool {
    build.and_then(|b| b.trim().parse::<u32>().ok()).is_some_and(|b| b >= SYSTEM_BACKDROP_BUILD)
}

#[cfg(test)]
mod tests {
    use super::system_backdrop;

    #[test]
    fn acrylic_only_where_windows_draws_it_as_a_system_backdrop() {
        assert!(system_backdrop(Some("22631")));
        assert!(system_backdrop(Some("26100")));
        assert!(!system_backdrop(Some("22000")));
        assert!(!system_backdrop(Some("19045")));
        assert!(!system_backdrop(Some("")));
        assert!(!system_backdrop(None));
    }
}
