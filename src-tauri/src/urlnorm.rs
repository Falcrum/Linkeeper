//! Normalizacja adresów URL do porównywania zakładek.
//!
//! Dwie zakładki uznajemy za tę samą stronę, jeśli po normalizacji mają ten sam klucz:
//! bez schematu (http/https), bez `www.`, bez fragmentu `#`, bez parametrów śledzących,
//! bez końcowego `/`, z małymi literami w nazwie hosta.
use url::Url;

const TRACKING_PREFIXES: &[&str] = &["utm_", "mc_", "pk_", "hsa_"];
const TRACKING_PARAMS: &[&str] = &[
    "fbclid", "gclid", "dclid", "gbraid", "wbraid", "msclkid", "yclid", "igshid", "mkt_tok",
    "_ga", "_gl", "ref_src", "ref_url", "si", "spm", "srsltid",
];

/// Zwraca klucz porównawczy albo `None` dla adresów, których nie porównujemy
/// (np. `javascript:`, `chrome://`, `place:`).
pub fn url_key(raw: &str) -> Option<String> {
    let url = Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);

    let mut key = String::with_capacity(raw.len());
    key.push_str(host);
    if let Some(port) = url.port() {
        key.push(':');
        key.push_str(&port.to_string());
    }

    let path = url.path().trim_end_matches('/');
    key.push_str(path);

    let kept: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(k, _)| {
            let k = k.to_ascii_lowercase();
            !TRACKING_PARAMS.contains(&k.as_str()) && !TRACKING_PREFIXES.iter().any(|p| k.starts_with(p))
        })
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    if !kept.is_empty() {
        key.push('?');
        let q: Vec<String> = kept.iter().map(|(k, v)| if v.is_empty() { k.clone() } else { format!("{k}={v}") }).collect();
        key.push_str(&q.join("&"));
    }
    Some(key)
}

#[cfg(test)]
mod tests {
    use super::url_key;

    #[test]
    fn same_page_variants_match() {
        let a = url_key("https://www.ventusky.com/").unwrap();
        assert_eq!(a, "ventusky.com");
        assert_eq!(url_key("http://ventusky.com").unwrap(), a);
        assert_eq!(url_key("https://VENTUSKY.com/#map").unwrap(), a);
        assert_eq!(url_key("https://ventusky.com/?utm_source=x&fbclid=1").unwrap(), a);
    }

    #[test]
    fn keeps_meaningful_query_and_path() {
        assert_eq!(url_key("https://example.com/a/b/?id=5&utm_medium=x").unwrap(), "example.com/a/b?id=5");
        assert_ne!(url_key("https://example.com/a").unwrap(), url_key("https://example.com/b").unwrap());
        assert_eq!(url_key("https://example.com:8080/").unwrap(), "example.com:8080");
    }

    #[test]
    fn ignores_non_web_urls() {
        assert!(url_key("javascript:alert(1)").is_none());
        assert!(url_key("chrome://settings").is_none());
        assert!(url_key("place:sort=8").is_none());
        assert!(url_key("not a url").is_none());
    }
}
