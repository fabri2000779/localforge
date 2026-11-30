//! Cloud public server status pages (`/v1/status-pages`).

use serde::{Deserialize, Serialize};

use super::{api, auth};

fn unauth() -> api::ApiError {
    api::ApiError::Server {
        status: 401,
        code: "unauthenticated".into(),
        message: None,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatusPage {
    pub slug: String,
    pub server_id: String,
    pub display_name: String,
    #[serde(default)]
    pub game_label: Option<String>,
    #[serde(default)]
    pub connect_address: Option<String>,
    pub status: String,
    #[serde(default)]
    pub players_online: Option<u32>,
    #[serde(default)]
    pub players_max: Option<u32>,
    pub enabled: bool,
    pub created_at: i64,
    pub updated_at: i64,
    pub public_url: String,
    pub badge_url: String,
}

#[derive(Deserialize)]
struct ListResp {
    pages: Vec<CloudStatusPage>,
}

#[derive(Deserialize)]
struct UpsertResp {
    page: CloudStatusPage,
}

#[derive(Deserialize)]
struct OkResp {
    #[allow(dead_code)]
    ok: bool,
}

#[tauri::command(rename_all = "camelCase")]
pub async fn cloud_status_pages_list() -> Result<Vec<CloudStatusPage>, api::ApiError> {
    let token = auth::current_token().ok_or_else(unauth)?;
    let r: ListResp = api::get("/v1/status-pages", Some(&token)).await?;
    Ok(r.pages)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpsertStatusBody<'a> {
    slug: &'a str,
    display_name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    game_label: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    connect_address: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    players_online: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    players_max: Option<u32>,
    enabled: bool,
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "camelCase")]
pub async fn cloud_status_page_upsert(
    server_id: String,
    slug: String,
    display_name: String,
    game_label: Option<String>,
    connect_address: Option<String>,
    status: Option<String>,
    players_online: Option<u32>,
    players_max: Option<u32>,
    enabled: Option<bool>,
) -> Result<CloudStatusPage, api::ApiError> {
    let token = auth::current_token().ok_or_else(unauth)?;
    let r: UpsertResp = api::put(
        &format!("/v1/status-pages/{}", localforge_cloud_client::relay::urlencoded(&server_id)),
        &UpsertStatusBody {
            slug: &slug,
            display_name: &display_name,
            game_label: game_label.as_deref(),
            connect_address: connect_address.as_deref(),
            status: status.as_deref(),
            players_online,
            players_max,
            enabled: enabled.unwrap_or(true),
        },
        Some(&token),
    )
    .await?;
    Ok(r.page)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HeartbeatBody<'a> {
    status: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    players_online: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    players_max: Option<u32>,
}

#[tauri::command(rename_all = "camelCase")]
pub async fn cloud_status_page_heartbeat(
    server_id: String,
    status: String,
    players_online: Option<u32>,
    players_max: Option<u32>,
) -> Result<(), api::ApiError> {
    let token = auth::current_token().ok_or_else(unauth)?;
    let _: OkResp = api::post(
        &format!(
            "/v1/status-pages/{}/heartbeat",
            localforge_cloud_client::relay::urlencoded(&server_id)
        ),
        &HeartbeatBody {
            status: &status,
            players_online,
            players_max,
        },
        Some(&token),
    )
    .await?;
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn cloud_status_page_delete(server_id: String) -> Result<(), api::ApiError> {
    let token = auth::current_token().ok_or_else(unauth)?;
    let _: OkResp = api::delete(
        &format!(
            "/v1/status-pages/{}",
            localforge_cloud_client::relay::urlencoded(&server_id)
        ),
        Some(&token),
    )
    .await?;
    Ok(())
}
