/**
 * Smart Farming IoT - Browser Notification & In-App Toast Manager
 * Handles Web Notification API permissions, native browser alerts, and green-white in-app toasts.
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'smartfarming_browser_notif';
  const ICON_SVG_URI = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#059669"/><path d="M32 12l14 15.5a19 19 0 1 1-28 0z" fill="#ffffff"/></svg>'
  );

  const lastAlertByTag = Object.create(null);

  function isSupported() {
    return typeof window !== 'undefined' && 'Notification' in window;
  }

  function isEnabledByUser() {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved !== 'false';
  }

  function setEnabledByUser(val) {
    localStorage.setItem(STORAGE_KEY, val ? 'true' : 'false');
    updateButtonUI();
  }

  function isActive() {
    return isSupported() && Notification.permission === 'granted' && isEnabledByUser();
  }

  function ensureToastContainer() {
    let container = document.getElementById('toastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toastContainer';
      container.className = 'toast-container';
      container.setAttribute('aria-live', 'polite');
      document.body.appendChild(container);
    }
    return container;
  }

  function showToast({ title, message, type = 'info', durationMs = 5500, actionText, onAction }) {
    const container = ensureToastContainer();
    const toast = document.createElement('div');
    toast.className = `toast-item toast-${type}`;

    const header = document.createElement('div');
    header.className = 'toast-header';

    const titleEl = document.createElement('strong');
    titleEl.className = 'toast-title';
    titleEl.textContent = title;

    const closeBtn = document.createElement('button');
    closeBtn.className = 'toast-close';
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Tutup notifikasi');
    closeBtn.textContent = '×';

    header.appendChild(titleEl);
    header.appendChild(closeBtn);

    const bodyEl = document.createElement('div');
    bodyEl.className = 'toast-body';
    bodyEl.textContent = message;

    toast.appendChild(header);
    toast.appendChild(bodyEl);

    if (actionText && typeof onAction === 'function') {
      const actionBtn = document.createElement('button');
      actionBtn.className = 'toast-action-btn';
      actionBtn.type = 'button';
      actionBtn.textContent = actionText;
      actionBtn.addEventListener('click', () => {
        onAction();
        removeToast();
      });
      toast.appendChild(actionBtn);
    }

    let timer = null;
    function removeToast() {
      if (timer) clearTimeout(timer);
      toast.classList.add('toast-leaving');
      setTimeout(() => toast.remove(), 220);
    }

    closeBtn.addEventListener('click', removeToast);
    container.appendChild(toast);

    while (container.children.length > 4) {
      container.firstElementChild.remove();
    }

    if (durationMs > 0) {
      timer = setTimeout(removeToast, durationMs);
    }
  }

  function updateButtonUI() {
    const btn = document.getElementById('btnNotifToggle');
    const iconOn = document.getElementById('iconNotifOn');
    const iconOff = document.getElementById('iconNotifOff');
    const badge = document.getElementById('notifStatusDot');
    if (!btn) return;

    if (!isSupported()) {
      btn.disabled = true;
      btn.title = 'Browser Anda tidak mendukung notifikasi web';
      if (iconOn) iconOn.classList.add('hidden');
      if (iconOff) iconOff.classList.remove('hidden');
      if (badge) badge.className = 'notif-badge-dot off';
      return;
    }

    const perm = Notification.permission;
    const active = isActive();

    if (active) {
      btn.classList.add('notif-active');
      btn.title = 'Notifikasi Browser Aktif (Klik untuk nonaktifkan)';
      if (iconOn) iconOn.classList.remove('hidden');
      if (iconOff) iconOff.classList.add('hidden');
      if (badge) badge.className = 'notif-badge-dot on';
    } else if (perm === 'denied') {
      btn.classList.remove('notif-active');
      btn.title = 'Notifikasi Diblokir Browser (Izinkan via ikon gembok di address bar)';
      if (iconOn) iconOn.classList.add('hidden');
      if (iconOff) iconOff.classList.remove('hidden');
      if (badge) badge.className = 'notif-badge-dot blocked';
    } else {
      btn.classList.remove('notif-active');
      btn.title = perm === 'default'
        ? 'Aktifkan Notifikasi Browser (Klik untuk memberi izin)'
        : 'Notifikasi Browser Nonaktif (Klik untuk aktifkan)';
      if (iconOn) iconOn.classList.remove('hidden');
      if (iconOff) iconOff.classList.add('hidden');
      if (badge) badge.className = 'notif-badge-dot pending';
    }
  }

  async function requestPermissionAndEnable() {
    if (!isSupported()) {
      showToast({
        title: 'Tidak Didukung',
        message: 'Browser ini belum mendukung Web Notification API.',
        type: 'warning'
      });
      return false;
    }

    if (Notification.permission === 'denied') {
      showToast({
        title: 'Izin Notifikasi Diblokir',
        message: 'Aktifkan izin notifikasi melalui ikon pengaturan/gembok di samping URL browser Anda.',
        type: 'danger',
        durationMs: 7000
      });
      updateButtonUI();
      return false;
    }

    if (Notification.permission === 'default') {
      const result = await Notification.requestPermission();
      if (result === 'granted') {
        setEnabledByUser(true);
        send({
          title: 'Notifikasi Smart Farming Aktif',
          message: 'Browser akan memberi tahu kondisi kritis sensor, status pompa, dan pembaruan sistem.',
          type: 'success',
          tag: 'notif-enabled',
          cooldownMs: 0,
          showInApp: true
        });
        return true;
      }
      updateButtonUI();
      showToast({
        title: 'Izin Belum Diberikan',
        message: 'Notifikasi browser belum diaktifkan. Peringatan tetap tampil di dalam halaman.',
        type: 'warning'
      });
      return false;
    }

    setEnabledByUser(true);
    send({
      title: 'Notifikasi Browser Diaktifkan',
      message: 'Pemantauan notifikasi browser aktif kembali.',
      type: 'success',
      tag: 'notif-enabled',
      cooldownMs: 0,
      showInApp: true
    });
    return true;
  }

  function send({ title, message, type = 'info', tag = 'general', cooldownMs = 60000, showInApp = true }) {
    const now = Date.now();
    if (cooldownMs > 0 && lastAlertByTag[tag] && now - lastAlertByTag[tag] < cooldownMs) {
      return false;
    }
    lastAlertByTag[tag] = now;

    if (showInApp) {
      showToast({ title, message, type });
    }

    if (isActive()) {
      try {
        const notif = new Notification(title, {
          body: message,
          tag,
          icon: ICON_SVG_URI,
          renotify: cooldownMs === 0
        });
        notif.onclick = () => {
          window.focus();
          notif.close();
        };
      } catch (err) {
        console.warn('Gagal mengirim notifikasi browser:', err);
      }
    }
    return true;
  }

  function init() {
    const btn = document.getElementById('btnNotifToggle');
    if (btn) {
      btn.addEventListener('click', async () => {
        if (isActive()) {
          setEnabledByUser(false);
          showToast({
            title: 'Notifikasi Browser Dijeda',
            message: 'Notifikasi desktop/browser dimatikan sementara. Klik ikon lonceng lagi untuk mengaktifkan.',
            type: 'info'
          });
        } else {
          await requestPermissionAndEnable();
        }
      });
    }

    updateButtonUI();

    if (isSupported() && Notification.permission === 'default') {
      setTimeout(() => {
        if (Notification.permission === 'default') {
          showToast({
            title: 'Aktifkan Notifikasi Browser',
            message: 'Dapatkan peringatan otomatis saat tanah kering, suhu panas, atau pompa menyala meski tab tidak dibuka.',
            type: 'info',
            durationMs: 10000,
            actionText: 'Izinkan Notifikasi',
            onAction: () => {
              requestPermissionAndEnable();
            }
          });
        }
      }, 1500);
    }
  }

  window.SmartFarmingNotify = {
    init,
    send,
    showToast,
    requestPermissionAndEnable,
    isActive
  };

  document.addEventListener('DOMContentLoaded', init);
})();
