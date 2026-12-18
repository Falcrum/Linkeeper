//! Sprawdzanie, czy strony z zakładek nadal działają.
//!
//! Każdy unikalny adres sprawdzamy raz (HEAD, a gdy serwer go nie lubi – GET), równolegle,
//! ale grzecznie: najwyżej 2 zapytania naraz do jednego serwera. Wynik klasyfikujemy tak,
//! żeby „martwe” znaczyło naprawdę martwe – chwilowe błędy i blokady botów trafiają do
//! osobnych kategorii, a nie do kosza.
use crate::model::now_ms;
use crate::urlnorm::url_key;
use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    /// Działa.
    Ok,
    /// Przeniesiona – działa pod innym adresem.
    Redirect,
    /// Martwa: 404/410, domena nie istnieje, serwer nie odpowiada na połączenia.
    Dead,
    /// Niepewne: przekroczony czas, błąd serwera 5xx, błąd certyfikatu – warto sprawdzić później.
    Unsure,
    /// Wymaga logowania albo blokuje automaty – strona najpewniej działa.
    Blocked,
    /// Nie sprawdzamy (adres lokalny, intranet, nie-http).
    Skipped,
}

impl Status {
    pub fn as_str(self) -> &'static str {
        match self {
            Status::Ok => "ok",
            Status::Redirect => "redirect",
            Status::Dead => "dead",
            Status::Unsure => "unsure",
            Status::Blocked => "blocked",
            Status::Skipped => "skipped",
        }
    }

    pub fn parse(s: &str) -> Status {
        match s {
            "ok" => Status::Ok,
            "redirect" => Status::Redirect,
            "dead" => Status::Dead,
            "blocked" => Status::Blocked,
            "skipped" => Status::Skipped,
            _ => Status::Unsure,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckResult {
    pub url_key: String,
    pub url: String,
    pub status: Status,
    pub code: Option<u16>,
    /// Adres docelowy (dla przekierowań).
    pub final_url: Option<String>,
    /// Krótkie wyjaśnienie po polsku.
    pub reason: String,
    pub checked_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub done: usize,
    pub total: usize,
    pub result: CheckResult,
}

/* ------------------------- Klasyfikacja (bez sieci) ------------------------- */

/// Zwraca powód pominięcia, jeśli adresu nie należy sprawdzać z internetu.
pub fn skip_reason(raw: &str) -> Option<&'static str> {
    let Ok(u) = url::Url::parse(raw) else { return Some("Nieprawidłowy adres") };
    if !matches!(u.scheme(), "http" | "https") {
        return Some("Adres nie jest stroną WWW");
    }
    let host = u.host_str().unwrap_or_default().to_ascii_lowercase();
    let local_suffix = [".local", ".lan", ".internal", ".home", ".localhost", ".corp"];
    if host == "localhost" || !host.contains('.') || local_suffix.iter().any(|s| host.ends_with(s)) {
        return Some("Adres lokalny lub firmowy – sprawdź ręcznie");
    }
    if let Some(url::Host::Ipv4(ip)) = u.host() {
        if ip.is_private() || ip.is_loopback() || ip.is_link_local() {
            return Some("Adres w sieci lokalnej – sprawdź ręcznie");
        }
    }
    None
}

fn looks_like_login(final_url: &str) -> bool {
    let f = final_url.to_ascii_lowercase();
    ["/login", "/signin", "/sign-in", "/auth", "/sso", "/account/login", "accounts.google.com", "login.", "/logowanie"]
        .iter()
        .any(|p| f.contains(p))
}

/// Ocenia odpowiedź HTTP (po przekierowaniach).
pub fn classify_http(code: u16, original: &str, final_url: &str) -> (Status, Option<String>, String) {
    let moved = url_key(original) != url_key(final_url);
    match code {
        200..=299 | 304 if !moved => (Status::Ok, None, "Działa".into()),
        200..=299 | 304 if looks_like_login(final_url) => (Status::Blocked, None, "Przekierowuje do logowania – strona najpewniej działa".into()),
        200..=299 | 304 => {
            let to_root = url::Url::parse(final_url).map(|u| u.path() == "/" && u.query().is_none()).unwrap_or(false)
                && url::Url::parse(original).map(|u| u.path().len() > 1).unwrap_or(false);
            let reason = if to_root {
                "Przekierowuje na stronę główną – podstrona mogła zostać usunięta".to_string()
            } else {
                "Strona przeniosła się pod nowy adres".to_string()
            };
            (Status::Redirect, Some(final_url.to_string()), reason)
        }
        404 => (Status::Dead, None, "Nie znaleziono strony (404)".into()),
        410 => (Status::Dead, None, "Strona została usunięta (410)".into()),
        451 => (Status::Blocked, None, "Niedostępna z powodów prawnych (451)".into()),
        401 | 403 => (Status::Blocked, None, format!("Wymaga logowania lub blokuje automaty ({code})")),
        429 => (Status::Unsure, None, "Serwer ogranicza liczbę zapytań (429) – sprawdź później".into()),
        500..=599 => (Status::Unsure, None, format!("Błąd serwera ({code}) – może być chwilowy")),
        _ => (Status::Unsure, None, format!("Nietypowa odpowiedź serwera ({code})")),
    }
}

/// Ocenia błąd połączenia na podstawie jego opisu (łańcuch błędów reqwest/hyper/systemu).
pub fn classify_error(description: &str, timeout: bool) -> (Status, String) {
    let d = description.to_ascii_lowercase();
    if timeout {
        return (Status::Unsure, "Serwer nie odpowiedział w czasie".into());
    }
    // Windows: „No such host is known”, Linux: „failed to lookup address”, ogólnie „dns error”.
    if d.contains("dns error") || d.contains("no such host") || d.contains("failed to lookup") || d.contains("name or service not known") {
        // Jednorazowy błąd DNS nie przesądza – domena może działać tylko w VPN albo chwilowo nie odpowiadać.
        return (Status::Unsure, "Domena nie odpowiada (DNS) – mogła wygasnąć albo działa tylko w sieci firmowej / VPN".into());
    }
    if d.contains("connection refused") || d.contains("actively refused") || d.contains("(os error 10061)") {
        return (Status::Unsure, "Serwer odrzuca połączenia – może być chwilowo wyłączony".into());
    }
    if d.contains("certificate") || d.contains("tls") || d.contains("handshake") {
        return (Status::Unsure, "Problem z certyfikatem bezpieczeństwa strony".into());
    }
    if d.contains("too many redirects") {
        return (Status::Unsure, "Strona przekierowuje w pętli".into());
    }
    (Status::Unsure, "Nie udało się połączyć".into())
}

/* ------------------------------- Sieć ------------------------------- */

const PARALLEL_HOSTS: usize = 16;
const PER_HOST: usize = 2;

pub fn client() -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Linkeeper/0.1")
        .redirect(reqwest::redirect::Policy::limited(10))
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(15))
        .build()
}

fn error_chain(e: &reqwest::Error) -> String {
    let mut s = e.to_string();
    let mut src = std::error::Error::source(e);
    while let Some(x) = src {
        s.push_str(" | ");
        s.push_str(&x.to_string());
        src = x.source();
    }
    s
}

pub async fn check_one(client: &reqwest::Client, key: &str, url: &str) -> CheckResult {
    let mk = |status, code, final_url, reason: String| CheckResult {
        url_key: key.to_string(),
        url: url.to_string(),
        status,
        code,
        final_url,
        reason,
        checked_at: now_ms(),
    };
    if let Some(r) = skip_reason(url) {
        return mk(Status::Skipped, None, None, r.into());
    }

    // HEAD jest tani; część serwerów go nie obsługuje (405/403/400/501) – wtedy GET.
    let mut res = client.head(url).send().await;
    let retry_get = match &res {
        Ok(r) => matches!(r.status().as_u16(), 400 | 403 | 404 | 405 | 406 | 429 | 500..=599),
        Err(e) => !e.is_timeout(),
    };
    if retry_get {
        let get = client.get(url).header("Accept", "text/html,*/*;q=0.8").send().await;
        // Wynik GET jest pewniejszy – chyba że GET padł, a HEAD dał jakąś odpowiedź.
        if get.is_ok() || res.is_err() {
            res = get;
        }
    }

    match res {
        Ok(r) => {
            let code = r.status().as_u16();
            let (status, final_url, reason) = classify_http(code, url, r.url().as_str());
            mk(status, Some(code), final_url, reason)
        }
        Err(e) => {
            let (status, reason) = classify_error(&error_chain(&e), e.is_timeout());
            mk(status, None, None, reason)
        }
    }
}

/// Sprawdza listę (url_key, url). Zwraca wyniki w kolejności ukończenia.
/// Przerwanie (`cancel`) kończy pracę po bieżących zapytaniach – zwraca to, co zdążyło.
pub async fn check_all(
    items: Vec<(String, String)>,
    cancel: Arc<AtomicBool>,
    on_progress: impl Fn(Progress) + Send + Sync,
) -> anyhow::Result<Vec<CheckResult>> {
    let client = client()?;
    let total = items.len();

    // Grupowanie po serwerze i podział na „pasy” – najwyżej PER_HOST zapytań naraz do jednego serwera.
    let mut by_host: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
    for it in items {
        let host = url::Url::parse(&it.1).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
        by_host.entry(host).or_default().push(it);
    }
    let mut lanes: Vec<Vec<(String, String)>> = Vec::new();
    for (_, list) in by_host {
        let n = PER_HOST.min(list.len());
        let mut split: Vec<Vec<(String, String)>> = vec![Vec::new(); n];
        for (i, it) in list.into_iter().enumerate() {
            split[i % n].push(it);
        }
        lanes.extend(split);
    }
    // Najdłuższe pasy najpierw, żeby nie zostały same na końcu.
    lanes.sort_by_key(|l| std::cmp::Reverse(l.len()));

    let done = std::sync::atomic::AtomicUsize::new(0);
    let results = std::sync::Mutex::new(Vec::with_capacity(total));
    stream::iter(lanes)
        .for_each_concurrent(PARALLEL_HOSTS * PER_HOST, |lane| {
            let (client, cancel, done, results, on_progress) = (&client, &cancel, &done, &results, &on_progress);
            async move {
                for (key, url) in lane {
                    if cancel.load(Ordering::Relaxed) {
                        return;
                    }
                    let r = check_one(client, &key, &url).await;
                    let n = done.fetch_add(1, Ordering::Relaxed) + 1;
                    on_progress(Progress { done: n, total, result: r.clone() });
                    results.lock().unwrap().push(r);
                }
            }
        })
        .await;
    Ok(results.into_inner().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_local_and_non_web() {
        assert!(skip_reason("http://localhost:3000/x").is_some());
        assert!(skip_reason("http://192.168.1.1/").is_some());
        assert!(skip_reason("http://intranet/wiki").is_some());
        assert!(skip_reason("https://nas.local/").is_some());
        assert!(skip_reason("ftp://example.com/").is_some());
        assert!(skip_reason("https://www.ventusky.com/").is_none());
    }

    #[test]
    fn ok_when_only_scheme_or_www_changes() {
        let (s, f, _) = classify_http(200, "http://ventusky.com", "https://www.ventusky.com/");
        assert_eq!(s, Status::Ok);
        assert!(f.is_none());
    }

    #[test]
    fn redirect_to_new_address() {
        let (s, f, r) = classify_http(200, "https://old.example.com/docs", "https://docs.example.com/");
        assert_eq!(s, Status::Redirect);
        assert_eq!(f.as_deref(), Some("https://docs.example.com/"));
        assert!(r.contains("główną"));
        let (s, _, r) = classify_http(200, "https://a.com/x", "https://a.com/y");
        assert_eq!(s, Status::Redirect);
        assert!(r.contains("nowy adres"));
    }

    #[test]
    fn login_redirect_is_not_dead_or_moved() {
        let (s, _, _) = classify_http(200, "https://mail.example.com/inbox", "https://accounts.google.com/signin?continue=x");
        assert_eq!(s, Status::Blocked);
    }

    #[test]
    fn http_codes() {
        assert_eq!(classify_http(404, "https://a.com/x", "https://a.com/x").0, Status::Dead);
        assert_eq!(classify_http(410, "https://a.com/x", "https://a.com/x").0, Status::Dead);
        assert_eq!(classify_http(403, "https://a.com/x", "https://a.com/x").0, Status::Blocked);
        assert_eq!(classify_http(503, "https://a.com/x", "https://a.com/x").0, Status::Unsure);
        assert_eq!(classify_http(429, "https://a.com/x", "https://a.com/x").0, Status::Unsure);
    }

    #[test]
    fn network_errors() {
        // „Martwe” tylko po jawnej odpowiedzi serwera (404/410); problemy z dostępnością – do sprawdzenia.
        assert_eq!(classify_error("error sending request | dns error | No such host is known. (os error 11001)", false).0, Status::Unsure);
        assert_eq!(classify_error("tcp connect error | No connection could be made because the target machine actively refused it. (os error 10061)", false).0, Status::Unsure);
        assert_eq!(classify_error("operation timed out", true).0, Status::Unsure);
        assert_eq!(classify_error("invalid peer certificate: Expired", false).0, Status::Unsure);
    }

    #[test]
    fn status_roundtrip() {
        for s in [Status::Ok, Status::Redirect, Status::Dead, Status::Unsure, Status::Blocked, Status::Skipped] {
            assert_eq!(Status::parse(s.as_str()), s);
        }
    }
}
