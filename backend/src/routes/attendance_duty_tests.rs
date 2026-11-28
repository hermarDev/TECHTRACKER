use super::attendance::schedule_window_contains;

#[test]
fn schedule_window_includes_grace_boundaries() {
    assert!(schedule_window_contains(7 * 60 + 45, "08:00", "16:00", 15));
    assert!(schedule_window_contains(16 * 60 + 15, "08:00", "16:00", 15));
}

#[test]
fn schedule_window_excludes_minutes_outside_grace() {
    assert!(!schedule_window_contains(7 * 60 + 44, "08:00", "16:00", 15));
    assert!(!schedule_window_contains(
        16 * 60 + 16,
        "08:00",
        "16:00",
        15
    ));
}
