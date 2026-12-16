use crate::navigation::safe_filename;
use std::{
    collections::HashMap,
    fs::OpenOptions,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{ipc::InvokeBody, Manager, WebviewWindow};
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

#[derive(Default)]
pub struct ExportFiles(Mutex<HashMap<String, PathBuf>>);

fn save(directory: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    if !bytes.starts_with(b"PK\x03\x04") {
        return Err("Invalid archive".into());
    }
    let name = safe_filename(name);
    let stem = name.strip_suffix(".zip").ok_or("Invalid export name")?;
    if stem.is_empty() {
        return Err("Missing export name".into());
    }
    std::fs::create_dir_all(directory).map_err(|_| "Downloads unavailable")?;
    for n in 0u32.. {
        let candidate = if n == 0 {
            directory.join(&name)
        } else {
            directory.join(format!("{stem} ({n}).zip"))
        };
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(mut file) => {
                if file.write_all(bytes).and_then(|_| file.sync_all()).is_err() {
                    drop(file);
                    let _ = std::fs::remove_file(&candidate);
                    return Err("Unable to write export".into());
                }
                return Ok(candidate);
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("Unable to save export".into()),
        }
    }
    Err("Unable to allocate filename".into())
}

#[tauri::command]
pub async fn desktop_save_export(
    window: WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
    super::authorize(&window)?;
    let directory = window
        .path()
        .download_dir()
        .map_err(|_| "Downloads unavailable")?;
    let encoded = request
        .headers()
        .get("x-export-name")
        .and_then(|h| h.to_str().ok())
        .ok_or("Missing name")?;
    let name = url::form_urlencoded::parse(encoded.as_bytes())
        .next()
        .ok_or("Invalid filename")?
        .0
        .into_owned();
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Missing export".into());
    };
    let bytes = data.clone();
    let path = tauri::async_runtime::spawn_blocking(move || save(&directory, &name, &bytes))
        .await
        .map_err(|_| "Export interrupted")??;
    let token = Uuid::new_v4().to_string();
    window
        .state::<ExportFiles>()
        .0
        .lock()
        .map_err(|_| "Export unavailable")?
        .insert(token.clone(), path.clone());
    Ok(serde_json::json!({ "token": token, "path": path }))
}

#[tauri::command]
pub fn desktop_open_export(window: WebviewWindow, token: String) -> Result<(), String> {
    super::authorize(&window)?;
    // No IPC accepts a path, URL, executable or shell command from the page.
    let path = window
        .state::<ExportFiles>()
        .0
        .lock()
        .map_err(|_| "Export unavailable")?
        .get(&token)
        .cloned()
        .ok_or("Unknown export")?;
    if !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return Err("Export moved".into());
    }
    window
        .opener()
        .open_path(path.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|_| "Unable to open export".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zip_only_and_no_overwrite() {
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let bytes = b"PK\x03\x04fixture";
        assert!(save(&dir, "book.exe", bytes).is_err());
        assert!(save(&dir, "book.zip", b"invalid").is_err());
        let first = save(&dir, "作品.zip", bytes).unwrap();
        let second = save(&dir, "作品.zip", bytes).unwrap();
        assert_eq!(second, dir.join("作品 (1).zip"));
        assert_eq!(std::fs::read(&first).unwrap(), bytes);
        std::fs::remove_file(first).unwrap();
        std::fs::remove_file(second).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
