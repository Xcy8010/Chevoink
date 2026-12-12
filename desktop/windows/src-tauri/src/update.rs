use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct UpdateState {
    busy: AtomicBool,
    available: Mutex<Option<AvailableUpdate>>,
    pending: Mutex<Option<(Update, Vec<u8>)>>,
}

struct AvailableUpdate {
    update: Update,
    downloaded: Option<Vec<u8>>,
}

struct Busy<'a>(&'a AtomicBool);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl UpdateState {
    fn begin(&self) -> Result<Busy<'_>, String> {
        if self.busy.swap(true, Ordering::SeqCst) {
            return Err("Update already in progress".into());
        }
        let busy = Busy(&self.busy);
        if self.pending.lock().map_or(true, |pending| pending.is_some()) {
            return Err("Install already pending".into());
        }
        Ok(busy)
    }

    pub fn clear_pending(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            *pending = None;
        }
    }
}

#[derive(serde::Serialize)]
pub struct UpdateSummary {
    version: String,
    notes: Option<String>,
}

impl From<&Update> for UpdateSummary {
    fn from(update: &Update) -> Self {
        Self {
            version: update.version.clone(),
            notes: update.body.clone(),
        }
    }
}

#[derive(serde::Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum CheckResult {
    Unavailable,
    Skipped,
    Latest,
    Update { update: UpdateSummary },
}

pub async fn check(app: &AppHandle, manual: bool) -> Result<CheckResult, String> {
    let Some(pubkey) = option_env!("CHEVOINK_UPDATER_PUBLIC_KEY").filter(|key| !key.trim().is_empty()) else {
        return Ok(CheckResult::Unavailable);
    };
    // Development profiles never discover or install packages from the production channel.
    if app.config().identifier != "com.chevoink.desktop" {
        return Ok(CheckResult::Unavailable);
    }
    let state = app.state::<UpdateState>();
    let _busy = state.begin()?;
    if !manual {
        if let Some(offer) = state.available.lock().map_err(|_| "Update state unavailable")?.as_ref() {
            return Ok(CheckResult::Update { update: (&offer.update).into() });
        }
    }
    let stamp = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("update-check.txt");
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?.as_secs();
    if !manual && checked_recently(std::fs::read_to_string(&stamp).ok().as_deref(), now) {
        return Ok(CheckResult::Skipped);
    }
    std::fs::write(&stamp, now.to_string()).map_err(|e| e.to_string())?;
    let update = app
        .updater_builder()
        .pubkey(pubkey)
        .timeout(Duration::from_secs(30))
        .configure_client(|client| client.redirect(reqwest::redirect::Policy::none()))
        .endpoints(vec!["https://chevoink.chevolink.com/download/windows/stable/latest.json"
            .parse().map_err(|_| "Invalid update channel")?])
        .map_err(|e| e.to_string())?
        .build().map_err(|e| e.to_string())?
        .check().await.map_err(|e| e.to_string())?;
    let mut available = state.available.lock().map_err(|_| "Update state unavailable")?;
    let Some(update) = update else {
        *available = None;
        return Ok(CheckResult::Latest);
    };
    // Keep the checked updater object and its installer URL entirely in the native process.
    if !is_expected_installer(&update.version, update.download_url.as_str()) {
        return Err("Untrusted update asset".into());
    }
    let result = CheckResult::Update { update: (&update).into() };
    // A fresh discovery invalidates any downloaded bytes from a prior check.
    *available = Some(AvailableUpdate { update, downloaded: None });
    Ok(result)
}

fn checked_recently(stamp: Option<&str>, now: u64) -> bool {
    stamp.and_then(|text| text.parse::<u64>().ok()).is_some_and(|last| now.saturating_sub(last) < 86400)
}

fn is_expected_installer(version: &str, url: &str) -> bool {
    url == format!("https://chevoink.chevolink.com/download/windows/{version}/Chevoink_{version}_x64-setup.exe")
}

pub async fn download(app: &AppHandle, version: &str) -> Result<(), String> {
    let state = app.state::<UpdateState>();
    let _busy = state.begin()?;
    let update = {
        let available = state.available.lock().map_err(|_| "Update state unavailable")?;
        let offer = available.as_ref().filter(|offer| offer.update.version == version)
            .ok_or("Update offer expired")?;
        if offer.downloaded.is_some() {
            return Ok(());
        }
        offer.update.clone()
    };
    // The updater verifies the payload signature before returning bytes.
    let bytes = update.download(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    if let Some(offer) = state.available.lock().map_err(|_| "Update state unavailable")?.as_mut() {
        offer.downloaded = Some(bytes);
    }
    Ok(())
}

pub async fn confirm_install(window: &WebviewWindow, version: &str) -> Result<(), String> {
    let state = window.state::<UpdateState>();
    let _busy = state.begin()?;
    {
        let available = state.available.lock().map_err(|_| "Update state unavailable")?;
        if !available.as_ref().is_some_and(|offer| offer.update.version == version && offer.downloaded.is_some()) {
            return Err("Downloaded update unavailable".into());
        }
    }
    // Remote content can show the update offer. Installation needs native consent
    // as well as the normal editor save-and-close handshake.
    let accepted = tauri::async_runtime::spawn_blocking(|| {
        rfd::MessageDialog::new()
            .set_title("安装客户端更新")
            .set_description("安装包已下载并通过更新签名校验。现在保存并退出以安装更新吗？选择取消将继续使用现有版本。")
            .set_buttons(rfd::MessageButtons::OkCancel)
            .show()
    }).await.map_err(|e| e.to_string())?;
    if accepted != rfd::MessageDialogResult::Ok {
        return Ok(());
    }
    let mut available = state.available.lock().map_err(|_| "Update state unavailable")?;
    let offer = available.as_mut().ok_or("Update offer expired")?;
    let bytes = offer.downloaded.take().ok_or("Downloaded update unavailable")?;
    *state.pending.lock().map_err(|_| "Update state unavailable")? = Some((offer.update.clone(), bytes));
    drop(available);
    crate::window::request_close(window);
    Ok(())
}

// The legacy website's manual settings action has no in-page update dialog.
pub fn check_from_legacy_settings(window: &WebviewWindow) {
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        let app = window.app_handle();
        let result = async {
            match check(app, true).await? {
                CheckResult::Unavailable => crate::window::notice(
                    "手动更新客户端",
                    "此版本不使用正式自动更新通道，请从官网或 GitHub Windows 发布页手动下载安装。",
                ),
                CheckResult::Latest => crate::window::notice("客户端更新", "当前已是最新版本。"),
                CheckResult::Skipped => {}
                CheckResult::Update { update } => {
                    let description = format!(
                        "发现 Windows 客户端 {}。是否下载？下载后仍需确认保存并退出，不影响云端任务。",
                        update.version
                    );
                    let accepted = tauri::async_runtime::spawn_blocking(move || {
                        rfd::MessageDialog::new()
                            .set_title("客户端更新")
                            .set_description(description)
                            .set_buttons(rfd::MessageButtons::OkCancel)
                            .show()
                    }).await.map_err(|e| e.to_string())?;
                    if accepted == rfd::MessageDialogResult::Ok {
                        download(app, &update.version).await?;
                        confirm_install(&window, &update.version).await?;
                    }
                }
            }
            Ok::<_, String>(())
        }.await;
        if result.is_err() {
            crate::window::notice("暂时无法更新", "更新服务或签名配置不可用，请稍后重试。现有版本和资料不受影响。");
        }
    });
}

pub fn install_pending(app: &AppHandle) -> bool {
    let pending = app.state::<UpdateState>().pending.lock().ok().and_then(|mut value| value.take());
    if let Some((update, bytes)) = pending {
        std::thread::spawn(move || {
            if update.install(bytes).is_err() {
                crate::window::notice("更新未安装", "已保留现有版本，请稍后重试。");
            }
        });
        return true;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::{checked_recently, is_expected_installer, UpdateState};

    #[test]
    fn automatic_discovery_respects_the_daily_check_boundary() {
        assert!(checked_recently(Some("100"), 86499));
        assert!(!checked_recently(Some("100"), 86500));
        assert!(!checked_recently(Some("bad"), 200));
    }

    #[test]
    fn only_the_expected_immutable_installer_is_accepted() {
        assert!(is_expected_installer("1.0.20", "https://chevoink.chevolink.com/download/windows/1.0.20/Chevoink_1.0.20_x64-setup.exe"));
        assert!(!is_expected_installer("1.0.20", "https://chevoink.chevolink.com/download/windows/1.0.20/Chevoink_1.0.19_x64-setup.exe"));
        assert!(!is_expected_installer("1.0.20", "https://example.com/download/windows/1.0.20/Chevoink_1.0.20_x64-setup.exe"));
    }

    #[test]
    fn operation_guard_prevents_concurrent_changes_and_releases_after_drop() {
        let state = UpdateState::default();
        let running = state.begin().expect("first operation starts");
        assert!(state.begin().is_err());
        drop(running);
        assert!(state.begin().is_ok());
    }
}
