//! ダウンロード監視と、本体の終了を契機とする保留キューの登録。
use crate::{App, Context, booth, downloads, store};
use anyhow::Result;
use std::time::Duration;
use tokio::{sync::watch, task::JoinHandle};

pub struct Background {
    stop: watch::Sender<bool>,
    folders: JoinHandle<()>,
    process: JoinHandle<ExitWatch>,
}

#[derive(Default)]
struct ExitWatch {
    library: Option<String>,
    running: bool,
}

impl ExitWatch {
    fn enabled(ctx: &Context) -> bool {
        ctx.config["auto_flush_on_exit"] == true
            && ctx.config["booth_auto_register_purchased"] == true
            && ctx.config["share_original"] != true
    }

    fn start(ctx: &Context) -> Self {
        if !Self::enabled(ctx) {
            return Self::default();
        }
        let pending = ctx.conn().is_ok_and(|db| {
            db.query_row("SELECT EXISTS(SELECT 1 FROM booth_crawl_list WHERE list_type='purchased' AND status='pending')",[],|r| r.get::<_,bool>(0)).unwrap_or(false)
        });
        Self {
            library: ctx.library_id.clone(),
            running: pending || store::is_konoasset_running() == Some(true),
        }
    }

    fn exited(&mut self, library: &Option<String>, running: Option<bool>) -> bool {
        if &self.library != library {
            self.library.clone_from(library);
            self.running = false;
        }
        let Some(running) = running else {
            return false;
        };
        let prior = std::mem::replace(&mut self.running, running);
        library.is_some() && prior && !running
    }

    fn check(&mut self, app: &App) -> Result<bool> {
        // MEDIUM-01: 短時間ロックで状態とライブラリ整合性のみを取得し、
        // プロセス判定や BOOTH サムネイル取得の外部 HTTP 通信は必ずロック外で実行する。
        let (enabled, library_id) = {
            let mut ctx = app
                .lock()
                .map_err(|_| anyhow::anyhow!("コンテキストを取得できません"))?;
            let enabled = Self::enabled(&ctx);
            if !enabled {
                self.running = false;
                return Ok(false);
            }
            if ctx.snapshot().and_then(|()| ctx.check_identity()).is_err() {
                self.running = false;
                return Ok(true);
            }
            (true, ctx.library_id.clone())
        };
        if self.exited(&library_id, store::is_konoasset_running()) {
            booth::auto_flush_on_exit(app)?;
        }
        Ok(enabled)
    }
}

impl Background {
    pub fn start(app: App) -> Self {
        let (stop, mut signal) = watch::channel(false);
        let (mut state, mut enabled, mut changed) = {
            let mut ctx = app.lock().unwrap_or_else(|e| e.into_inner());
            ctx.start_desktop();
            (
                ExitWatch::start(&ctx),
                ExitWatch::enabled(&ctx),
                ctx.settings_changed.subscribe(),
            )
        };
        let folders = tokio::spawn(downloads::watch(
            app.clone(),
            signal.clone(),
            changed.clone(),
        ));
        let process = tokio::spawn(async move {
            loop {
                tokio::select! {
                    _=signal.changed()=>break,
                    update=changed.changed()=>{if update.is_err(){break}},
                    _=tokio::time::sleep(Duration::from_secs(4)),if enabled=>{}
                }
                let app = app.clone();
                (state, enabled) = tokio::task::spawn_blocking(move || match state.check(&app) {
                    Ok(next_enabled) => (state, next_enabled),
                    Err(_) => {
                        eprintln!("[konoasset-ext] 購入済みキューの自動反映を保留しました");
                        let next_enabled = app
                            .lock()
                            .map(|ctx| ExitWatch::enabled(&ctx))
                            .unwrap_or(false);
                        (state, next_enabled)
                    }
                })
                .await
                .unwrap_or_default();
            }
            state
        });
        Self {
            stop,
            folders,
            process,
        }
    }

    pub async fn stop(self, app: App, parent: bool) -> Result<()> {
        self.stop.send_replace(true);
        let (folders, state) = tokio::join!(self.folders, self.process);
        let mut state = state.unwrap_or_default();
        tokio::task::spawn_blocking(move || {
            {
                let mut ctx = app.lock().unwrap_or_else(|e| e.into_inner());
                ctx.stop_desktop();
            }
            if parent && state.check(&app).is_err() {
                eprintln!("[konoasset-ext] 終了時の購入済みキューの自動反映を保留しました");
            }
        })
        .await?;
        folders?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_flush_after_confirmed_exit_in_same_library() {
        let mut state = ExitWatch::default();
        let a = Some("a".into());
        assert!(!state.exited(&a, Some(false)));
        assert!(!state.exited(&a, Some(true)));
        assert!(!state.exited(&a, None));
        assert!(state.exited(&a, Some(false)));
        assert!(!state.exited(&a, Some(false)));
        assert!(!state.exited(&a, Some(true)));
        assert!(!state.exited(&Some("b".into()), Some(false)));
        assert!(!state.exited(&None, Some(false)));
    }
}
