//! SQLite persistence for sessions, server profiles and settings.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;

use super::{SessionData, SessionSummary};
use crate::error::{AppError, AppResult};
use crate::iperf::config::IperfConfig;

const SCHEMA_VERSION: i64 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerProfile {
    pub id: String,
    pub name: String,
    pub config: IperfConfig,
    pub updated_at: f64,
}

pub struct Store {
    conn: Connection,
}

impl Store {
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        Self::init(Connection::open(path)?)
    }

    pub fn open_in_memory() -> AppResult<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> AppResult<Self> {
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA foreign_keys=ON;
             PRAGMA synchronous=NORMAL;
             CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS sessions (
                 id          TEXT PRIMARY KEY,
                 label       TEXT NOT NULL,
                 notes       TEXT NOT NULL DEFAULT '',
                 started_at  REAL NOT NULL,
                 ended_at    REAL,
                 summary     TEXT NOT NULL,
                 data        BLOB NOT NULL
             );
             CREATE INDEX IF NOT EXISTS sessions_started ON sessions(started_at DESC);
             CREATE TABLE IF NOT EXISTS profiles (
                 id          TEXT PRIMARY KEY,
                 name        TEXT NOT NULL,
                 config      TEXT NOT NULL,
                 updated_at  REAL NOT NULL
             );
             CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
        )?;
        conn.execute(
            "INSERT INTO meta(key, value) VALUES('schema_version', ?1) ON CONFLICT(key) DO NOTHING",
            params![SCHEMA_VERSION.to_string()],
        )?;
        Ok(Store { conn })
    }

    // ---------- sessions ----------

    pub fn save_session(&self, s: &SessionData) -> AppResult<()> {
        let summary = serde_json::to_string(&s.summary())?;
        let data = serde_json::to_vec(s)?;
        self.conn.execute(
            "INSERT INTO sessions(id, label, notes, started_at, ended_at, summary, data)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET label=excluded.label, notes=excluded.notes,
               started_at=excluded.started_at, ended_at=excluded.ended_at,
               summary=excluded.summary, data=excluded.data",
            params![
                s.id,
                s.label,
                s.notes,
                s.started_at,
                s.ended_at,
                summary,
                data
            ],
        )?;
        Ok(())
    }

    pub fn list_sessions(&self) -> AppResult<Vec<SessionSummary>> {
        let mut st = self
            .conn
            .prepare("SELECT summary, label, notes FROM sessions ORDER BY started_at DESC")?;
        let rows = st.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (summary, label, notes) = row?;
            match serde_json::from_str::<SessionSummary>(&summary) {
                Ok(mut s) => {
                    s.label = label;
                    s.notes = notes;
                    out.push(s)
                }
                Err(e) => log::warn!("skipping unreadable session summary: {e}"),
            }
        }
        Ok(out)
    }

    pub fn get_session(&self, id: &str) -> AppResult<SessionData> {
        let row: Option<(Vec<u8>, String, String)> = self
            .conn
            .query_row(
                "SELECT data, label, notes FROM sessions WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let (data, label, notes) =
            row.ok_or_else(|| AppError::NotFound(format!("Session {id} not found.")))?;
        let mut s: SessionData = serde_json::from_slice(&data)?;
        s.label = label;
        s.notes = notes;
        Ok(s)
    }

    pub fn update_session_meta(&self, id: &str, label: &str, notes: &str) -> AppResult<()> {
        let n = self.conn.execute(
            "UPDATE sessions SET label = ?2, notes = ?3 WHERE id = ?1",
            params![id, label, notes],
        )?;
        if n == 0 {
            return Err(AppError::NotFound(format!("Session {id} not found.")));
        }
        Ok(())
    }

    pub fn delete_session(&self, id: &str) -> AppResult<()> {
        self.conn
            .execute("DELETE FROM sessions WHERE id = ?1", params![id])?;
        Ok(())
    }

    // ---------- profiles ----------

    pub fn list_profiles(&self) -> AppResult<Vec<ServerProfile>> {
        let mut st = self.conn.prepare(
            "SELECT id, name, config, updated_at FROM profiles ORDER BY name COLLATE NOCASE",
        )?;
        let rows = st.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, f64>(3)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, name, config, updated_at) = row?;
            if let Ok(config) = serde_json::from_str(&config) {
                out.push(ServerProfile {
                    id,
                    name,
                    config,
                    updated_at,
                });
            }
        }
        Ok(out)
    }

    pub fn save_profile(&self, p: &ServerProfile) -> AppResult<()> {
        if p.name.trim().is_empty() {
            return Err(AppError::Validation("Profile name is required.".into()));
        }
        p.config.validate()?;
        self.conn.execute(
            "INSERT INTO profiles(id, name, config, updated_at) VALUES(?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name, config=excluded.config, updated_at=excluded.updated_at",
            params![p.id, p.name.trim(), serde_json::to_string(&p.config)?, p.updated_at],
        )?;
        Ok(())
    }

    pub fn delete_profile(&self, id: &str) -> AppResult<()> {
        self.conn
            .execute("DELETE FROM profiles WHERE id = ?1", params![id])?;
        Ok(())
    }

    // ---------- settings ----------

    pub fn get_setting(&self, key: &str) -> AppResult<Option<serde_json::Value>> {
        let v: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(v.and_then(|s| serde_json::from_str(&s).ok()))
    }

    pub fn all_settings(&self) -> AppResult<serde_json::Map<String, serde_json::Value>> {
        let mut st = self.conn.prepare("SELECT key, value FROM settings")?;
        let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut m = serde_json::Map::new();
        for row in rows {
            let (k, v) = row?;
            if let Ok(v) = serde_json::from_str(&v) {
                m.insert(k, v);
            }
        }
        Ok(m)
    }

    pub fn set_setting(&self, key: &str, value: &serde_json::Value) -> AppResult<()> {
        if key.is_empty() || key.len() > 64 {
            return Err(AppError::Validation("Invalid setting key.".into()));
        }
        self.conn.execute(
            "INSERT INTO settings(key, value) VALUES(?1, ?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![key, serde_json::to_string(value)?],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::fixtures;

    #[test]
    fn session_save_list_load_update_delete() {
        let db = Store::open_in_memory().unwrap();
        let s = fixtures::recorded_session();
        db.save_session(&s).unwrap();
        let list = db.list_sessions().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].sample_count, 3);
        assert_eq!(list[0].label, "layer3+4");

        db.update_session_meta(&s.id, "layer2 baseline", "switch: lab")
            .unwrap();
        let loaded = db.get_session(&s.id).unwrap();
        assert_eq!(loaded.label, "layer2 baseline");
        assert_eq!(loaded.notes, "switch: lab");
        assert_eq!(loaded.samples.len(), 3);
        assert_eq!(loaded.iperf.unwrap().intervals.len(), 3);
        assert_eq!(db.list_sessions().unwrap()[0].label, "layer2 baseline");

        db.delete_session(&s.id).unwrap();
        assert!(matches!(db.get_session(&s.id), Err(AppError::NotFound(_))));
        assert!(db.update_session_meta(&s.id, "x", "").is_err());
    }

    #[test]
    fn persists_to_disk() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("nested/zumi.db");
        let s = fixtures::recorded_session();
        Store::open(&p).unwrap().save_session(&s).unwrap();
        let again = Store::open(&p).unwrap();
        assert_eq!(again.get_session(&s.id).unwrap().id, s.id);
    }

    #[test]
    fn profiles_validate_and_roundtrip() {
        let db = Store::open_in_memory().unwrap();
        let mut p = ServerProfile {
            id: "1".into(),
            name: "Lab".into(),
            config: fixtures::config(),
            updated_at: 1.0,
        };
        db.save_profile(&p).unwrap();
        p.name = "Lab FortiGate".into();
        db.save_profile(&p).unwrap();
        let l = db.list_profiles().unwrap();
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].name, "Lab FortiGate");
        p.config.host = "-bad".into();
        assert!(db.save_profile(&p).is_err());
        p.name = " ".into();
        assert!(db.save_profile(&p).is_err());
        db.delete_profile("1").unwrap();
        assert!(db.list_profiles().unwrap().is_empty());
    }

    #[test]
    fn settings() {
        let db = Store::open_in_memory().unwrap();
        db.set_setting("theme", &serde_json::json!("dark")).unwrap();
        db.set_setting("theme", &serde_json::json!("light"))
            .unwrap();
        assert_eq!(
            db.get_setting("theme").unwrap(),
            Some(serde_json::json!("light"))
        );
        assert_eq!(db.get_setting("missing").unwrap(), None);
        assert_eq!(db.all_settings().unwrap().len(), 1);
    }
}
