//! Modrinth mod & plugin browser + 1-click installer.
//!
//! Uses `NodeBackend` file operations (`create_directory`, `upload_file`, `list_files`,
//! `rename_path`, `delete_path`) so installing, toggling, and removing mods/plugins works
//! identically on local Docker and on remote VPS agents.

use bytes::Bytes;
use futures_util::stream;
use localforge_cloud_client::{api, relay::urlencoded};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::backend::NodeRegistry;
use crate::commands::require_backend;

const MODRINTH_API_HOSTS: &[&str] = &["api.modrinth.com"];
const MODRINTH_CDN_HOSTS: &[&str] = &["cdn.modrinth.com", "cdn-raw.modrinth.com"];
const MAX_MOD_BYTES: usize = 100 * 1024 * 1024; // 100 MiB safety cap

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModrinthHit {
    pub project_id: String,
    pub slug: String,
    pub title: String,
    pub description: String,
    pub author: String,
    pub downloads: u64,
    pub icon_url: Option<String>,
    pub project_type: String,
    pub versions: Vec<String>,
    pub categories: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModrinthFile {
    pub url: String,
    pub filename: String,
    pub primary: bool,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModrinthVersion {
    pub id: String,
    pub name: String,
    pub version_number: String,
    pub game_versions: Vec<String>,
    pub loaders: Vec<String>,
    pub date_published: String,
    pub files: Vec<ModrinthFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledMod {
    pub filename: String,
    pub display_name: String,
    pub size: u64,
    pub enabled: bool,
}

#[derive(Deserialize)]
struct ModrinthSearchRaw {
    hits: Vec<ModrinthHitRaw>,
}

#[derive(Deserialize)]
struct ModrinthHitRaw {
    project_id: String,
    slug: String,
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    author: String,
    #[serde(default)]
    downloads: u64,
    #[serde(default)]
    icon_url: Option<String>,
    #[serde(default)]
    project_type: String,
    #[serde(default)]
    versions: Vec<String>,
    #[serde(default)]
    categories: Vec<String>,
}

#[derive(Deserialize)]
struct ModrinthVersionRaw {
    id: String,
    name: String,
    version_number: String,
    #[serde(default)]
    game_versions: Vec<String>,
    #[serde(default)]
    loaders: Vec<String>,
    #[serde(default)]
    date_published: String,
    #[serde(default)]
    files: Vec<ModrinthFileRaw>,
}

#[derive(Deserialize)]
struct ModrinthFileRaw {
    url: String,
    filename: String,
    #[serde(default)]
    primary: bool,
    #[serde(default)]
    size: u64,
}

fn validate_folder(folder: &str) -> Result<&'static str, String> {
    match folder {
        "mods" => Ok("mods"),
        "plugins" => Ok("plugins"),
        _ => Err("folder must be 'mods' or 'plugins'".into()),
    }
}

fn validate_mod_filename(name: &str) -> Result<&str, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 180 {
        return Err("invalid filename".into());
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return Err("filename contains disallowed path characters".into());
    }
    if !(trimmed.ends_with(".jar") || trimmed.ends_with(".jar.disabled")) {
        return Err("only .jar mod/plugin files are supported".into());
    }
    Ok(trimmed)
}

fn join_host_path(base: &str, parts: &[&str]) -> String {
    let sep = if base.contains('\\') && !base.contains('/') {
        '\\'
    } else {
        '/'
    };
    let mut out = base.trim_end_matches(['/', '\\']).to_string();
    for p in parts {
        out.push(sep);
        out.push_str(p);
    }
    out
}

#[tauri::command(rename_all = "camelCase")]
pub async fn search_modrinth(
    query: String,
    project_type: Option<String>,
    loader: Option<String>,
    game_version: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<ModrinthHit>, String> {
    let ptype = match project_type.as_deref() {
        Some("plugin") => "plugin",
        _ => "mod",
    };
    let mut facets: Vec<Vec<String>> = vec![vec![format!("project_type:{ptype}")]];
    if let Some(l) = loader.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        facets.push(vec![format!("categories:{l}")]);
    }
    if let Some(gv) = game_version.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        facets.push(vec![format!("versions:{gv}")]);
    }
    let facets_json = serde_json::to_string(&facets).map_err(|e| e.to_string())?;
    let lim = limit.unwrap_or(20).clamp(1, 40);
    let url = format!(
        "https://api.modrinth.com/v2/search?query={}&facets={}&limit={lim}&index=relevance",
        urlencoded(query.trim()),
        urlencoded(&facets_json),
    );
    let raw: ModrinthSearchRaw = api::fetch_external_json(&url, MODRINTH_API_HOSTS).await?;
    Ok(raw
        .hits
        .into_iter()
        .map(|h| ModrinthHit {
            project_id: h.project_id,
            slug: h.slug,
            title: h.title,
            description: h.description,
            author: h.author,
            downloads: h.downloads,
            icon_url: h.icon_url,
            project_type: h.project_type,
            versions: h.versions,
            categories: h.categories,
        })
        .collect())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn get_modrinth_versions(
    project_id: String,
    loader: Option<String>,
    game_version: Option<String>,
) -> Result<Vec<ModrinthVersion>, String> {
    let pid = project_id.trim();
    if pid.is_empty()
        || !pid
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("invalid project_id".into());
    }
    let mut params: Vec<String> = Vec::new();
    if let Some(l) = loader.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let arr = serde_json::to_string(&[l]).map_err(|e| e.to_string())?;
        params.push(format!("loaders={}", urlencoded(&arr)));
    }
    if let Some(gv) = game_version.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let arr = serde_json::to_string(&[gv]).map_err(|e| e.to_string())?;
        params.push(format!("game_versions={}", urlencoded(&arr)));
    }
    let qs = if params.is_empty() {
        String::new()
    } else {
        format!("?{}", params.join("&"))
    };
    let url = format!("https://api.modrinth.com/v2/project/{pid}/version{qs}");
    let raw: Vec<ModrinthVersionRaw> = api::fetch_external_json(&url, MODRINTH_API_HOSTS).await?;
    Ok(raw
        .into_iter()
        .take(25)
        .map(|v| ModrinthVersion {
            id: v.id,
            name: v.name,
            version_number: v.version_number,
            game_versions: v.game_versions,
            loaders: v.loaders,
            date_published: v.date_published,
            files: v
                .files
                .into_iter()
                .map(|f| ModrinthFile {
                    url: f.url,
                    filename: f.filename,
                    primary: f.primary,
                    size: f.size,
                })
                .collect(),
        })
        .collect())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn install_modrinth_mod(
    server_id: String,
    folder: String,
    download_url: String,
    filename: String,
    node_id: Option<String>,
    state: State<'_, NodeRegistry>,
) -> Result<String, String> {
    let folder = validate_folder(&folder)?;
    let filename = validate_mod_filename(&filename)?;
    if !filename.ends_with(".jar") {
        return Err("mod downloads must end with .jar".into());
    }

    let backend = require_backend(&state, node_id.as_deref()).await?;
    let server = backend
        .get_server(&server_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("server '{server_id}' not found"))?;

    let bytes = api::fetch_external_bytes(&download_url, MODRINTH_CDN_HOSTS, MAX_MOD_BYTES).await?;
    let base = server.data_path.to_string_lossy().to_string();
    let dir_path = join_host_path(&base, &[folder]);
    let _ = backend.create_directory(&dir_path).await;
    let file_path = join_host_path(&base, &[folder, filename]);

    let body = Box::pin(stream::once(async move { Ok(Bytes::from(bytes)) }));
    backend
        .upload_file(&file_path, body)
        .await
        .map_err(|e| e.to_string())?;
    Ok(filename.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn list_installed_mods(
    server_id: String,
    folder: String,
    node_id: Option<String>,
    state: State<'_, NodeRegistry>,
) -> Result<Vec<InstalledMod>, String> {
    let folder = validate_folder(&folder)?;
    let backend = require_backend(&state, node_id.as_deref()).await?;
    let server = backend
        .get_server(&server_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("server '{server_id}' not found"))?;
    let dir_path = join_host_path(&server.data_path.to_string_lossy(), &[folder]);

    let listing = match backend.list_files(&dir_path).await {
        Ok(d) => d,
        Err(localforge_core::BackendError::NotFound(_)) => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };

    let mut mods: Vec<InstalledMod> = listing
        .entries
        .into_iter()
        .filter(|e| !e.is_dir && (e.name.ends_with(".jar") || e.name.ends_with(".jar.disabled")))
        .map(|e| {
            let enabled = e.name.ends_with(".jar");
            let display_name = e
                .name
                .trim_end_matches(".disabled")
                .trim_end_matches(".jar")
                .to_string();
            InstalledMod {
                filename: e.name,
                display_name,
                size: e.size,
                enabled,
            }
        })
        .collect();
    mods.sort_by(|a, b| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()));
    Ok(mods)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn toggle_installed_mod(
    server_id: String,
    folder: String,
    filename: String,
    enabled: bool,
    node_id: Option<String>,
    state: State<'_, NodeRegistry>,
) -> Result<String, String> {
    let folder = validate_folder(&folder)?;
    let filename = validate_mod_filename(&filename)?;
    let next_name = if enabled {
        filename.trim_end_matches(".disabled").to_string()
    } else if filename.ends_with(".disabled") {
        filename.to_string()
    } else {
        format!("{filename}.disabled")
    };
    if next_name == filename {
        return Ok(next_name);
    }

    let backend = require_backend(&state, node_id.as_deref()).await?;
    let server = backend
        .get_server(&server_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("server '{server_id}' not found"))?;
    let base = server.data_path.to_string_lossy().to_string();
    let from = join_host_path(&base, &[folder, filename]);
    let to = join_host_path(&base, &[folder, &next_name]);
    backend
        .rename_path(&from, &to)
        .await
        .map_err(|e| e.to_string())?;
    Ok(next_name)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn delete_installed_mod(
    server_id: String,
    folder: String,
    filename: String,
    node_id: Option<String>,
    state: State<'_, NodeRegistry>,
) -> Result<(), String> {
    let folder = validate_folder(&folder)?;
    let filename = validate_mod_filename(&filename)?;
    let backend = require_backend(&state, node_id.as_deref()).await?;
    let server = backend
        .get_server(&server_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("server '{server_id}' not found"))?;
    let path = join_host_path(&server.data_path.to_string_lossy(), &[folder, filename]);
    backend.delete_path(&path).await.map_err(|e| e.to_string())
}
