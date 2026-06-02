'use strict';

const Database = require('better-sqlite3');
const path     = require('path');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'jobs.db');
let _db;

function getDb() {
  if (_db) return _db;
  _db = new Database(DB_PATH);
  _db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id          TEXT PRIMARY KEY,
      status      TEXT NOT NULL DEFAULT 'queued',
      mode        TEXT,
      target_ip   TEXT,
      created_at  INTEGER NOT NULL,
      started_at  INTEGER,
      finished_at INTEGER,
      logs        TEXT NOT NULL DEFAULT '',
      report      TEXT,
      error       TEXT
    )
  `);
  return _db;
}

function createJob(id, { mode, targetIp }) {
  getDb()
    .prepare(`INSERT INTO jobs (id, mode, target_ip, created_at) VALUES (?, ?, ?, ?)`)
    .run(id, mode, targetIp, Date.now());
}

function updateJob(id, fields) {
  const sets = Object.keys(fields).map(k => `${k} = ?`).join(', ');
  getDb()
    .prepare(`UPDATE jobs SET ${sets} WHERE id = ?`)
    .run(...Object.values(fields), id);
}

function appendLog(id, line) {
  getDb()
    .prepare(`UPDATE jobs SET logs = logs || ? WHERE id = ?`)
    .run(line + '\n', id);
}

function getJob(id) {
  return getDb().prepare(`SELECT * FROM jobs WHERE id = ?`).get(id);
}

function listJobs() {
  return getDb()
    .prepare(`SELECT id, status, mode, target_ip, created_at, started_at, finished_at, error FROM jobs ORDER BY created_at DESC LIMIT 100`)
    .all();
}

module.exports = { createJob, updateJob, appendLog, getJob, listJobs };
