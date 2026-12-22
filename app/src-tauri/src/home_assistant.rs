//! Home Assistant REST client for the Smart home and Energy tiles.
//!
//! These requests used to be `fetch` calls from the webview. They carry an
//! Authorization header, so the browser asked Home Assistant for cross-origin
//! permission first, and a default install doesn't grant it: every request
//! failed and the tile looked the same as if the server were off. From here
//! there is no such check, and the failures can be told apart.
//!
//! Reference: https://developers.home-assistant.io/docs/api/rest/

use serde::Serialize;
use serde_json::Value;
use std::io::Read;
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(8);
/// `/api/states` on a large install is a few MB.
const BODY_CAP: u64 = 32 * 1024 * 1024;

/// Why a call failed. The frontend turns each into words
/// (src/state/homeAssistant.ts), so no address or raw error text crosses over:
/// it would end up on screen in streamer mode.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HaError {
    /// The address isn't a usable http(s) URL.
    BadUrl,
    /// 401: wrong, expired or deleted token.
    Unauthorized,
    /// 403: usually an IP ban after failed logins.
    Refused,
    /// No answer: off, wrong address, DNS, TLS or timeout.
    Unreachable,
    /// Something answered, but it isn't Home Assistant.
    NotHomeAssistant,
    /// The address forwards somewhere else, usually http to https.
    Redirected,
    /// Home Assistant answered with an error of its own.
    ServerError,
    /// The request itself makes no sense (bad entity id or service name).
    BadRequest,
}

/// One configured entity. `state` is None when Home Assistant doesn't know it.
#[derive(Serialize, Debug)]
pub struct HaEntity {
    pub entity_id: String,
    pub state: Option<Value>,
}

/// What the entity picker needs; the full attributes stay behind.
#[derive(Serialize, Debug)]
pub struct HaEntitySummary {
    pub entity_id: String,
    pub name: String,
    pub unit: Option<String>,
    pub device_class: Option<String>,
}

struct Client {
    agent: ureq::Agent,
    base: String,
    auth: String,
}

impl Client {
    fn new(base_url: &str, token: &str) -> Result<Self, HaError> {
        let base = base_url.trim().trim_end_matches('/');
        let url = tauri::Url::parse(base).map_err(|_| HaError::BadUrl)?;
        if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
            return Err(HaError::BadUrl);
        }
        // A token pasted with a line break in it can't be sent as a header.
        if token.is_empty() || token.chars().any(char::is_control) {
            return Err(HaError::Unauthorized);
        }
        Ok(Self {
            // Following a redirect drops the token, which would then look rejected.
            agent: ureq::AgentBuilder::new().timeout(TIMEOUT).redirects(0).build(),
            base: base.to_string(),
            auth: format!("Bearer {token}"),
        })
    }

    /// GET a JSON document. `Ok(None)` is a 404, whose meaning depends on the path.
    fn get(&self, path: &str) -> Result<Option<Value>, HaError> {
        let resp = self
            .agent
            .get(&format!("{}{path}", self.base))
            .set("Authorization", &self.auth)
            .call();
        match resp {
            Ok(r) => {
                refuse_redirect(&r)?;
                let mut body = Vec::new();
                r.into_reader()
                    .take(BODY_CAP)
                    .read_to_end(&mut body)
                    .map_err(|_| HaError::Unreachable)?;
                serde_json::from_slice(&body).map(Some).map_err(|_| HaError::NotHomeAssistant)
            }
            Err(ureq::Error::Status(404, _)) => Ok(None),
            Err(e) => Err(classify(&e)),
        }
    }

    /// Is this Home Assistant, and does it accept the token?
    fn check(&self) -> Result<(), HaError> {
        match self.get("/api/")? {
            Some(v) if v.get("message").is_some() => Ok(()),
            _ => Err(HaError::NotHomeAssistant),
        }
    }
}

/// With redirects off, ureq hands a 3xx back as a success.
fn refuse_redirect(r: &ureq::Response) -> Result<(), HaError> {
    if (300..400).contains(&r.status()) { Err(HaError::Redirected) } else { Ok(()) }
}

fn classify(e: &ureq::Error) -> HaError {
    match e {
        ureq::Error::Status(401, _) => HaError::Unauthorized,
        ureq::Error::Status(403, _) => HaError::Refused,
        ureq::Error::Status(..) => HaError::ServerError,
        ureq::Error::Transport(_) => HaError::Unreachable,
    }
}

fn is_name(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// Splits `light.kitchen` into its two halves, refusing anything that could
/// change the request path.
fn split_entity_id(id: &str) -> Option<(&str, &str)> {
    let (domain, object) = id.split_once('.')?;
    (is_name(domain) && is_name(object)).then_some((domain, object))
}

fn states_blocking(base_url: &str, token: &str, entity_ids: &[String]) -> Result<Vec<HaEntity>, HaError> {
    let client = Client::new(base_url, token)?;
    let mut out = Vec::with_capacity(entity_ids.len());
    // One at a time over a kept-alive connection. The first real failure ends
    // it: with the server off, every further entity would wait out a timeout.
    for id in entity_ids {
        let state = match split_entity_id(id) {
            Some(_) => client.get(&format!("/api/states/{id}"))?.filter(|v| v.get("state").is_some()),
            None => None,
        };
        out.push(HaEntity { entity_id: id.clone(), state });
    }
    // Nothing found at all may mean this isn't Home Assistant. An empty list
    // asks only that: it is the connection test.
    if out.iter().all(|e| e.state.is_none()) {
        client.check()?;
    }
    Ok(out)
}

fn entities_blocking(base_url: &str, token: &str) -> Result<Vec<HaEntitySummary>, HaError> {
    let all = Client::new(base_url, token)?.get("/api/states")?.ok_or(HaError::NotHomeAssistant)?;
    let list = all.as_array().ok_or(HaError::NotHomeAssistant)?;
    let mut out: Vec<HaEntitySummary> = list
        .iter()
        .filter_map(|e| {
            let entity_id = e.get("entity_id")?.as_str()?.to_string();
            let attr = |k: &str| e.pointer(&format!("/attributes/{k}")).and_then(Value::as_str).map(str::to_string);
            Some(HaEntitySummary {
                name: attr("friendly_name").unwrap_or_else(|| entity_id.clone()),
                unit: attr("unit_of_measurement"),
                device_class: attr("device_class"),
                entity_id,
            })
        })
        .collect();
    out.sort_by(|a, b| a.entity_id.cmp(&b.entity_id));
    Ok(out)
}

fn call_service_blocking(base_url: &str, token: &str, entity_id: &str, service: &str) -> Result<(), HaError> {
    let (domain, _) = split_entity_id(entity_id).ok_or(HaError::BadRequest)?;
    if !is_name(service) {
        return Err(HaError::BadRequest);
    }
    let client = Client::new(base_url, token)?;
    client
        .agent
        .post(&format!("{}/api/services/{domain}/{service}", client.base))
        .set("Authorization", &client.auth)
        .send_json(serde_json::json!({ "entity_id": entity_id }))
        .map_err(|e| classify(&e))
        .and_then(|r| refuse_redirect(&r))
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, HaError> + Send + 'static,
) -> Result<T, HaError> {
    tokio::task::spawn_blocking(work).await.map_err(|_| HaError::ServerError)?
}

/// Current state of each entity. With no entities it only tests the connection.
#[tauri::command]
pub async fn ha_states(base_url: String, token: String, entity_ids: Vec<String>) -> Result<Vec<HaEntity>, HaError> {
    blocking(move || states_blocking(&base_url, &token, &entity_ids)).await
}

/// Every entity Home Assistant has, for the picker.
#[tauri::command]
pub async fn ha_entities(base_url: String, token: String) -> Result<Vec<HaEntitySummary>, HaError> {
    blocking(move || entities_blocking(&base_url, &token)).await
}

#[tauri::command]
pub async fn ha_call_service(
    base_url: String,
    token: String,
    entity_id: String,
    service: String,
) -> Result<(), HaError> {
    blocking(move || call_service_blocking(&base_url, &token, &entity_id, &service)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;

    /// A server that answers each request by path until the test ends.
    fn serve(answer: fn(&str) -> (u16, &'static str)) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).unwrap_or(0) == 1 {
                    head.push(byte[0]);
                }
                let head = String::from_utf8_lossy(&head).to_string();
                // Closing with a body unread resets the connection under the client.
                let body_len = head
                    .lines()
                    .filter_map(|l| l.split_once(':'))
                    .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
                    .and_then(|(_, v)| v.trim().parse().ok())
                    .unwrap_or(0);
                let _ = std::io::copy(&mut (&stream).take(body_len), &mut std::io::sink());
                let (status, body) = answer(head.split(' ').nth(1).unwrap_or(""));
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        base
    }

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn home(path: &str) -> (u16, &'static str) {
        match path {
            "/api/" => (200, r#"{"message":"API running."}"#),
            "/api/states/light.desk" => (200, r#"{"entity_id":"light.desk","state":"on","attributes":{}}"#),
            _ => (404, r#"{"message":"Entity not found."}"#),
        }
    }

    #[test]
    fn a_mistyped_entity_is_reported_next_to_the_good_ones() {
        let out = states_blocking(&serve(home), "t", &ids(&["light.desk", "light.dsek"])).unwrap();
        assert_eq!(out[0].state.as_ref().unwrap()["state"], "on");
        assert!(out[1].state.is_none());
    }

    #[test]
    fn a_rejected_token_and_a_dead_server_are_different_errors() {
        let denied = serve(|_| (401, "401: Unauthorized"));
        assert_eq!(states_blocking(&denied, "t", &ids(&["light.desk"])).unwrap_err(), HaError::Unauthorized);
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let dead = format!("http://127.0.0.1:{port}");
        assert_eq!(states_blocking(&dead, "t", &ids(&["light.desk"])).unwrap_err(), HaError::Unreachable);
    }

    #[test]
    fn some_other_web_server_is_not_taken_for_home_assistant() {
        let other = serve(|_| (404, "<html>nope</html>"));
        assert_eq!(states_blocking(&other, "t", &ids(&["light.desk"])).unwrap_err(), HaError::NotHomeAssistant);
        let router = serve(|_| (200, "<html>Router login</html>"));
        assert_eq!(states_blocking(&router, "t", &[]).unwrap_err(), HaError::NotHomeAssistant);
        assert!(states_blocking(&serve(home), "t", &[]).unwrap().is_empty());
    }

    #[test]
    fn a_redirecting_address_is_not_reported_as_a_bad_token() {
        for answer in [|_: &str| (301, ""), |_: &str| (308, "")] {
            let proxy = serve(answer);
            assert_eq!(states_blocking(&proxy, "t", &[]).unwrap_err(), HaError::Redirected);
            assert_eq!(call_service_blocking(&proxy, "t", "light.a", "turn_on"), Err(HaError::Redirected));
        }
    }

    #[test]
    fn ids_and_addresses_that_would_change_the_request_are_refused() {
        assert!(split_entity_id("light.kitchen_2").is_some());
        assert!(split_entity_id("light.a/../../config").is_none());
        assert!(split_entity_id("light").is_none());
        assert_eq!(Client::new("file:///etc", "t").err(), Some(HaError::BadUrl));
        assert_eq!(
            call_service_blocking("http://x", "t", "light.a", "turn_on/../x"),
            Err(HaError::BadRequest)
        );
    }

    #[test]
    fn errors_reach_the_frontend_as_plain_strings() {
        assert_eq!(serde_json::to_value(HaError::NotHomeAssistant).unwrap(), "not_home_assistant");
    }
}
