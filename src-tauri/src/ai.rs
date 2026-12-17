//! AI przez API Anthropic (Messages API, surowe HTTP – Rust nie ma oficjalnego SDK).
//!
//! Klucz API trzymamy w Menedżerze poświadczeń Windows, nigdy w plikach ani w interfejsie:
//! frontend dostaje tylko informację, czy klucz jest i jakie ma ostatnie 4 znaki.
use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const SERVICE: &str = "com.falcrum.linkeeper";
const USER: &str = "anthropic-api-key";
const API_URL: &str = "https://api.anthropic.com/v1/messages";
const API_VERSION: &str = "2026-10-21";

/// Modele do wyboru w ustawieniach (domyślny: najmocniejszy z rodziny Opus).
pub const MODELS: &[&str] = &["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyStatus {
    pub configured: bool,
    /// Ostatnie 4 znaki klucza, do rozpoznania który jest zapisany.
    pub hint: Option<String>,
}

fn entry() -> Result<keyring::Entry> {
    keyring::Entry::new(SERVICE, USER).context("Menedżer poświadczeń niedostępny")
}

pub fn key() -> Result<Option<String>> {
    match entry()?.get_password() {
        Ok(k) => Ok(Some(k)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(anyhow!(e).context("Nie udało się odczytać klucza")),
    }
}

pub fn status() -> Result<KeyStatus> {
    let k = key()?;
    Ok(KeyStatus {
        configured: k.is_some(),
        hint: k.map(|k| k.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect()),
    })
}

pub fn set_key(k: &str) -> Result<()> {
    let k = k.trim();
    if !k.starts_with("sk-ant-") {
        bail!("To nie wygląda na klucz API Anthropic (powinien zaczynać się od „sk-ant-”).");
    }
    entry()?.set_password(k).context("Nie udało się zapisać klucza")
}

pub fn clear_key() -> Result<()> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(anyhow!(e)),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompleteRequest {
    pub model: String,
    pub system: String,
    pub prompt: String,
    /// JSON Schema odpowiedzi (structured outputs).
    pub schema: Value,
    pub max_tokens: Option<u32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompleteResponse {
    /// Tekst odpowiedzi – JSON zgodny ze schematem.
    pub text: String,
    /// Model, który faktycznie odpowiedział (może być zapasowy).
    pub model: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
}

/// Buduje treść zapytania. Wydzielone, żeby dało się to przetestować bez sieci.
pub fn build_body(req: &CompleteRequest) -> Result<Value> {
    if !MODELS.contains(&req.model.as_str()) {
        bail!("Nieznany model: {}", req.model);
    }
    let mut body = json!({
        "model": req.model,
        "max_tokens": req.max_tokens.unwrap_or(16000),
        "system": req.system,
        "messages": [{ "role": "user", "content": req.prompt }],
        "output_config": {
            // Nazwy i kategorie to proste zadanie – niski wysiłek = szybciej i taniej.
            "effort": "low",
            "format": { "type": "json_schema", "schema": req.schema }
        }
    });
    if uses_fallback(&req.model) {
        // Gdy filtr bezpieczeństwa odmówi, API samo ponowi zapytanie na modelu zapasowym.
        body["fallbacks"] = json!("default");
    }
    Ok(body)
}

fn uses_fallback(model: &str) -> bool {
    model != "claude-haiku-5-5"
}

/// Wyciąga tekst z odpowiedzi API i sprawdza, czy nie została ucięta lub odrzucona.
pub fn parse_response(v: &Value) -> Result<CompleteResponse> {
    match v["stop_reason"].as_str() {
        Some("refusal") => bail!("Model odmówił odpowiedzi na to zapytanie."),
        Some("max_tokens") => bail!("Odpowiedź była zbyt długa i została ucięta – spróbuj mniejszej porcji zakładek."),
        _ => {}
    }
    let text: String = v["content"]
        .as_array()
        .ok_or_else(|| anyhow!("Nieoczekiwana odpowiedź API"))?
        .iter()
        .filter(|b| b["type"] == "text")
        .filter_map(|b| b["text"].as_str())
        .collect();
    if text.trim().is_empty() {
        bail!("API zwróciło pustą odpowiedź.");
    }
    Ok(CompleteResponse {
        text,
        model: v["model"].as_str().unwrap_or_default().to_string(),
        input_tokens: v["usage"]["input_tokens"].as_u64().unwrap_or(0),
        output_tokens: v["usage"]["output_tokens"].as_u64().unwrap_or(0),
    })
}

fn api_error(status: reqwest::StatusCode, v: &Value) -> anyhow::Error {
    let msg = v["error"]["message"].as_str().unwrap_or("");
    match status.as_u16() {
        401 => anyhow!("Klucz API jest nieprawidłowy lub został unieważniony."),
        402 | 403 if msg.contains("credit") => anyhow!("Brak środków na koncie API – doładuj je w Claude Console (Billing)."),
        400 if msg.contains("credit balance") => anyhow!("Brak środków na koncie API – doładuj je w Claude Console (Billing)."),
        429 => anyhow!("Przekroczono limit zapytań – spróbuj za chwilę."),
        529 | 503 => anyhow!("Serwery Anthropic są teraz przeciążone – spróbuj za chwilę."),
        _ => anyhow!("Błąd API ({status}): {msg}"),
    }
}

pub async fn complete(req: CompleteRequest) -> Result<CompleteResponse> {
    let key = key()?.ok_or_else(|| anyhow!("Brak klucza API – dodaj go w Ustawieniach."))?;
    let body = build_body(&req)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(180))
        .build()?;
    let mut rb = client
        .post(API_URL)
        .header("x-api-key", key)
        .header("anthropic-version", API_VERSION)
        .header("content-type", "application/json");
    if uses_fallback(&req.model) {
        rb = rb.header("anthropic-beta", "server-side-fallback-2026-07-01");
    }
    let res = rb.json(&body).send().await.context("Brak połączenia z api.anthropic.com")?;
    let status = res.status();
    let v: Value = res.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(api_error(status, &v));
    }
    parse_response(&v)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(model: &str) -> CompleteRequest {
        CompleteRequest {
            model: model.into(),
            system: "s".into(),
            prompt: "p".into(),
            schema: json!({"type": "object"}),
            max_tokens: None,
        }
    }

    #[test]
    fn body_has_structured_output_and_fallback() {
        let b = build_body(&req("claude-opus-5-5")).unwrap();
        assert_eq!(b["output_config"]["format"]["type"], "json_schema");
        assert_eq!(b["output_config"]["effort"], "low");
        assert_eq!(b["fallbacks"], "default");
        assert!(b.get("thinking").is_none(), "Opus 5.5 nie przyjmuje wyłączania myślenia");
        let h = build_body(&req("claude-haiku-5-5")).unwrap();
        assert!(h.get("fallbacks").is_none(), "Haiku nie ma zapasowego modelu po stronie serwera");
    }

    #[test]
    fn rejects_unknown_model() {
        assert!(build_body(&req("gpt-5")).is_err());
    }

    #[test]
    fn parses_text_and_skips_fallback_blocks() {
        let v = json!({
            "model": "claude-opus-4-8",
            "stop_reason": "end_turn",
            "content": [
                {"type": "fallback", "from": {"model": "claude-opus-5-5"}, "to": {"model": "claude-opus-4-8"}},
                {"type": "text", "text": "{\"items\":[]}"}
            ],
            "usage": {"input_tokens": 10, "output_tokens": 5}
        });
        let r = parse_response(&v).unwrap();
        assert_eq!(r.text, "{\"items\":[]}");
        assert_eq!(r.model, "claude-opus-4-8");
        assert_eq!(r.output_tokens, 5);
    }

    #[test]
    fn reports_refusal_and_truncation() {
        assert!(parse_response(&json!({"stop_reason": "refusal", "content": []})).is_err());
        assert!(parse_response(&json!({"stop_reason": "max_tokens", "content": [{"type":"text","text":"{"}]})).is_err());
    }

    #[test]
    fn key_format_is_checked() {
        assert!(set_key("hello").is_err());
    }
}
