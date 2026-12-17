//! Zamykanie i ponowne uruchamianie przeglądarek – żeby użytkownik nie musiał robić tego sam.
//!
//! Najpierw prosimy przeglądarkę o zamknięcie (jak kliknięcie „X”), a dopiero gdy nie reaguje
//! – np. Edge działający w tle bez okien – kończymy proces. Przeglądarki zapisują sesję,
//! więc po ponownym uruchomieniu zwykle przywracają karty.
use crate::backup::process_names;
use std::time::{Duration, Instant};

fn is_running(exe: &str) -> bool {
    process_names().iter().any(|p| p.eq_ignore_ascii_case(exe))
}

#[cfg(windows)]
pub(crate) fn run_hidden(program: &str, args: &[&str]) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let _ = std::process::Command::new(program).args(args).creation_flags(CREATE_NO_WINDOW).output();
}

#[cfg(not(windows))]
pub(crate) fn run_hidden(_program: &str, _args: &[&str]) {}

fn taskkill(exe: &str, force: bool) {
    let mut args = vec!["/IM", exe, "/T"];
    if force {
        args.push("/F");
    }
    run_hidden("taskkill", &args);
}

fn wait_until_closed(exes: &[&str], timeout: Duration) -> Vec<String> {
    let start = Instant::now();
    loop {
        let left: Vec<String> = exes.iter().filter(|e| is_running(e)).map(|e| e.to_string()).collect();
        if left.is_empty() || start.elapsed() >= timeout {
            return left;
        }
        std::thread::sleep(Duration::from_millis(400));
    }
}

/// Zamyka podane procesy: grzecznie, a po `grace` – siłą. Zwraca te, które mimo to działają.
pub fn close(exes: &[&str], grace: Duration) -> Vec<String> {
    let mut uniq: Vec<&str> = exes.to_vec();
    uniq.sort_unstable();
    uniq.dedup();
    let running: Vec<&str> = uniq.into_iter().filter(|e| is_running(e)).collect();
    for e in &running {
        taskkill(e, false);
    }
    let left = wait_until_closed(&running, grace);
    if left.is_empty() {
        return left;
    }
    for e in &left {
        taskkill(e, true);
    }
    let refs: Vec<&str> = left.iter().map(String::as_str).collect();
    wait_until_closed(&refs, Duration::from_secs(5))
}

/// Uruchamia przeglądarkę przez Windows (rejestr „App Paths”), bez okna konsoli.
pub fn launch(exe: &str) {
    run_hidden("cmd", &["/C", "start", "", exe]);
}
