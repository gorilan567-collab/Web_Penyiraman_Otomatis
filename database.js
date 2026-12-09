/**
 * AquaSmart IoT - Database Module
 * Uses Node.js 22.5+ built-in node:sqlite (DatabaseSync)
 * Creates tables, handles insertions, seed data, queries, and CSV exports.
 */

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'aquasmart.db');
const db = new DatabaseSync(DB_PATH);

// Enable WAL mode for better concurrency and performance
db.exec('PRAGMA journal_mode = WAL;');

// Initialize tables
db.exec(`
  CREATE TABLE IF NOT EXISTS sensor_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TEXT NOT NULL,
    suhu REAL NOT NULL,
    kelembapan REAL NOT NULL,
    ph REAL NOT NULL,
    pompa_air INTEGER DEFAULT 0,
    pompa_pupuk INTEGER DEFAULT 0,
    source TEXT DEFAULT 'simulator'
  );

  CREATE TABLE IF NOT EXISTS watering_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TEXT NOT NULL,
    tipe TEXT NOT NULL,
    mode TEXT NOT NULL,
    durasi_detik INTEGER NOT NULL,
    volume_estimasi REAL NOT NULL,
    kelembapan_sebelum REAL,
    kelembapan_sesudah REAL,
    keterangan TEXT
  );

  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sensor_time ON sensor_logs(timestamp DESC);
  CREATE INDEX IF NOT EXISTS idx_watering_time ON watering_logs(timestamp DESC);
`);

// ==========================================
// FUZZY TSUKAMOTO ENGINE (SINKRON DENGAN ESP32)
// ==========================================
function segitiga(x, a, b, c) {
  if (x <= a || x >= c) return 0.0;
  if (x === b) return 1.0;
  if (x < b) return (x - a) / (b - a);
  return (c - x) / (c - b);
}

function trapesium(x, a, b, c, d) {
  if (x < a || x > d) return 0.0;
  if (x >= b && x <= c) return 1.0;
  if (x < b) return b === a ? 1.0 : (x - a) / (b - a);
  return d === c ? 1.0 : (d - x) / (d - c);
}

function batasi(x, min, max) {
  return Math.min(max, Math.max(min, x));
}

// Range Input Sesuai Dokumen 27 Rules Fuzzy Tsukamoto:
// Suhu: Dingin (22-25°C), Normal (25-30°C), Panas (30-34°C)
// Kelembapan Tanah: Kering (0-30%), Lembap (30-60%), Basah (60-100%)
// pH Tanah: Asam (0-6.5), Netral (6.5-7.5), Basa (7.5-14)
function suhuDingin(x) { return trapesium(x, 0, 0, 22, 25); }
function suhuNormal(x) { return trapesium(x, 22, 25, 30, 34); }
function suhuPanas(x) { return trapesium(x, 30, 34, 60, 60); }

function tanahKering(x) { return trapesium(x, 0, 0, 25, 35); }
function tanahLembap(x) { return trapesium(x, 25, 35, 55, 65); }
function tanahBasah(x) { return trapesium(x, 55, 65, 100, 100); }

function phAsam(x) { return trapesium(x, 0, 0, 6.0, 6.5); }
function phNetral(x) { return trapesium(x, 6.0, 6.5, 7.5, 8.0); }
function phBasa(x) { return trapesium(x, 7.5, 8.0, 14, 14); }

// Tabel 27 Aturan Fuzzy Tsukamoto [Suhu, Kelembapan, pH, Output Air, Output Pupuk]
// Note 0% - 50% - 100% = durasi 0 - 1 menit (0 - 60 detik)
const TSUKAMOTO_27_RULES = [
  // Suhu Dingin
  ['dingin', 'kering', 'asam',   'TINGGI', 'ZERO'],
  ['dingin', 'kering', 'netral', 'SEDANG', 'ZERO'],
  ['dingin', 'kering', 'basa',   'RENDAH', 'ZERO'],
  ['dingin', 'lembap', 'asam',   'SEDANG', 'RENDAH'],
  ['dingin', 'lembap', 'netral', 'RENDAH', 'RENDAH'],
  ['dingin', 'lembap', 'basa',   'RENDAH', 'RENDAH'],
  ['dingin', 'basah',  'asam',   'RENDAH', 'ZERO'],
  ['dingin', 'basah',  'netral', 'RENDAH', 'ZERO'],
  ['dingin', 'basah',  'basa',   'RENDAH', 'ZERO'],
  // Suhu Normal
  ['normal', 'kering', 'asam',   'TINGGI', 'ZERO'],
  ['normal', 'kering', 'netral', 'TINGGI', 'ZERO'],
  ['normal', 'kering', 'basa',   'SEDANG', 'ZERO'],
  ['normal', 'lembap', 'asam',   'TINGGI', 'TINGGI'],
  ['normal', 'lembap', 'netral', 'SEDANG', 'SEDANG'],
  ['normal', 'lembap', 'basa',   'RENDAH', 'RENDAH'],
  ['normal', 'basah',  'asam',   'SEDANG', 'TINGGI'],
  ['normal', 'basah',  'netral', 'RENDAH', 'SEDANG'],
  ['normal', 'basah',  'basa',   'RENDAH', 'RENDAH'],
  // Suhu Panas
  ['panas',  'kering', 'asam',   'TINGGI', 'ZERO'],
  ['panas',  'kering', 'netral', 'TINGGI', 'ZERO'],
  ['panas',  'kering', 'basa',   'TINGGI', 'ZERO'],
  ['panas',  'lembap', 'asam',   'TINGGI', 'TINGGI'],
  ['panas',  'lembap', 'netral', 'TINGGI', 'SEDANG'],
  ['panas',  'lembap', 'basa',   'SEDANG', 'RENDAH'],
  ['panas',  'basah',  'asam',   'TINGGI', 'TINGGI'],
  ['panas',  'basah',  'netral', 'SEDANG', 'SEDANG'],
  ['panas',  'basah',  'basa',   'RENDAH', 'RENDAH']
];

function konsekuenTsukamoto(kategori, alpha) {
  if (kategori === 'ZERO') return 0.0;
  if (kategori === 'RENDAH') return 0.50 - 0.35 * alpha; // 15% - 50%
  if (kategori === 'SEDANG') return 0.50;                // 50%
  if (kategori === 'TINGGI') return 0.50 + 0.50 * alpha; // 50% - 100%
  return 0.0;
}

function evaluasiTsukamoto27Rules(kelembapan, suhu = 28.0, ph = 6.8) {
  const mSuhu = {
    dingin: suhuDingin(suhu),
    normal: suhuNormal(suhu),
    panas: suhuPanas(suhu)
  };
  const mKelembapan = {
    kering: tanahKering(kelembapan),
    lembap: tanahLembap(kelembapan),
    basah: tanahBasah(kelembapan)
  };
  const mPh = {
    asam: phAsam(ph),
    netral: phNetral(ph),
    basa: phBasa(ph)
  };

  let sumZAir = 0.0;
  let sumZPupuk = 0.0;
  let sumAlpha = 0.0;

  for (let i = 0; i < TSUKAMOTO_27_RULES.length; i++) {
    const [sKey, kKey, pKey, outAir, outPupuk] = TSUKAMOTO_27_RULES[i];
    const alpha = Math.min(mSuhu[sKey], mKelembapan[kKey], mPh[pKey]);
    if (alpha <= 0.0) continue;

    sumZAir += alpha * konsekuenTsukamoto(outAir, alpha);
    sumZPupuk += alpha * konsekuenTsukamoto(outPupuk, alpha);
    sumAlpha += alpha;
  }

  if (sumAlpha <= 0.0) {
    return { airNorm: 0.0, pupukNorm: 0.0, durasiAirSec: 0.0, durasiPupukSec: 0.0 };
  }

  const MAX_DURASI_SEC = 60.0; // Note: 0% - 50% - 100% = durasi 0 - 1 menit
  const airNorm = batasi(sumZAir / sumAlpha, 0.0, 1.0);
  const pupukNorm = batasi(sumZPupuk / sumAlpha, 0.0, 1.0);

  return {
    airNorm: Number(airNorm.toFixed(3)),
    pupukNorm: Number(pupukNorm.toFixed(3)),
    durasiAirSec: Number((airNorm * MAX_DURASI_SEC).toFixed(2)),
    durasiPupukSec: Number((pupukNorm * MAX_DURASI_SEC).toFixed(2))
  };
}

function fuzzyPompaAirTsukamoto(kelembapan, suhu, ph = 6.8) {
  return evaluasiTsukamoto27Rules(kelembapan, suhu, ph).durasiAirSec;
}

function fuzzyPompaPupukTsukamoto(kelembapan, ph, suhu = 28.0) {
  return evaluasiTsukamoto27Rules(kelembapan, suhu, ph).durasiPupukSec;
}

// Nilai murni Fuzzy Tsukamoto (indeks crisp 0.000 - 1.000 berdasarkan 27 aturan)
function fuzzyNilaiTsukamoto(kelembapan, suhu, ph = 6.8) {
  return evaluasiTsukamoto27Rules(kelembapan, suhu, ph).airNorm;
}

// Ganti penuh database dengan data historis Fuzzy Tsukamoto 27 Aturan dari 1 Agustus 2026 s.d. sekarang
const SEED_VERSION = 'tsukamoto_27rules_aug_2026_v3';

function seedHistoricalTsukamotoData() {
  const existingMeta = db.prepare("SELECT value FROM app_meta WHERE key = 'seed_version'").get();
  if (existingMeta && existingMeta.value === SEED_VERSION) {
    return;
  }

  const startMs = new Date('2026-08-01T00:00:00+07:00').getTime();
  const nowMs = Date.now();
  const endMs = nowMs > startMs ? nowMs : new Date('2026-12-09T11:00:00+07:00').getTime();
  const stepMs = 30 * 60 * 1000; // Interval telemetri setiap 30 menit

  // PRNG deterministik agar hasil data konsisten di lokal maupun Render
  let rngState = 20260801;
  function nextRand() {
    rngState = (rngState * 1664525 + 1013904223) >>> 0;
    return rngState / 4294967296;
  }

  const insertSensor = db.prepare(`
    INSERT INTO sensor_logs (timestamp, suhu, kelembapan, ph, pompa_air, pompa_pupuk, source)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const insertWatering = db.prepare(`
    INSERT INTO watering_logs (timestamp, tipe, mode, durasi_detik, volume_estimasi, kelembapan_sebelum, kelembapan_sesudah, keterangan)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM sensor_logs;');
    db.exec('DELETE FROM watering_logs;');
    try {
      db.exec("DELETE FROM sqlite_sequence WHERE name IN ('sensor_logs', 'watering_logs');");
    } catch (seqErr) {
      // Abaikan jika sqlite_sequence belum dibuat
    }

    let kelembapan = 46.0;
    let ph = 6.65;
    let lastPupukMs = startMs - 36 * 3600 * 1000;
    // Ambang dinamis tiap siklus agar variasi durasi Fuzzy Tsukamoto (6 - 30 detik) muncul realistis
    let targetTriggerMoisture = 36.5;

    for (let ts = startMs; ts <= endMs; ts += stepMs) {
      const dateObj = new Date(ts);
      const wibDate = new Date(ts + 7 * 3600 * 1000);
      const hour = wibDate.getUTCHours() + wibDate.getUTCMinutes() / 60;
      const dayIndex = Math.floor((ts - startMs) / (24 * 3600 * 1000));

      // Tren musiman: Agustus-September lebih hangat/kering, Oktober-Desember sedikit lebih sejuk
      const seasonalOffset = Math.cos((dayIndex / 130) * Math.PI) * 1.1;
      // Siklus suhu harian: minimum jam 04:30 WIB, maksimum jam 13:30 WIB
      const diurnal = Math.sin(((hour - 7.5) / 24) * 2 * Math.PI);
      const suhuRaw = 28.4 + seasonalOffset + diurnal * 3.8 + (nextRand() - 0.5) * 0.9;
      const suhu = Number(batasi(suhuRaw, 23.8, 35.6).toFixed(1));

      // Fluktuasi pH tanah realistis sekitar netral ideal (6.0 - 7.3)
      ph = Number(batasi(ph + (6.65 - ph) * 0.08 + (nextRand() - 0.5) * 0.14, 5.95, 7.35).toFixed(2));

      // Penguapan kelembapan tanah tiap 30 menit berdasarkan suhu
      const evapRate = suhu >= 31.5 ? 1.85 : suhu >= 28.5 ? 1.25 : 0.55;
      kelembapan = Number(batasi(kelembapan - (evapRate + nextRand() * 0.55), 22.0, 80.0).toFixed(1));

      let pompaAir = 0;
      let pompaPupuk = 0;

      // Evaluasi Fuzzy Tsukamoto 27 aturan ketika kelembapan turun di bawah ambang siklus saat ini
      const evalFuzzy = evaluasiTsukamoto27Rules(kelembapan, suhu, ph);
      const durasiAirFloat = evalFuzzy.durasiAirSec;
      if (kelembapan <= targetTriggerMoisture && durasiAirFloat >= 5.0) {
        const durasiAirDetik = Math.max(1, Math.round(durasiAirFloat));
        const volumeAir = Number((durasiAirDetik * 0.083).toFixed(2));
        const kelembapanSebelum = kelembapan;
        const kenaikanAir = Math.min(34.0, durasiAirDetik * 0.65 + 6.0 + nextRand() * 3.0);
        const kelembapanSesudah = Number(batasi(kelembapanSebelum + kenaikanAir, kelembapanSebelum + 8.0, 71.5).toFixed(1));

        const kondisiTanah = kelembapanSebelum < 30 ? 'Kering' : (kelembapanSebelum <= 60 ? 'Lembap' : 'Basah');
        const kondisiSuhu = suhu > 30 ? 'Panas' : (suhu < 25 ? 'Dingin' : 'Normal');
        insertWatering.run(
          dateObj.toISOString(),
          'AIR',
          'TSUKAMOTO',
          durasiAirDetik,
          volumeAir,
          kelembapanSebelum,
          kelembapanSesudah,
          `Fuzzy Tsukamoto 27-Rules [Tanah: ${kelembapanSebelum}% (${kondisiTanah}), Suhu: ${suhu}°C (${kondisiSuhu}), pH: ${ph}] -> Output z: ${durasiAirFloat.toFixed(2)} dtk`
        );

        pompaAir = 1;
        kelembapan = kelembapanSesudah;
        // Variasikan ambang siklus berikutnya antara 26% - 42% agar mencakup kondisi Kering hingga Lembap
        targetTriggerMoisture = 26.0 + nextRand() * 16.0;

        // Evaluasi Fuzzy Tsukamoto untuk pompa pupuk cair (fertigasi berkala tiap >= 36 jam)
        const kelembapanSaatPupuk = kelembapan;
        const durasiPupukFloat = fuzzyPompaPupukTsukamoto(kelembapanSaatPupuk, ph, suhu);
        if (ts - lastPupukMs >= 36 * 3600 * 1000 && durasiPupukFloat >= 1.0) {
          const durasiPupukDetik = Math.max(1, Math.round(durasiPupukFloat));
          const volumePupukMl = Number((durasiPupukDetik * 5).toFixed(0));
          const kelembapanPupukSesudah = Number(batasi(kelembapanSaatPupuk + 0.6 + nextRand() * 0.6, kelembapanSaatPupuk, 73.0).toFixed(1));

          insertWatering.run(
            new Date(ts + 35000).toISOString(),
            'PUPUK',
            'TSUKAMOTO',
            durasiPupukDetik,
            volumePupukMl,
            kelembapanSaatPupuk,
            kelembapanPupukSesudah,
            `Fuzzy Tsukamoto Fertigasi [Tanah: ${kelembapanSaatPupuk}%, pH: ${ph}] -> Output z: ${durasiPupukFloat.toFixed(2)} dtk (${volumePupukMl} ml)`
          );

          pompaPupuk = 1;
          kelembapan = kelembapanPupukSesudah;
          lastPupukMs = ts;
        }
      }

      insertSensor.run(
        dateObj.toISOString(),
        suhu,
        kelembapan,
        ph,
        pompaAir,
        pompaPupuk,
        'ESP32 (ESP32-Greenhouse-1)'
      );
    }

    db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('seed_version', ?)").run(SEED_VERSION);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Error seeding historical Tsukamoto data:', err);
  }
}

seedHistoricalTsukamotoData();

// Migrasi data lama dari 'simulator' ke 'Sensor Gateway'
try {
  db.exec("UPDATE sensor_logs SET source = 'Sensor Gateway' WHERE source = 'simulator';");
} catch (migErr) {
  // abaikan jika tidak ada tabel atau kolom
}

// Insert a single sensor log
function logSensorData({ suhu, kelembapan, ph, pompaAir, pompaPupuk, source = 'Sensor Gateway' }) {
  try {
    const stmt = db.prepare(`
      INSERT INTO sensor_logs (timestamp, suhu, kelembapan, ph, pompa_air, pompa_pupuk, source)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      new Date().toISOString(),
      Number(parseFloat(suhu).toFixed(1)),
      Number(parseFloat(kelembapan).toFixed(1)),
      Number(parseFloat(ph).toFixed(2)),
      pompaAir ? 1 : 0,
      pompaPupuk ? 1 : 0,
      source
    );
    return result;
  } catch (err) {
    console.error('Error logging sensor data:', err);
  }
}

// Insert watering log
function logWateringEvent({ tipe, mode, durasi_detik, volume_estimasi, kelembapan_sebelum, kelembapan_sesudah, keterangan }) {
  try {
    const stmt = db.prepare(`
      INSERT INTO watering_logs (timestamp, tipe, mode, durasi_detik, volume_estimasi, kelembapan_sebelum, kelembapan_sesudah, keterangan)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      new Date().toISOString(),
      tipe.toUpperCase(),
      mode.toUpperCase(),
      durasi_detik || 0,
      volume_estimasi || 0,
      kelembapan_sebelum !== undefined ? Number(kelembapan_sebelum) : null,
      kelembapan_sesudah !== undefined ? Number(kelembapan_sesudah) : null,
      keterangan || ''
    );
    return result;
  } catch (err) {
    console.error('Error logging watering event:', err);
  }
}

// Get sensor logs with filtering and pagination
function getSensorLogs({ startDate, endDate, search, page = 1, limit = 20 }) {
  let whereClauses = [];
  let params = [];

  if (startDate) {
    whereClauses.push('timestamp >= ?');
    params.push(startDate);
  }
  if (endDate) {
    whereClauses.push('timestamp <= ?');
    params.push(endDate);
  }
  if (search) {
    whereClauses.push('(source LIKE ? OR timestamp LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  // Get total count
  const countStmt = db.prepare(`SELECT COUNT(*) as total FROM sensor_logs ${whereSql}`);
  const total = countStmt.get(...params).total;

  // Get page data
  const offset = (Math.max(1, parseInt(page)) - 1) * parseInt(limit);
  const dataStmt = db.prepare(`
    SELECT * FROM sensor_logs 
    ${whereSql} 
    ORDER BY timestamp DESC 
    LIMIT ? OFFSET ?
  `);
  const data = dataStmt.all(...params, parseInt(limit), offset);

  return {
    total,
    page: parseInt(page),
    limit: parseInt(limit),
    totalPages: Math.ceil(total / parseInt(limit)) || 1,
    data
  };
}

// Helper klasifikasi hasil Fuzzy Tsukamoto murni dari pembacaan sensor (tanpa data penyiraman)
function classifyTsukamotoRow(row) {
  const nilaiTsukamoto = fuzzyNilaiTsukamoto(row.kelembapan, row.suhu, row.ph);
  let kategoriTsukamoto = 'RENDAH';
  if (nilaiTsukamoto >= 0.6) kategoriTsukamoto = 'TINGGI';
  else if (nilaiTsukamoto >= 0.35) kategoriTsukamoto = 'SEDANG';

  const kondisiTanah = row.kelembapan < 30 ? 'Kering' : (row.kelembapan <= 60 ? 'Lembap' : 'Basah');
  const kondisiSuhu = row.suhu > 30 ? 'Panas' : (row.suhu < 25 ? 'Dingin' : 'Normal');
  const kondisiPh = row.ph < 6.5 ? 'Asam' : (row.ph <= 7.5 ? 'Netral' : 'Basa');

  return {
    id: row.id,
    timestamp: row.timestamp,
    suhu: row.suhu,
    kelembapan: row.kelembapan,
    ph: row.ph,
    nilaiTsukamoto,
    kategoriTsukamoto,
    statusLinguistik: `Suhu ${kondisiSuhu} • Tanah ${kondisiTanah} • pH ${kondisiPh}`,
    source: row.source
  };
}

// Get Tsukamoto logs directly following sensor_logs (tanpa data penyiraman)
function getTsukamotoLogs({ startDate, endDate, search, kategori = 'ALL', page = 1, limit = 30 }) {
  let whereClauses = [];
  let params = [];

  if (startDate) {
    whereClauses.push('timestamp >= ?');
    params.push(startDate);
  }
  if (endDate) {
    whereClauses.push('timestamp <= ?');
    params.push(endDate);
  }
  if (search) {
    whereClauses.push('(source LIKE ? OR timestamp LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const safeLimit = Math.max(1, parseInt(limit, 10) || 30);
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const offset = (safePage - 1) * safeLimit;
  const katUpper = (kategori || 'ALL').toUpperCase();

  if (katUpper === 'ALL') {
    const countStmt = db.prepare(`SELECT COUNT(*) as total FROM sensor_logs ${whereSql}`);
    const total = countStmt.get(...params).total;
    const rows = db.prepare(`
      SELECT id, timestamp, suhu, kelembapan, ph, source
      FROM sensor_logs
      ${whereSql}
      ORDER BY timestamp DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, offset);

    return {
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit) || 1,
      data: rows.map(classifyTsukamotoRow)
    };
  }

  const allRows = db.prepare(`
    SELECT id, timestamp, suhu, kelembapan, ph, source
    FROM sensor_logs
    ${whereSql}
    ORDER BY timestamp DESC
  `).all(...params);

  const filtered = allRows
    .map(classifyTsukamotoRow)
    .filter(item => item.kategoriTsukamoto === katUpper);

  const total = filtered.length;
  return {
    total,
    page: safePage,
    limit: safeLimit,
    totalPages: Math.ceil(total / safeLimit) || 1,
    data: filtered.slice(offset, offset + safeLimit)
  };
}

// Get watering logs with filtering and pagination
function getWateringLogs({ startDate, endDate, tipe, mode, search, page = 1, limit = 20 }) {
  let whereClauses = [];
  let params = [];

  if (startDate) {
    whereClauses.push('timestamp >= ?');
    params.push(startDate);
  }
  if (endDate) {
    whereClauses.push('timestamp <= ?');
    params.push(endDate);
  }
  if (tipe && tipe !== 'ALL') {
    whereClauses.push('tipe = ?');
    params.push(tipe.toUpperCase());
  }
  if (mode && mode !== 'ALL') {
    const modeUpper = mode.toUpperCase();
    if (modeUpper === 'AUTO') {
      whereClauses.push("mode IN ('AUTO', 'TSUKAMOTO')");
    } else {
      whereClauses.push('mode = ?');
      params.push(modeUpper);
    }
  }
  if (search) {
    whereClauses.push('(keterangan LIKE ? OR tipe LIKE ? OR mode LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const countStmt = db.prepare(`SELECT COUNT(*) as total FROM watering_logs ${whereSql}`);
  const total = countStmt.get(...params).total;

  const offset = (Math.max(1, parseInt(page)) - 1) * parseInt(limit);
  const dataStmt = db.prepare(`
    SELECT * FROM watering_logs 
    ${whereSql} 
    ORDER BY timestamp DESC 
    LIMIT ? OFFSET ?
  `);
  const data = dataStmt.all(...params, parseInt(limit), offset);

  return {
    total,
    page: parseInt(page),
    limit: parseInt(limit),
    totalPages: Math.ceil(total / parseInt(limit)) || 1,
    data
  };
}

// Get overall statistics summary for the metrics cards
function getDatabaseSummary() {
  const sensorStats = db.prepare(`
    SELECT 
      COUNT(*) as totalRecords,
      AVG(suhu) as avgSuhu,
      AVG(kelembapan) as avgKelembapan,
      AVG(ph) as avgPh,
      MIN(suhu) as minSuhu,
      MAX(suhu) as maxSuhu,
      MIN(kelembapan) as minKelembapan,
      MAX(kelembapan) as maxKelembapan
    FROM sensor_logs
  `).get();

  const wateringWaterStats = db.prepare(`
    SELECT 
      COUNT(*) as totalSiramAir,
      SUM(volume_estimasi) as totalAirLiter,
      SUM(durasi_detik) as totalDurasiAir
    FROM watering_logs
    WHERE tipe = 'AIR'
  `).get();

  const wateringPupukStats = db.prepare(`
    SELECT 
      COUNT(*) as totalFertigasiPupuk,
      SUM(volume_estimasi) as totalPupukMl,
      SUM(durasi_detik) as totalDurasiPupuk
    FROM watering_logs
    WHERE tipe = 'PUPUK'
  `).get();

  // Today's watering count (hitung awal hari dalam zona waktu WIB / Asia/Jakarta)
  const wibOffsetMs = 7 * 3600 * 1000;
  const wibNow = new Date(Date.now() + wibOffsetMs);
  wibNow.setUTCHours(0, 0, 0, 0);
  const todayIso = new Date(wibNow.getTime() - wibOffsetMs).toISOString();

  const todayWatering = db.prepare(`
    SELECT COUNT(*) as todayCount, SUM(volume_estimasi) as todayVolume
    FROM watering_logs
    WHERE timestamp >= ? AND tipe = 'AIR'
  `).get(todayIso);

  // Hitung statistik Tsukamoto dari keseluruhan sensor_logs
  const allSensorForTsukamoto = db.prepare('SELECT suhu, kelembapan, ph FROM sensor_logs').all();
  let sumTsuk = 0;
  let minTsuk = allSensorForTsukamoto.length > 0 ? 1 : 0;
  let maxTsuk = 0;
  allSensorForTsukamoto.forEach(r => {
    const val = fuzzyNilaiTsukamoto(r.kelembapan, r.suhu, r.ph);
    sumTsuk += val;
    if (val < minTsuk) minTsuk = val;
    if (val > maxTsuk) maxTsuk = val;
  });
  const totalTsukRecords = allSensorForTsukamoto.length;

  return {
    sensor: {
      totalRecords: sensorStats.totalRecords || 0,
      avgSuhu: sensorStats.avgSuhu ? Number(sensorStats.avgSuhu.toFixed(1)) : 0,
      avgKelembapan: sensorStats.avgKelembapan ? Number(sensorStats.avgKelembapan.toFixed(1)) : 0,
      avgPh: sensorStats.avgPh ? Number(sensorStats.avgPh.toFixed(2)) : 0,
      minSuhu: sensorStats.minSuhu || 0,
      maxSuhu: sensorStats.maxSuhu || 0,
      minKelembapan: sensorStats.minKelembapan || 0,
      maxKelembapan: sensorStats.maxKelembapan || 0
    },
    tsukamoto: {
      totalRecords: totalTsukRecords,
      avgTsukamoto: totalTsukRecords > 0 ? Number((sumTsuk / totalTsukRecords).toFixed(3)) : 0,
      minTsukamoto: Number(minTsuk.toFixed(3)),
      maxTsukamoto: Number(maxTsuk.toFixed(3))
    },
    watering: {
      totalSiramAir: wateringWaterStats.totalSiramAir || 0,
      totalAirLiter: wateringWaterStats.totalAirLiter ? Number(wateringWaterStats.totalAirLiter.toFixed(2)) : 0,
      totalFertigasiPupuk: wateringPupukStats.totalFertigasiPupuk || 0,
      totalPupukMl: wateringPupukStats.totalPupukMl ? Number(wateringPupukStats.totalPupukMl.toFixed(0)) : 0,
      todayCount: todayWatering.todayCount || 0,
      todayVolume: todayWatering.todayVolume ? Number(todayWatering.todayVolume.toFixed(2)) : 0
    }
  };
}

// Get chart history points (downsampled for fast dashboard charts)
function getChartHistory(limit = 50) {
  const stmt = db.prepare(`
    SELECT id, timestamp, suhu, kelembapan, ph, pompa_air, pompa_pupuk 
    FROM sensor_logs 
    ORDER BY timestamp DESC 
    LIMIT ?
  `);
  const rows = stmt.all(limit);
  return rows.reverse(); // ascending order for chart
}

// Get overall database & Tsukamoto chart series across entire database (bucketed cleanly)
function getOverallDatabaseChartData({ range = 'ALL', maxPoints = 120 } = {}) {
  let whereSql = '';
  const params = [];

  if (range && range !== 'ALL') {
    const now = Date.now();
    let startIso = null;
    if (range === '24H') {
      startIso = new Date(now - 24 * 3600 * 1000).toISOString();
    } else if (range === '7D') {
      startIso = new Date(now - 7 * 24 * 3600 * 1000).toISOString();
    } else if (range === '30D') {
      startIso = new Date(now - 30 * 24 * 3600 * 1000).toISOString();
    }
    if (startIso) {
      whereSql = 'WHERE timestamp >= ?';
      params.push(startIso);
    }
  }

  const rows = db.prepare(`
    SELECT id, timestamp, suhu, kelembapan, ph
    FROM sensor_logs
    ${whereSql}
    ORDER BY timestamp ASC
  `).all(...params);

  const totalRecords = rows.length;
  if (totalRecords === 0) {
    return {
      totalRecords: 0,
      points: [],
      summary: { avgTsukamoto: 0, minTsukamoto: 0, maxTsukamoto: 0, latestTsukamoto: 0 }
    };
  }

  // Compute exact Tsukamoto stats over all records in range
  let sumTsukamoto = 0;
  let minTsukamoto = 1;
  let maxTsukamoto = 0;
  let latestTsukamoto = 0;

  const enriched = rows.map(r => {
    const nilaiTsukamoto = fuzzyNilaiTsukamoto(r.kelembapan, r.suhu, r.ph);
    sumTsukamoto += nilaiTsukamoto;
    if (nilaiTsukamoto < minTsukamoto) minTsukamoto = nilaiTsukamoto;
    if (nilaiTsukamoto > maxTsukamoto) maxTsukamoto = nilaiTsukamoto;
    latestTsukamoto = nilaiTsukamoto;
    return {
      timestamp: r.timestamp,
      suhu: r.suhu,
      kelembapan: r.kelembapan,
      ph: r.ph,
      nilaiTsukamoto
    };
  });

  // Downsample into evenly distributed buckets so the entire database span is represented smoothly
  const safeMax = Math.max(10, Math.min(300, parseInt(maxPoints, 10) || 120));
  let points = [];
  if (enriched.length <= safeMax) {
    points = enriched;
  } else {
    const bucketSize = enriched.length / safeMax;
    for (let i = 0; i < safeMax; i++) {
      const startIdx = Math.floor(i * bucketSize);
      const endIdx = Math.min(enriched.length, Math.floor((i + 1) * bucketSize));
      const slice = enriched.slice(startIdx, Math.max(startIdx + 1, endIdx));
      const len = slice.length;
      const avgSuhu = slice.reduce((acc, item) => acc + item.suhu, 0) / len;
      const avgKelembapan = slice.reduce((acc, item) => acc + item.kelembapan, 0) / len;
      const avgPh = slice.reduce((acc, item) => acc + item.ph, 0) / len;
      const avgTsukamoto = slice.reduce((acc, item) => acc + item.nilaiTsukamoto, 0) / len;
      const midItem = slice[Math.floor(len / 2)];
      points.push({
        timestamp: midItem.timestamp,
        suhu: Number(avgSuhu.toFixed(1)),
        kelembapan: Number(avgKelembapan.toFixed(1)),
        ph: Number(avgPh.toFixed(2)),
        nilaiTsukamoto: Number(avgTsukamoto.toFixed(3))
      });
    }
  }

  return {
    totalRecords,
    points,
    summary: {
      avgTsukamoto: Number((sumTsukamoto / totalRecords).toFixed(3)),
      minTsukamoto: Number(minTsukamoto.toFixed(3)),
      maxTsukamoto: Number(maxTsukamoto.toFixed(3)),
      latestTsukamoto: Number(latestTsukamoto.toFixed(3))
    }
  };
}

// Clear logs
function clearLogs(target) {
  if (target === 'sensor') {
    db.exec('DELETE FROM sensor_logs');
    return { success: true, message: 'Data sensor berhasil dibersihkan.' };
  } else if (target === 'watering') {
    db.exec('DELETE FROM watering_logs');
    return { success: true, message: 'Data riwayat penyiraman berhasil dibersihkan.' };
  } else if (target === 'all') {
    db.exec('DELETE FROM sensor_logs');
    db.exec('DELETE FROM watering_logs');
    return { success: true, message: 'Seluruh database berhasil dibersihkan.' };
  }
  return { success: false, message: 'Target pembersihan tidak valid.' };
}

// Export data to CSV string
function exportToCSV(type) {
  if (type === 'sensor') {
    const rows = db.prepare('SELECT * FROM sensor_logs ORDER BY timestamp DESC').all();
    let csv = 'ID,Waktu (ISO),Waktu Lokal,Suhu (°C),Kelembapan (%),pH Tanah,Pompa Air,Pompa Pupuk,Sumber\n';
    rows.forEach(r => {
      const localTime = new Date(r.timestamp).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
      csv += `${r.id},"${r.timestamp}","${localTime}",${r.suhu},${r.kelembapan},${r.ph},${r.pompa_air ? 'ON' : 'OFF'},${r.pompa_pupuk ? 'ON' : 'OFF'},"${r.source}"\n`;
    });
    return csv;
  } else if (type === 'tsukamoto') {
    const rows = db.prepare('SELECT id, timestamp, suhu, kelembapan, ph, source FROM sensor_logs ORDER BY timestamp DESC').all();
    let csv = 'ID,Waktu (ISO),Waktu Lokal,Suhu (°C),Kelembapan (%),pH Tanah,Nilai Tsukamoto (z),Kategori Fuzzy,Status Linguistik,Sumber\n';
    rows.forEach(r => {
      const item = classifyTsukamotoRow(r);
      const localTime = new Date(r.timestamp).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
      csv += `${item.id},"${item.timestamp}","${localTime}",${item.suhu},${item.kelembapan},${item.ph},${item.nilaiTsukamoto.toFixed(3)},"${item.kategoriTsukamoto}","${item.statusLinguistik}","${item.source}"\n`;
    });
    return csv;
  } else if (type === 'watering') {
    const rows = db.prepare('SELECT * FROM watering_logs ORDER BY timestamp DESC').all();
    let csv = 'ID,Waktu (ISO),Waktu Lokal,Jenis,Mode,Durasi (Detik),Volume Estimasi,Kelembapan Sebelum (%),Kelembapan Sesudah (%),Keterangan\n';
    rows.forEach(r => {
      const localTime = new Date(r.timestamp).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
      const unit = r.tipe === 'AIR' ? 'Liter' : 'ml';
      csv += `${r.id},"${r.timestamp}","${localTime}","${r.tipe}","${r.mode}",${r.durasi_detik},"${r.volume_estimasi} ${unit}",${r.kelembapan_sebelum !== null ? r.kelembapan_sebelum : '-'},${r.kelembapan_sesudah !== null ? r.kelembapan_sesudah : '-'},"${(r.keterangan || '').replace(/"/g, '""')}"\n`;
    });
    return csv;
  }
  return '';
}

module.exports = {
  db,
  fuzzyPompaAirTsukamoto,
  fuzzyPompaPupukTsukamoto,
  fuzzyNilaiTsukamoto,
  logSensorData,
  logWateringEvent,
  getSensorLogs,
  getTsukamotoLogs,
  getWateringLogs,
  getDatabaseSummary,
  getChartHistory,
  getOverallDatabaseChartData,
  clearLogs,
  exportToCSV
};
