use std::collections::BTreeMap;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// 동시 실행 상한의 허용 범위. 스펙 4.4: 초기값 2, PM 호출도 포함.
pub const MIN_CONCURRENCY: u32 = 1;
pub const MAX_CONCURRENCY: u32 = 8;

const KEY_APP_SETTINGS: &str = "app_settings";
const KEY_CURRENT_PROJECT: &str = "current_project_id";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    /// PM 호출을 포함한 모델 실행 동시 상한
    pub max_concurrency: u32,
    /// 창 닫기 시 트레이에 남아 작업을 계속할지 여부 (스펙 10장 기본 제안)
    pub close_to_tray: bool,
    /// 개발자 모드: 원래 명령·세부 권한 등 개발자용 정보를 보여준다 (기본은 쉬운 말)
    pub dev_mode: bool,
    /// 중간 확인(S3): off | large(큰 일만) | all(쓰기 작업 전부). 팀원이 방향을 잡은 뒤 사장에게 한 번 묻는다
    pub check_in: String,
    /// 창을 보고 있지 않을 때 시스템 알림 (확인 요청·결과 보고서·작업 끝)
    pub notify: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            max_concurrency: 2,
            close_to_tray: true,
            dev_mode: false,
            check_in: "off".into(),
            notify: true,
        }
    }
}

impl AppSettings {
    pub fn validate(&self) -> AppResult<()> {
        if !["off", "large", "all"].contains(&self.check_in.as_str()) {
            return Err(AppError::InvalidInput("중간 확인 설정 값이 올바르지 않습니다".into()));
        }
        if !(MIN_CONCURRENCY..=MAX_CONCURRENCY).contains(&self.max_concurrency) {
            return Err(AppError::InvalidInput(format!(
                "동시 실행 상한은 {MIN_CONCURRENCY}~{MAX_CONCURRENCY} 사이여야 합니다"
            )));
        }
        Ok(())
    }
}

pub(crate) fn get_raw(conn: &Connection, key: &str) -> AppResult<Option<String>> {
    Ok(conn
        .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| {
            r.get(0)
        })
        .optional()?)
}

pub(crate) fn set_raw(conn: &Connection, key: &str, value: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

/// 저장된 설정을 읽는다. 없거나 일부 필드가 빠져 있으면 기본값으로 채운다.
pub fn load(conn: &Connection) -> AppResult<AppSettings> {
    match get_raw(conn, KEY_APP_SETTINGS)? {
        Some(json) => Ok(serde_json::from_str(&json).unwrap_or_default()),
        None => Ok(AppSettings::default()),
    }
}

pub fn save(conn: &Connection, settings: &AppSettings) -> AppResult<()> {
    settings.validate()?;
    set_raw(conn, KEY_APP_SETTINGS, &serde_json::to_string(settings)?)
}

/// 사장(사용자) 캐릭터 (스펙 v0.2 4.7)
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Boss {
    pub name: String,
    pub avatar: String,
    pub color: String,
    /// 장비 슬롯 (스펙 4.8, B2): 슬롯 → 아이템 id, `hairColor`. 비어 있으면 avatar 프리셋으로 그린다.
    /// 어떤 아이템이 있는지는 화면 쪽(outfit.ts)이 안다. 여기서는 크기만 막는다.
    pub outfit: BTreeMap<String, String>,
}

/// outfit에 넣을 수 있는 칸 수·글자 수 상한 (이상한 값이 쌓이지 않게)
const OUTFIT_MAX_ENTRIES: usize = 16;
const OUTFIT_MAX_LEN: usize = 40;

impl Default for Boss {
    fn default() -> Self {
        Self {
            name: "사장".into(),
            avatar: "a".into(),
            color: "#c0392b".into(),
            outfit: BTreeMap::new(),
        }
    }
}

const KEY_BOSS: &str = "boss";

pub fn load_boss(conn: &Connection) -> AppResult<Boss> {
    Ok(get_raw(conn, KEY_BOSS)?
        .and_then(|j| serde_json::from_str(&j).ok())
        .unwrap_or_default())
}

pub fn save_boss(conn: &Connection, boss: &Boss) -> AppResult<Boss> {
    let mut b = boss.clone();
    b.name = b.name.trim().to_string();
    if b.name.is_empty() {
        b.name = Boss::default().name;
    }
    b.outfit.retain(|k, v| !k.is_empty() && k.len() <= OUTFIT_MAX_LEN && v.len() <= OUTFIT_MAX_LEN);
    if b.outfit.len() > OUTFIT_MAX_ENTRIES {
        return Err(AppError::InvalidInput("꾸미기 정보가 너무 많아요".into()));
    }
    set_raw(conn, KEY_BOSS, &serde_json::to_string(&b)?)?;
    Ok(b)
}

pub fn current_project_id(conn: &Connection) -> AppResult<Option<i64>> {
    Ok(get_raw(conn, KEY_CURRENT_PROJECT)?.and_then(|v| v.parse().ok()))
}

pub fn set_current_project_id(conn: &Connection, id: i64) -> AppResult<()> {
    set_raw(conn, KEY_CURRENT_PROJECT, &id.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;

    #[test]
    fn 설정이_없으면_기본값() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        assert_eq!(load(&conn).unwrap(), AppSettings::default());
        assert_eq!(current_project_id(&conn).unwrap(), None);
    }

    #[test]
    fn 설정_저장후_복원() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let s = AppSettings {
            max_concurrency: 3,
            close_to_tray: false,
            dev_mode: false,
            check_in: "large".into(),
            notify: false,
        };
        save(&conn, &s).unwrap();
        assert_eq!(load(&conn).unwrap(), s);
    }

    #[test]
    fn 꾸미기_전_사장_설정도_그대로_읽힌다() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        set_raw(&conn, KEY_BOSS, r##"{"name":"민지","avatar":"c","color":"#123456"}"##).unwrap();
        let b = load_boss(&conn).unwrap();
        assert_eq!((b.name.as_str(), b.avatar.as_str()), ("민지", "c"));
        assert!(b.outfit.is_empty());
    }

    #[test]
    fn 사장_꾸미기_저장후_복원() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let mut b = Boss::default();
        b.outfit.insert("hat".into(), "hat.beanie".into());
        b.outfit.insert("hairColor".into(), "#7a3b22".into());
        b.outfit.insert("x".repeat(80), "버려짐".into());
        save_boss(&conn, &b).unwrap();
        let got = load_boss(&conn).unwrap();
        assert_eq!(got.outfit.len(), 2);
        assert_eq!(got.outfit["hat"], "hat.beanie");
    }

    #[test]
    fn 범위_밖_동시실행수는_거부() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let s = AppSettings {
            max_concurrency: 0,
            ..Default::default()
        };
        assert!(save(&conn, &s).is_err());
    }
}
