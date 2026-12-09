/**
 * AquaSmart IoT - Database & History Controller
 * Handles live queries, pagination, filtering, and CSV export.
 * Auto-refresh setiap 30 menit untuk sinkronisasi data terbaru.
 */

document.addEventListener('DOMContentLoaded', () => {
  // ==========================================
  // STATE MANAGEMENT
  // ==========================================
  const state = {
    activeTab: 'sensor',
    chartRange: 'ALL',
    sensor: {
      page: 1,
      limit: 30,
      search: '',
      range: 'ALL',
      total: 0,
      totalPages: 1
    },
    watering: {
      page: 1,
      limit: 30,
      search: '',
      range: 'ALL',
      kategori: 'ALL',
      total: 0,
      totalPages: 1
    }
  };

  // ==========================================
  // DATABASE INPUT INTERVAL & AUTO-SYNC TIMER
  // ==========================================
  let dbIntervalMinutes = 10;
  let nextDbLogTime = Date.now() + dbIntervalMinutes * 60 * 1000;
  let nextRefreshAt = Date.now() + 60 * 1000; // Sinkron tampilan tiap 1 menit

  async function fetchDbConfig() {
    try {
      const res = await fetch('/api/database/config');
      const data = await res.json();
      if (data.success) {
        dbIntervalMinutes = data.databaseIntervalMenit || 10;
        const select = document.getElementById('dbIntervalSelect');
        if (select) select.value = String(dbIntervalMinutes);
        if (data.nextDbLogTime) {
          nextDbLogTime = data.nextDbLogTime;
        }
      }
    } catch (e) {
      console.warn('Gagal memuat konfigurasi interval database:', e);
    }
  }

  function updateCountdownDisplay() {
    const now = Date.now();

    // 1. Countdown Input Database
    const remainingInput = Math.max(0, nextDbLogTime - now);
    const inMins = Math.floor(remainingInput / 60000);
    const inSecs = Math.floor((remainingInput % 60000) / 1000);
    const inputBadge = document.getElementById('dbNextInputCountdown');
    if (inputBadge) {
      inputBadge.textContent = `⏱ Input berikutnya: ${String(inMins).padStart(2, '0')}:${String(inSecs).padStart(2, '0')}`;
    }

    if (remainingInput <= 0) {
      nextDbLogTime = now + dbIntervalMinutes * 60000;
      setTimeout(() => {
        fetchSummary();
        loadCharts();
        if (state.activeTab === 'sensor') loadSensorData(state.sensor.page);
      }, 1500);
    }

    // 2. Countdown Sinkron Otomatis Tampilan
    const remainingRefresh = Math.max(0, nextRefreshAt - now);
    const refMins = Math.floor(remainingRefresh / 60000);
    const refSecs = Math.floor((remainingRefresh % 60000) / 1000);
    const refreshBadge = document.getElementById('autoRefreshCountdown');
    if (refreshBadge) {
      refreshBadge.textContent = `⏱ Sinkron otomatis dalam ${String(refMins).padStart(2, '0')}:${String(refSecs).padStart(2, '0')}`;
    }
    if (remainingRefresh <= 0) {
      nextRefreshAt = now + 60 * 1000;
      triggerAutoRefresh();
    }
  }

  function triggerAutoRefresh() {
    fetchSummary();
    loadCharts();
    if (state.activeTab === 'sensor') loadSensorData(state.sensor.page);
    else if (state.activeTab === 'watering') loadWateringData(state.watering.page);
    const el = document.getElementById('autoRefreshCountdown');
    if (el) {
      el.classList.add('refresh-flash');
      setTimeout(() => el.classList.remove('refresh-flash'), 800);
    }
  }

  // Update countdown setiap detik
  setInterval(updateCountdownDisplay, 1000);
  updateCountdownDisplay();

  // Event listener untuk pilihan interval input database
  const dbIntervalSelect = document.getElementById('dbIntervalSelect');
  if (dbIntervalSelect) {
    dbIntervalSelect.addEventListener('change', async () => {
      const selected = Number(dbIntervalSelect.value);
      try {
        const res = await fetch('/api/database/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ databaseIntervalMenit: selected })
        });
        const data = await res.json();
        if (data.success) {
          dbIntervalMinutes = selected;
          nextDbLogTime = data.nextDbLogTime || (Date.now() + dbIntervalMinutes * 60000);
          updateCountdownDisplay();
          const badge = document.getElementById('dbNextInputCountdown');
          if (badge) {
            badge.classList.add('refresh-flash');
            setTimeout(() => badge.classList.remove('refresh-flash'), 800);
          }
          if (window.SmartFarmingNotify) {
            window.SmartFarmingNotify.send({
              title: 'Data Tersimpan ke Database',
              message: 'Rekaman sensor & nilai Tsukamoto terbaru berhasil dicatat.',
              type: 'success',
              tag: 'db-manual-save',
              cooldownMs: 0
            });
          }
        }
      } catch (err) {
        console.error('Gagal memperbarui interval database:', err);
      }
    });
  }

  // Event listener tombol input manual data sekarang
  const btnManualDbLog = document.getElementById('btnManualDbLog');
  if (btnManualDbLog) {
    btnManualDbLog.addEventListener('click', async () => {
      const originalText = btnManualDbLog.innerHTML;
      btnManualDbLog.disabled = true;
      btnManualDbLog.innerHTML = '<span>Menyimpan...</span>';
      try {
        const res = await fetch('/api/database/input-now', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: 'Sensor Gateway' })
        });
        const data = await res.json();
        if (data.success) {
          nextDbLogTime = data.nextDbLogTime || (Date.now() + dbIntervalMinutes * 60000);
          fetchSummary();
          loadCharts();
          loadSensorData(1);
          const badge = document.getElementById('dbNextInputCountdown');
          if (badge) {
            badge.classList.add('refresh-flash');
            setTimeout(() => badge.classList.remove('refresh-flash'), 800);
          }
          if (window.SmartFarmingNotify) {
            window.SmartFarmingNotify.send({
              title: 'Data Tersimpan ke Database',
              message: 'Rekaman sensor & nilai Tsukamoto terbaru berhasil dicatat.',
              type: 'success',
              tag: 'db-manual-save',
              cooldownMs: 0
            });
          }
        }
      } catch (err) {
        console.error('Gagal input manual database:', err);
      } finally {
        btnManualDbLog.disabled = false;
        btnManualDbLog.innerHTML = originalText;
      }
    });
  }

  // ==========================================
  // REAL-TIME CLOCK
  // ==========================================
  function updateClock() {
    const clockEl = document.getElementById('digitalClock');
    if (!clockEl) return;
    const now = new Date();
    const timeStr = now.toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZone: 'Asia/Jakarta'
    });
    clockEl.textContent = `${timeStr} WIB`;
  }
  setInterval(updateClock, 1000);
  updateClock();

  // ==========================================
  // METRICS & SUMMARY
  // ==========================================
  async function fetchSummary() {
    try {
      const res = await fetch('/api/database/summary');
      const data = await res.json();
      if (!data.success) return;

      const { sensor, tsukamoto } = data;

      // Update Metric Cards
      document.getElementById('metricTotalSensor').textContent = sensor.totalRecords.toLocaleString('id-ID');
      document.getElementById('metricAvgTemp').textContent = `Rata-rata Suhu: ${sensor.avgSuhu}°C (Min: ${sensor.minSuhu}° | Max: ${sensor.maxSuhu}°)`;
      document.getElementById('metricAvgMoisture').textContent = `${sensor.avgKelembapan}%`;
      document.getElementById('metricMoistureRange').textContent = `Rentang: ${sensor.minKelembapan}% s/d ${sensor.maxKelembapan}%`;
      
      document.getElementById('metricAvgPh').textContent = sensor.avgPh.toFixed(2);
      const phStatus = sensor.avgPh < 6.5 ? 'Kondisi: Cenderung Asam' : (sensor.avgPh > 7.5 ? 'Kondisi: Cenderung Basa' : 'Kondisi: Netral Ideal');
      document.getElementById('metricPhStatus').textContent = phStatus;

      const elAvgTsukamoto = document.getElementById('metricAvgTsukamoto');
      const elTsukRange = document.getElementById('metricTsukamotoRange');
      const elTotalTsuk = document.getElementById('metricTotalTsukamoto');
      const elTsukStatus = document.getElementById('metricTsukamotoStatus');
      const tsuk = tsukamoto || { totalRecords: sensor.totalRecords, avgTsukamoto: 0, minTsukamoto: 0, maxTsukamoto: 0 };

      if (elAvgTsukamoto) elAvgTsukamoto.textContent = Number(tsuk.avgTsukamoto || 0).toFixed(3);
      if (elTsukRange) elTsukRange.textContent = `Rentang z: ${Number(tsuk.minTsukamoto || 0).toFixed(3)} s/d ${Number(tsuk.maxTsukamoto || 0).toFixed(3)}`;
      if (elTotalTsuk) elTotalTsuk.textContent = (tsuk.totalRecords || 0).toLocaleString('id-ID');
      if (elTsukStatus) elTsukStatus.textContent = 'Sinkron 1:1 dengan data sensor';

      // Update Badges on Tabs
      document.getElementById('badgeTabSensor').textContent = sensor.totalRecords.toLocaleString('id-ID');
      document.getElementById('badgeTabWatering').textContent = (tsuk.totalRecords || 0).toLocaleString('id-ID');

    } catch (err) {
      console.error('Error fetching summary:', err);
    }
  }

  function getStartDateIsoForRange(range) {
    if (!range || range === 'ALL') return null;
    const now = new Date();
    let startDate = null;
    if (range === '24H') {
      startDate = new Date(now.getTime() - 24 * 3600 * 1000);
    } else if (range === 'TODAY') {
      const wibOffsetMs = 7 * 3600 * 1000;
      const wibNow = new Date(Date.now() + wibOffsetMs);
      wibNow.setUTCHours(0, 0, 0, 0);
      startDate = new Date(wibNow.getTime() - wibOffsetMs);
    } else if (range === '7D') {
      startDate = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
    }
    return startDate ? startDate.toISOString() : null;
  }

  // ==========================================
  // TAB 1: SENSOR DATA TABLE & PAGINATION
  // ==========================================
  async function loadSensorData(page = 1) {
    state.sensor.page = page;
    const tbody = document.getElementById('sensorTableBody');
    tbody.innerHTML = `
      <tr>
        <td colspan="8" style="text-align: center; padding: 2.5rem; color: var(--text-muted);">
          Memuat data telemetri sensor...
        </td>
      </tr>
    `;

    try {
      const params = new URLSearchParams({
        page: state.sensor.page,
        limit: state.sensor.limit
      });

      if (state.sensor.search) params.append('search', state.sensor.search);

      const startIso = getStartDateIsoForRange(state.sensor.range);
      if (startIso) params.append('startDate', startIso);

      const res = await fetch(`/api/database/sensor?${params.toString()}`);
      const result = await res.json();

      if (!result.success || !result.data || result.data.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="8" class="table-empty-state">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                <circle cx="12" cy="12" r="10"></circle>
                <line x1="8" y1="12" x2="16" y2="12"></line>
              </svg>
              <p>Tidak ada rekaman data sensor yang cocok dengan filter.</p>
            </td>
          </tr>
        `;
        renderPagination('sensor', 0, 1, 1);
        return;
      }

      state.sensor.total = result.total;
      state.sensor.totalPages = result.totalPages;

      // Render rows
      tbody.innerHTML = result.data.map(item => {
        const dateObj = new Date(item.timestamp);
        const formattedTime = dateObj.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Jakarta' });
        const formattedDate = dateObj.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' });

        // pH category
        let phBadgeClass = 'badge-tag auto';
        let phText = `${item.ph.toFixed(2)} (Netral)`;
        if (item.ph < 6.5) {
          phBadgeClass = 'badge-tag manual';
          phText = `${item.ph.toFixed(2)} (Asam)`;
        } else if (item.ph > 7.5) {
          phBadgeClass = 'badge-tag water';
          phText = `${item.ph.toFixed(2)} (Basa)`;
        }

        // Moisture percentage
        const moisturePct = Math.min(100, Math.max(0, item.kelembapan));

        return `
          <tr>
            <td style="font-weight: 700; color: var(--text-dim);">#${item.id}</td>
            <td>
              <div style="font-weight: 600; color: var(--text-main);">${formattedTime}</div>
              <div style="font-size: 0.75rem; color: var(--text-dim);">${formattedDate}</div>
            </td>
            <td>
              <span style="font-weight: 700; color: var(--amber-primary); font-size: 0.95rem;">
                ${item.suhu}°C
              </span>
            </td>
            <td>
              <div class="table-meter">
                <span style="font-weight: 700; color: var(--cyan-primary); min-width: 44px;">
                  ${item.kelembapan}%
                </span>
                <div class="table-meter-bar">
                  <div class="table-meter-fill moisture" style="width: ${moisturePct}%"></div>
                </div>
              </div>
            </td>
            <td>
              <span class="${phBadgeClass}">${phText}</span>
            </td>
            <td>
              <span class="badge-tag ${item.pompa_air ? 'on' : 'off'}">
                ${item.pompa_air ? '● NYALA' : '○ MATI'}
              </span>
            </td>
            <td>
              <span class="badge-tag ${item.pompa_pupuk ? 'on' : 'off'}">
                ${item.pompa_pupuk ? '● NYALA' : '○ MATI'}
              </span>
            </td>
            <td>
              <span class="badge-tag esp">
                ${item.source === 'simulator' ? 'Sensor Gateway' : item.source}
              </span>
            </td>
          </tr>
        `;
      }).join('');

      renderPagination('sensor', result.total, state.sensor.page, result.totalPages);

    } catch (err) {
      console.error('Error loading sensor data:', err);
      tbody.innerHTML = `
        <tr>
          <td colspan="8" style="text-align: center; padding: 2rem; color: #ef4444;">
            Gagal mengambil data sensor dari server.
          </td>
        </tr>
      `;
    }
  }

  // ==========================================
  // TAB 2: DATABASE TSUKAMOTO (MENGIKUTI DATA SENSOR, TANPA PENYIRAMAN)
  // ==========================================
  async function loadWateringData(page = 1) {
    state.watering.page = page;
    const tbody = document.getElementById('wateringTableBody');
    tbody.innerHTML = `
      <tr>
        <td colspan="9" style="text-align: center; padding: 2.5rem; color: var(--text-muted);">
          Memuat data Database Tsukamoto...
        </td>
      </tr>
    `;

    try {
      const params = new URLSearchParams({
        page: state.watering.page,
        limit: state.watering.limit
      });

      if (state.watering.search) params.append('search', state.watering.search);
      if (state.watering.kategori !== 'ALL') params.append('kategori', state.watering.kategori);

      const startIso = getStartDateIsoForRange(state.watering.range);
      if (startIso) params.append('startDate', startIso);

      const res = await fetch(`/api/database/tsukamoto?${params.toString()}`);
      const result = await res.json();

      if (!result.success || !result.data || result.data.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="9" class="table-empty-state">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                <circle cx="12" cy="12" r="10"></circle>
                <line x1="8" y1="12" x2="16" y2="12"></line>
              </svg>
              <p>Tidak ada rekaman data Tsukamoto yang sesuai filter.</p>
            </td>
          </tr>
        `;
        renderPagination('watering', 0, 1, 1);
        return;
      }

      state.watering.total = result.total;
      state.watering.totalPages = result.totalPages;

      tbody.innerHTML = result.data.map(item => {
        const dateObj = new Date(item.timestamp);
        const formattedTime = dateObj.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Jakarta' });
        const formattedDate = dateObj.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' });

        let katBadge = '<span class="badge-tag auto">Rendah</span>';
        if (item.kategoriTsukamoto === 'TINGGI') {
          katBadge = '<span class="badge-tag manual">Tinggi</span>';
        } else if (item.kategoriTsukamoto === 'SEDANG') {
          katBadge = '<span class="badge-tag water">Sedang</span>';
        }

        const nilaiPct = Math.min(100, Math.max(0, Number(item.nilaiTsukamoto) * 100));

        return `
          <tr>
            <td style="font-weight: 700; color: var(--text-dim);">#${item.id}</td>
            <td>
              <div style="font-weight: 600; color: var(--text-main);">${formattedTime}</div>
              <div style="font-size: 0.75rem; color: var(--text-dim);">${formattedDate}</div>
            </td>
            <td>
              <span style="font-weight: 700; color: var(--amber-primary);">${item.suhu}°C</span>
            </td>
            <td>
              <span style="font-weight: 700; color: var(--emerald-primary);">${item.kelembapan}%</span>
            </td>
            <td>
              <span style="font-weight: 700; color: var(--violet-primary);">${Number(item.ph).toFixed(2)}</span>
            </td>
            <td>
              <div class="table-meter">
                <span style="font-weight: 800; color: var(--text-heading); min-width: 48px;">
                  ${Number(item.nilaiTsukamoto).toFixed(3)}
                </span>
                <div class="table-meter-bar">
                  <div class="table-meter-fill moisture" style="width: ${nilaiPct}%"></div>
                </div>
              </div>
            </td>
            <td>${katBadge}</td>
            <td style="color: var(--text-muted); font-size: 0.82rem;">
              ${item.statusLinguistik || '-'}
            </td>
            <td>
              <span class="badge-tag esp">
                ${item.source === 'simulator' ? 'Sensor Gateway' : item.source}
              </span>
            </td>
          </tr>
        `;
      }).join('');

      renderPagination('watering', result.total, state.watering.page, result.totalPages);

    } catch (err) {
      console.error('Error loading Tsukamoto data:', err);
      tbody.innerHTML = `
        <tr>
          <td colspan="9" style="text-align: center; padding: 2rem; color: #dc2626;">
            Gagal mengambil data Database Tsukamoto dari server.
          </td>
        </tr>
      `;
    }
  }

  // ==========================================
  // PAGINATION CONTROLS GENERATOR
  // ==========================================
  function renderPagination(type, total, currentPage, totalPages) {
    const infoEl = document.getElementById(`${type}PaginationInfo`);
    const controlsEl = document.getElementById(`${type}PaginationControls`);
    if (!infoEl || !controlsEl) return;

    if (total === 0) {
      infoEl.textContent = 'Menampilkan 0 dari 0 data';
      controlsEl.innerHTML = '';
      return;
    }

    const limit = state[type].limit;
    const start = (currentPage - 1) * limit + 1;
    const end = Math.min(total, currentPage * limit);
    infoEl.textContent = `Menampilkan ${start} - ${end} dari ${total} data`;

    let html = '';
    // Previous Button
    html += `
      <button class="page-btn" ${currentPage <= 1 ? 'disabled' : ''} onclick="window.changePage('${type}', ${currentPage - 1})" title="Halaman Sebelumnya">
        &laquo;
      </button>
    `;

    // Page Numbers (sliding window max 5 numbers)
    let startPage = Math.max(1, currentPage - 2);
    let endPage = Math.min(totalPages, startPage + 4);
    if (endPage - startPage < 4) {
      startPage = Math.max(1, endPage - 4);
    }

    for (let p = startPage; p <= endPage; p++) {
      html += `
        <button class="page-btn ${p === currentPage ? 'active' : ''}" onclick="window.changePage('${type}', ${p})">
          ${p}
        </button>
      `;
    }

    // Next Button
    html += `
      <button class="page-btn" ${currentPage >= totalPages ? 'disabled' : ''} onclick="window.changePage('${type}', ${currentPage + 1})" title="Halaman Selanjutnya">
        &raquo;
      </button>
    `;

    controlsEl.innerHTML = html;
  }

  // Expose global page changer for onclick
  window.changePage = (type, page) => {
    if (type === 'sensor') loadSensorData(page);
    else if (type === 'watering') loadWateringData(page);
  };

  // ==========================================
  // CSV DOWNLOAD HELPERS
  // ==========================================
  function downloadCSV(type, label) {
    const btn = document.getElementById(type === 'sensor' ? 'btnDownloadSensorCsv' : 'btnDownloadWateringCsv');
    const originalHtml = btn ? btn.innerHTML : '';
    if (btn) {
      btn.innerHTML = '<span style="opacity:0.7">Mengunduh...</span>';
      btn.disabled = true;
    }

    fetch(`/api/database/export/${type}`)
      .then(res => {
        if (!res.ok) throw new Error('Server error: ' + res.status);
        return res.blob();
      })
      .then(blob => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `smartfarming_${type}_${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      })
      .catch(err => {
        alert('Gagal mengunduh CSV: ' + err.message);
      })
      .finally(() => {
        if (btn) {
          btn.innerHTML = originalHtml;
          btn.disabled = false;
        }
      });
  }

  // ==========================================
  // TAB SWITCHING LOGIC
  // ==========================================
  const tabBtns = document.querySelectorAll('.db-tab-btn');
  const tabContents = {
    sensor: document.getElementById('tabContentSensor'),
    watering: document.getElementById('tabContentWatering')
  };

  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const targetTab = btn.getAttribute('data-tab');
      state.activeTab = targetTab;

      // Update active button
      tabBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      // Update visible content
      Object.keys(tabContents).forEach(tabKey => {
        if (tabKey === targetTab) {
          tabContents[tabKey].classList.remove('hidden');
        } else {
          tabContents[tabKey].classList.add('hidden');
        }
      });

      // Lazy load tab data
      if (targetTab === 'sensor') {
        loadSensorData(state.sensor.page);
      } else if (targetTab === 'watering') {
        loadWateringData(state.watering.page);
      }
    });
  });

  // ==========================================
  // SENSOR FILTERS & EVENTS
  // ==========================================
  const sensorSearchInput = document.getElementById('sensorSearchInput');
  let searchSensorTimeout = null;
  sensorSearchInput?.addEventListener('input', (e) => {
    clearTimeout(searchSensorTimeout);
    searchSensorTimeout = setTimeout(() => {
      state.sensor.search = e.target.value.trim();
      loadSensorData(1);
    }, 350);
  });

  document.getElementById('sensorTimeRange')?.addEventListener('change', (e) => {
    state.sensor.range = e.target.value;
    loadSensorData(1);
  });

  document.getElementById('sensorPageLimit')?.addEventListener('change', (e) => {
    state.sensor.limit = parseInt(e.target.value);
    loadSensorData(1);
  });

  document.getElementById('btnRefreshSensor')?.addEventListener('click', () => {
    loadSensorData(state.sensor.page);
    fetchSummary();
  });

  // Tombol Unduh CSV - Data Sensor
  document.getElementById('btnDownloadSensorCsv')?.addEventListener('click', () => {
    downloadCSV('sensor', 'Sensor Telemetri');
  });

  // Tombol Unduh CSV - Database Tsukamoto (mengikuti data sensor, tanpa penyiraman)
  document.getElementById('btnDownloadWateringCsv')?.addEventListener('click', () => {
    downloadCSV('tsukamoto', 'Database Tsukamoto');
  });

  // Tombol Unduh CSV - Seluruh Database (kedua tabel sekaligus)
  document.getElementById('btnDownloadAllCsv')?.addEventListener('click', () => {
    downloadCSV('sensor', 'Sensor');
    setTimeout(() => downloadCSV('tsukamoto', 'Database Tsukamoto'), 800);
  });

  // ==========================================
  // DATABASE TSUKAMOTO FILTERS & EVENTS
  // ==========================================
  const wateringSearchInput = document.getElementById('wateringSearchInput');
  let searchWateringTimeout = null;
  wateringSearchInput?.addEventListener('input', (e) => {
    clearTimeout(searchWateringTimeout);
    searchWateringTimeout = setTimeout(() => {
      state.watering.search = e.target.value.trim();
      loadWateringData(1);
    }, 350);
  });

  document.getElementById('tsukamotoTimeRange')?.addEventListener('change', (e) => {
    state.watering.range = e.target.value;
    loadWateringData(1);
  });

  document.getElementById('tsukamotoFilterCategory')?.addEventListener('change', (e) => {
    state.watering.kategori = e.target.value;
    loadWateringData(1);
  });

  document.getElementById('wateringPageLimit')?.addEventListener('change', (e) => {
    state.watering.limit = parseInt(e.target.value);
    loadWateringData(1);
  });

  document.getElementById('btnRefreshWatering')?.addEventListener('click', () => {
    loadWateringData(state.watering.page);
    fetchSummary();
  });

  // ==========================================
  // 2 PANEL GRAFIK KESELURUHAN (DATABASE & TSUKAMOTO)
  // ==========================================
  let dbOverallChartInstance = null;
  let dbTsukamotoChartInstance = null;

  function formatChartLabel(isoStr, range) {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return isoStr;
    if (range === '24H') {
      return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });
    }
    return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', timeZone: 'Asia/Jakarta' }) + ' ' +
      d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });
  }

  async function loadCharts() {
    if (typeof Chart === 'undefined') return;
    try {
      const params = new URLSearchParams({
        range: state.chartRange,
        maxPoints: 120
      });
      const res = await fetch(`/api/database/chart?${params.toString()}`);
      const result = await res.json();
      if (!result.success) return;

      const points = result.points || [];
      const totalRecords = result.totalRecords || 0;
      const summary = result.summary || { avgTsukamoto: 0, minTsukamoto: 0, maxTsukamoto: 0, latestTsukamoto: 0 };

      const badgeOverall = document.getElementById('dbOverallChartBadge');
      if (badgeOverall) {
        badgeOverall.textContent = `${totalRecords.toLocaleString('id-ID')} rekaman`;
      }

      const badgeTsukamoto = document.getElementById('dbTsukamotoChartBadge');
      if (badgeTsukamoto) {
        badgeTsukamoto.textContent = `Rata-rata: ${Number(summary.avgTsukamoto || 0).toFixed(3)} • Terkini: ${Number(summary.latestTsukamoto || 0).toFixed(3)}`;
      }

      const labels = points.map(p => formatChartLabel(p.timestamp, state.chartRange));
      const suhuVals = points.map(p => p.suhu);
      const moistureVals = points.map(p => p.kelembapan);
      const phVals = points.map(p => p.ph);
      const tsukamotoVals = points.map(p => p.nilaiTsukamoto);

      const tooltipStyle = {
        backgroundColor: 'rgba(6, 78, 59, 0.95)',
        titleColor: '#ffffff',
        bodyColor: '#d1fae5',
        borderColor: 'rgba(16, 185, 129, 0.35)',
        borderWidth: 1,
        padding: 10,
        displayColors: true,
        usePointStyle: true
      };

      // Panel 1: Grafik Database Keseluruhan
      const overallCanvas = document.getElementById('dbOverallChartCanvas');
      if (overallCanvas) {
        const ctxOverall = overallCanvas.getContext('2d');
        if (dbOverallChartInstance) dbOverallChartInstance.destroy();

        dbOverallChartInstance = new Chart(ctxOverall, {
          type: 'line',
          data: {
            labels,
            datasets: [
              {
                label: 'Suhu (°C)',
                data: suhuVals,
                borderColor: '#d97706',
                backgroundColor: 'rgba(217, 119, 6, 0.12)',
                borderWidth: 2,
                fill: false,
                tension: 0.32,
                pointRadius: 1.5,
                pointHoverRadius: 5,
                yAxisID: 'y'
              },
              {
                label: 'Kelembapan Tanah (%)',
                data: moistureVals,
                borderColor: '#059669',
                backgroundColor: 'rgba(16, 185, 129, 0.16)',
                borderWidth: 2.2,
                fill: true,
                tension: 0.32,
                pointRadius: 1.5,
                pointHoverRadius: 5,
                yAxisID: 'y'
              },
              {
                label: 'pH Tanah',
                data: phVals,
                borderColor: '#7c3aed',
                backgroundColor: 'rgba(124, 58, 237, 0.1)',
                borderWidth: 2,
                borderDash: [4, 3],
                fill: false,
                tension: 0.32,
                pointRadius: 1.5,
                pointHoverRadius: 5,
                yAxisID: 'y1'
              }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
              legend: { display: false },
              tooltip: tooltipStyle
            },
            scales: {
              x: {
                grid: { color: 'rgba(16, 185, 129, 0.08)' },
                ticks: {
                  color: '#4b6b5c',
                  font: { size: 10, family: 'Plus Jakarta Sans' },
                  maxRotation: 0,
                  autoSkip: true,
                  maxTicksLimit: 8
                }
              },
              y: {
                type: 'linear',
                position: 'left',
                suggestedMin: 15,
                suggestedMax: 85,
                title: { display: true, text: 'Suhu (°C) & Kelembapan (%)', color: '#059669', font: { size: 11, weight: '600' } },
                grid: { color: 'rgba(16, 185, 129, 0.1)' },
                ticks: { color: '#4b6b5c', font: { size: 10 } }
              },
              y1: {
                type: 'linear',
                position: 'right',
                min: 4,
                max: 9,
                title: { display: true, text: 'pH Tanah', color: '#7c3aed', font: { size: 11, weight: '600' } },
                grid: { drawOnChartArea: false },
                ticks: { color: '#7c3aed', font: { size: 10 } }
              }
            }
          }
        });
      }

      // Panel 2: Grafik Data Tsukamoto Keseluruhan (Hanya Nilai Tsukamoto)
      const tsukamotoCanvas = document.getElementById('dbTsukamotoChartCanvas');
      if (tsukamotoCanvas) {
        const ctxTsukamoto = tsukamotoCanvas.getContext('2d');
        if (dbTsukamotoChartInstance) dbTsukamotoChartInstance.destroy();

        const grad = ctxTsukamoto.createLinearGradient(0, 0, 0, 280);
        grad.addColorStop(0, 'rgba(16, 185, 129, 0.30)');
        grad.addColorStop(1, 'rgba(16, 185, 129, 0.02)');

        dbTsukamotoChartInstance = new Chart(ctxTsukamoto, {
          type: 'line',
          data: {
            labels,
            datasets: [
              {
                label: 'Nilai Tsukamoto (z)',
                data: tsukamotoVals,
                borderColor: '#059669',
                backgroundColor: grad,
                borderWidth: 2.5,
                fill: true,
                tension: 0.32,
                pointRadius: 1.5,
                pointHoverRadius: 5,
                pointBackgroundColor: '#059669'
              }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
              legend: { display: false },
              tooltip: tooltipStyle
            },
            scales: {
              x: {
                grid: { color: 'rgba(16, 185, 129, 0.08)' },
                ticks: {
                  color: '#4b6b5c',
                  font: { size: 10, family: 'Plus Jakarta Sans' },
                  maxRotation: 0,
                  autoSkip: true,
                  maxTicksLimit: 8
                }
              },
              y: {
                min: 0,
                max: 1,
                title: { display: true, text: 'Nilai Tsukamoto (z)', color: '#059669', font: { size: 11, weight: '600' } },
                grid: { color: 'rgba(16, 185, 129, 0.1)' },
                ticks: { color: '#4b6b5c', font: { size: 10 } }
              }
            }
          }
        });
      }
    } catch (err) {
      console.error('Gagal memuat grafik database keseluruhan:', err);
    }
  }

  document.getElementById('dbChartRangeSelect')?.addEventListener('change', (e) => {
    state.chartRange = e.target.value;
    loadCharts();
  });

  // Global Refresh Button
  document.getElementById('btnGlobalRefresh')?.addEventListener('click', () => {
    nextRefreshAt = Date.now() + 60 * 1000;
    fetchSummary();
    loadCharts();
    if (state.activeTab === 'sensor') loadSensorData(state.sensor.page);
    else if (state.activeTab === 'watering') loadWateringData(state.watering.page);
  });

  // ==========================================
  // CLEAR DATA CONFIRMATION MODAL
  // ==========================================
  const clearModal = document.getElementById('clearModal');
  const btnOpenClearModal = document.getElementById('btnOpenClearModal');
  const btnCancelClear = document.getElementById('btnCancelClear');
  const btnConfirmClear = document.getElementById('btnConfirmClear');
  const clearTargetSelect = document.getElementById('clearTargetSelect');

  btnOpenClearModal?.addEventListener('click', () => {
    clearModal.classList.add('open');
  });

  btnCancelClear?.addEventListener('click', () => {
    clearModal.classList.remove('open');
  });

  clearModal?.addEventListener('click', (e) => {
    if (e.target === clearModal) clearModal.classList.remove('open');
  });

  btnConfirmClear?.addEventListener('click', async () => {
    const target = clearTargetSelect.value;
    try {
      const res = await fetch('/api/database/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target })
      });
      const data = await res.json();
      if (data.success) {
        clearModal.classList.remove('open');
        fetchSummary();
        loadSensorData(1);
        loadWateringData(1);
        loadCharts();
        alert('Data berhasil dibersihkan.');
      } else {
        alert('Gagal membersihkan data: ' + data.message);
      }
    } catch (err) {
      alert('Terjadi kesalahan saat membersihkan data: ' + err.message);
    }
  });

  // ==========================================
  // WEBSOCKET SINKRONISASI REAL-TIME
  // ==========================================
  function initWebSocket() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}`;
    const ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      const label = document.getElementById('deviceStatusText');
      const dot = document.querySelector('#deviceStatusPill .status-dot');
      if (label) label.textContent = 'Gateway: Terhubung';
      if (dot) dot.classList.add('online');
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'DATABASE_CLEARED') {
          fetchSummary();
          loadCharts();
          loadSensorData(state.sensor.page);
          loadWateringData(state.watering.page);
          if (window.SmartFarmingNotify) {
            window.SmartFarmingNotify.send({
              title: 'Database Dibersihkan',
              message: `Arsip data (${msg.target || 'all'}) telah dibersihkan.`,
              type: 'warning',
              tag: 'db-cleared',
              cooldownMs: 3000
            });
          }
        } else if (msg.type === 'CONTROLS_UPDATE' || msg.type === 'DATABASE_UPDATED') {
          fetchSummary();
          loadCharts();
          if (state.activeTab === 'sensor') loadSensorData(state.sensor.page);
          else if (state.activeTab === 'watering') loadWateringData(state.watering.page);
          if (msg.type === 'DATABASE_UPDATED' && window.SmartFarmingNotify) {
            window.SmartFarmingNotify.send({
              title: 'Database Diperbarui',
              message: 'Rekaman sensor dan nilai Tsukamoto baru telah masuk ke database.',
              type: 'info',
              tag: 'db-updated',
              cooldownMs: 15000
            });
          }
        } else if (msg.type === 'SETTINGS_UPDATE') {
          if (msg.settings && msg.settings.databaseIntervalMenit) {
            dbIntervalMinutes = msg.settings.databaseIntervalMenit;
            const select = document.getElementById('dbIntervalSelect');
            if (select) select.value = String(dbIntervalMinutes);
            if (msg.nextDbLogTime) nextDbLogTime = msg.nextDbLogTime;
          }
        }
      } catch (e) {
        // ignore parse error
      }
    };

    ws.onclose = () => {
      const label = document.getElementById('deviceStatusText');
      const dot = document.querySelector('#deviceStatusPill .status-dot');
      if (label) label.textContent = 'Gateway: Terputus';
      if (dot) dot.classList.remove('online');
      setTimeout(initWebSocket, 4000);
    };
  }
  initWebSocket();

  // ==========================================
  // INITIAL DATA LOAD
  // ==========================================
  fetchDbConfig();
  fetchSummary();
  loadCharts();
  loadSensorData(1);
  loadWateringData(1);
});
