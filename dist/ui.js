/* ==========================================================================
   Speedometer — UI Controller, Gauge, Live Chart, Diagnostics & History
   ========================================================================== */

(() => {
  'use strict';

  const STORAGE_HISTORY_KEY = 'vp_speedtest_history_v1';
  const STORAGE_SETTINGS_KEY = 'vp_speedtest_settings_v1';
  const STORAGE_THEME_KEY = 'vp_speedtest_theme_v1';

  // Non-linear scale anchors (in Mbps) mapped evenly across the 240° arc
  const GAUGE_SCALE_MBPS = [0, 5, 10, 25, 50, 100, 250, 500, 1000];
  const GAUGE_CX = 160;
  const GAUGE_CY = 156;
  const GAUGE_R = 114;
  const START_DEG = 150;
  const SWEEP_DEG = 240;

  const $ = (id) => document.getElementById(id);

  const els = {
    statusPill: $('status-pill'),
    statusText: $('status-text'),
    serverLabel: $('server-label'),
    ipLabel: $('ip-label'),
    gaugeWrap: $('gauge-wrap'),
    gaugeTrack: $('gauge-track'),
    gaugeArc: $('gauge-arc'),
    gaugeTicks: $('gauge-ticks'),
    gaugeNeedle: $('gauge-needle'),
    phaseLabel: $('phase-label'),
    speedValue: $('speed-value'),
    speedUnit: $('speed-unit'),
    overallProgress: $('overall-progress'),

    btnStart: $('btn-start'),
    btnStartLabel: $('btn-start-label'),
    btnStop: $('btn-stop'),
    btnCopySummary: $('btn-copy-summary'),
    btnSettings: $('btn-settings'),
    btnTheme: $('btn-theme'),
    btnRefreshMeta: $('btn-refresh-meta'),
    btnExportCsv: $('btn-export-csv'),
    btnClearHistory: $('btn-clear-history'),

    cardPing: $('card-ping'),
    cardJitter: $('card-jitter'),
    cardDownload: $('card-download'),
    cardUpload: $('card-upload'),

    valPing: $('val-ping'),
    valJitter: $('val-jitter'),
    valDownload: $('val-download'),
    valUpload: $('val-upload'),

    badgePing: $('badge-ping'),
    badgeJitter: $('badge-jitter'),
    badgeDownload: $('badge-download'),
    badgeUpload: $('badge-upload'),

    subPing: $('sub-ping'),
    subJitter: $('sub-jitter'),
    subDownload: $('sub-download'),
    subUpload: $('sub-upload'),

    chartCanvas: $('throughput-chart'),
    chartEmpty: $('chart-empty'),

    bufferbloatGrade: $('bufferbloat-grade'),
    suitStreaming: $('suit-streaming'),
    suitGaming: $('suit-gaming'),
    suitCalls: $('suit-calls'),
    suitBackups: $('suit-backups'),

    diagIp: $('diag-ip'),
    diagPop: $('diag-pop'),
    diagAsn: $('diag-asn'),
    diagLoss: $('diag-loss'),
    diagBytes: $('diag-bytes'),
    diagBrowserNet: $('diag-browser-net'),

    historyTbody: $('history-tbody'),
    footerTarget: $('footer-target'),

    settingsDialog: $('settings-dialog'),
    settingsForm: $('settings-form'),
    btnCloseSettings: $('btn-close-settings'),
    selectEndpoint: $('select-endpoint'),
    selectDuration: $('select-duration'),
    selectStreams: $('select-streams'),

    toast: $('toast'),
  };

  const state = {
    unit: 'Mbps',
    settings: loadSettings(),
    history: loadHistory(),
    currentResult: null,
    liveDownloadMbps: null,
    liveUploadMbps: null,
    livePingMs: null,
    liveJitterMs: null,
    chartSeries: {
      download: [],
      upload: [],
    },
    arcTotalLength: 0,
    toastTimer: null,
  };

  const engine = new window.SpeedTestEngine();

  // --------------------------------------------------------------------------
  // Persistence helpers
  // --------------------------------------------------------------------------
  function loadSettings() {
    const isLocalHost =
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1' ||
      window.location.protocol === 'file:';
    try {
      const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          mode: parsed.mode === 'local' && isLocalHost ? 'local' : 'cloudflare',
          durationMs: [6000, 10000, 15000].includes(Number(parsed.durationMs))
            ? Number(parsed.durationMs)
            : 10000,
          streams: [2, 4, 6].includes(Number(parsed.streams)) ? Number(parsed.streams) : 4,
        };
      }
    } catch (_) {}
    return { mode: 'cloudflare', durationMs: 10000, streams: 4 };
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(state.settings));
    } catch (_) {}
  }

  function loadHistory() {
    try {
      const raw = localStorage.getItem(STORAGE_HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveHistory() {
    try {
      localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(state.history.slice(0, 50)));
    } catch (_) {}
  }

  // --------------------------------------------------------------------------
  // Theme initialization
  // --------------------------------------------------------------------------
  function initTheme() {
    let theme = 'dark';
    try {
      const saved = localStorage.getItem(STORAGE_THEME_KEY);
      if (saved === 'light' || saved === 'dark') {
        theme = saved;
      } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
        theme = 'light';
      }
    } catch (_) {}
    applyTheme(theme);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'light' ? '#f1f5f9' : '#070b14');
    }
    try {
      localStorage.setItem(STORAGE_THEME_KEY, theme);
    } catch (_) {}
    drawChart();
  }

  // --------------------------------------------------------------------------
  // Unit Formatting
  // --------------------------------------------------------------------------
  function convertSpeed(mbps, unit = state.unit) {
    if (mbps == null || !Number.isFinite(mbps)) return 0;
    if (unit === 'MB/s') return mbps / 8;
    if (unit === 'Gbps') return mbps / 1000;
    return mbps;
  }

  function formatSpeedNumber(mbps, unit = state.unit) {
    const val = convertSpeed(mbps, unit);
    if (unit === 'Gbps') return val.toFixed(val >= 1 ? 2 : 3);
    if (val >= 100) return val.toFixed(1);
    if (val >= 10) return val.toFixed(1);
    return val.toFixed(2);
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 MB';
    const mb = bytes / (1024 * 1024);
    if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
    return `${mb.toFixed(1)} MB`;
  }

  // --------------------------------------------------------------------------
  // SVG Gauge Geometry & Updates
  // --------------------------------------------------------------------------
  function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = (angleDeg * Math.PI) / 180;
    return {
      x: cx + r * Math.cos(rad),
      y: cy + r * Math.sin(rad),
    };
  }

  function describeArc(cx, cy, r, startDeg, endDeg) {
    const start = polarToCartesian(cx, cy, r, startDeg);
    const end = polarToCartesian(cx, cy, r, endDeg);
    const largeArcFlag = endDeg - startDeg <= 180 ? '0' : '1';
    return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArcFlag} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
  }

  function mbpsToFraction(mbps) {
    if (!mbps || mbps <= 0) return 0;
    const maxScale = GAUGE_SCALE_MBPS[GAUGE_SCALE_MBPS.length - 1];
    if (mbps >= maxScale) return 1;

    const segs = GAUGE_SCALE_MBPS.length - 1;
    for (let i = 0; i < segs; i++) {
      const low = GAUGE_SCALE_MBPS[i];
      const high = GAUGE_SCALE_MBPS[i + 1];
      if (mbps >= low && mbps <= high) {
        const localFrac = (mbps - low) / (high - low);
        return (i + localFrac) / segs;
      }
    }
    return 0;
  }

  function initGauge() {
    const pathD = describeArc(GAUGE_CX, GAUGE_CY, GAUGE_R, START_DEG, START_DEG + SWEEP_DEG);
    els.gaugeTrack.setAttribute('d', pathD);
    els.gaugeArc.setAttribute('d', pathD);

    const totalLen = els.gaugeArc.getTotalLength();
    state.arcTotalLength = totalLen;
    els.gaugeArc.style.strokeDasharray = `${totalLen}`;
    els.gaugeArc.style.strokeDashoffset = `${totalLen}`;

    renderGaugeTicks();
    setGaugeValue(0, 'Mbps');
  }

  function renderGaugeTicks() {
    const svgNS = 'http://www.w3.org/2000/svg';
    els.gaugeTicks.innerHTML = '';
    const segs = GAUGE_SCALE_MBPS.length - 1;

    GAUGE_SCALE_MBPS.forEach((mbpsVal, idx) => {
      const frac = idx / segs;
      const deg = START_DEG + frac * SWEEP_DEG;
      const pInner = polarToCartesian(GAUGE_CX, GAUGE_CY, GAUGE_R - 14, deg);
      const pOuter = polarToCartesian(GAUGE_CX, GAUGE_CY, GAUGE_R - 7, deg);
      const pText = polarToCartesian(GAUGE_CX, GAUGE_CY, GAUGE_R - 27, deg);

      const line = document.createElementNS(svgNS, 'line');
      line.setAttribute('x1', pInner.x.toFixed(1));
      line.setAttribute('y1', pInner.y.toFixed(1));
      line.setAttribute('x2', pOuter.x.toFixed(1));
      line.setAttribute('y2', pOuter.y.toFixed(1));
      els.gaugeTicks.appendChild(line);

      const text = document.createElementNS(svgNS, 'text');
      text.setAttribute('x', pText.x.toFixed(1));
      text.setAttribute('y', pText.y.toFixed(1));
      const labelNum = convertSpeed(mbpsVal);
      if (state.unit === 'Gbps') {
        text.textContent = mbpsVal === 0 ? '0' : labelNum >= 1 ? `${labelNum}` : labelNum.toFixed(2);
      } else if (state.unit === 'MB/s') {
        text.textContent = mbpsVal === 0 ? '0' : labelNum >= 10 ? Math.round(labelNum) : labelNum.toFixed(1);
      } else {
        text.textContent = mbpsVal === 1000 ? '1G' : String(mbpsVal);
      }
      els.gaugeTicks.appendChild(text);
    });
  }

  function setGaugeValue(mbps, displayUnit = state.unit, overrideNumberText = null) {
    const frac = Math.max(0, Math.min(1, mbpsToFraction(mbps)));
    const offset = state.arcTotalLength * (1 - frac);
    els.gaugeArc.style.strokeDashoffset = `${offset.toFixed(2)}`;

    // Needle points straight up (0deg rotation) at 50% (top = 270deg).
    // At START_DEG (150deg), needle rotation is -120deg; at 390deg, +120deg.
    const needleRot = -120 + frac * SWEEP_DEG;
    els.gaugeNeedle.setAttribute('transform', `rotate(${needleRot.toFixed(2)} ${GAUGE_CX} ${GAUGE_CY})`);

    els.speedValue.textContent =
      overrideNumberText !== null ? overrideNumberText : formatSpeedNumber(mbps, displayUnit);
    els.speedUnit.textContent = displayUnit;
  }

  // --------------------------------------------------------------------------
  // Live Throughput Chart (Canvas)
  // --------------------------------------------------------------------------
  function drawChart() {
    const canvas = els.chartCanvas;
    if (!canvas) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(rect.width * dpr);
    canvas.height = Math.floor(rect.height * dpr);

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = rect.width;
    const h = rect.height;
    ctx.clearRect(0, 0, w, h);

    const dl = state.chartSeries.download;
    const ul = state.chartSeries.upload;
    const hasData = dl.length > 0 || ul.length > 0;
    els.chartEmpty.hidden = hasData;

    if (!hasData) return;

    const styles = getComputedStyle(document.documentElement);
    const colGrid = styles.getPropertyValue('--border-color').trim() || 'rgba(148,163,184,0.2)';
    const colMuted = styles.getPropertyValue('--text-muted').trim() || '#64748b';
    const colDl = styles.getPropertyValue('--accent-download').trim() || '#22d3ee';
    const colUl = styles.getPropertyValue('--accent-upload').trim() || '#10b981';

    const maxMbps = Math.max(
      10,
      ...dl.map((p) => p.mbps),
      ...ul.map((p) => p.mbps)
    ) * 1.15;

    const padL = 42;
    const padR = 10;
    const padT = 10;
    const padB = 18;
    const plotW = Math.max(20, w - padL - padR);
    const plotH = Math.max(20, h - padT - padB);

    // Horizontal grid lines
    ctx.strokeStyle = colGrid;
    ctx.lineWidth = 1;
    ctx.font = '600 10px system-ui, sans-serif';
    ctx.fillStyle = colMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let i = 0; i <= 2; i++) {
      const frac = i / 2;
      const y = padT + plotH - frac * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();

      const labelVal = convertSpeed(maxMbps * frac);
      const txt = labelVal >= 100 ? Math.round(labelVal) : labelVal.toFixed(labelVal < 10 ? 1 : 0);
      ctx.fillText(String(txt), padL - 6, y);
    }

    const plotSeries = (points, strokeColor) => {
      if (points.length < 2) return;
      const maxT = Math.max(state.settings.durationMs, points[points.length - 1].t, 1000);

      ctx.save();
      ctx.beginPath();
      points.forEach((pt, idx) => {
        const x = padL + Math.min(1, pt.t / maxT) * plotW;
        const y = padT + plotH - Math.min(1, pt.mbps / maxMbps) * plotH;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });

      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 2.2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();

      // Subtle area fill
      const lastPt = points[points.length - 1];
      const firstX = padL + Math.min(1, points[0].t / maxT) * plotW;
      const lastX = padL + Math.min(1, lastPt.t / maxT) * plotW;
      ctx.lineTo(lastX, padT + plotH);
      ctx.lineTo(firstX, padT + plotH);
      ctx.closePath();
      ctx.globalAlpha = 0.14;
      ctx.fillStyle = strokeColor;
      ctx.fill();
      ctx.restore();
    };

    plotSeries(dl, colDl);
    plotSeries(ul, colUl);
  }

  // --------------------------------------------------------------------------
  // Ratings, Diagnostics & Badges
  // --------------------------------------------------------------------------
  function setBadge(el, text, level) {
    el.textContent = text;
    el.className = 'metric-badge';
    if (level) el.classList.add(level);
  }

  function evaluateMetrics({ pingMs, jitterMs, downloadMbps, uploadMbps, downloadLoadedPingMs, uploadLoadedPingMs }) {
    if (pingMs != null) {
      if (pingMs < 25) setBadge(els.badgePing, 'Excellent', 'good');
      else if (pingMs < 60) setBadge(els.badgePing, 'Good', 'good');
      else if (pingMs < 110) setBadge(els.badgePing, 'Fair', 'ok');
      else setBadge(els.badgePing, 'High', 'poor');
    }

    if (jitterMs != null) {
      if (jitterMs < 5) setBadge(els.badgeJitter, 'Stable', 'good');
      else if (jitterMs < 15) setBadge(els.badgeJitter, 'Moderate', 'ok');
      else setBadge(els.badgeJitter, 'Unstable', 'poor');
    }

    if (downloadMbps != null) {
      if (downloadMbps >= 100) setBadge(els.badgeDownload, 'Fast', 'good');
      else if (downloadMbps >= 25) setBadge(els.badgeDownload, 'Good', 'good');
      else if (downloadMbps >= 10) setBadge(els.badgeDownload, 'Moderate', 'ok');
      else setBadge(els.badgeDownload, 'Slow', 'poor');
    }

    if (uploadMbps != null) {
      if (uploadMbps >= 50) setBadge(els.badgeUpload, 'Fast', 'good');
      else if (uploadMbps >= 15) setBadge(els.badgeUpload, 'Good', 'good');
      else if (uploadMbps >= 5) setBadge(els.badgeUpload, 'Moderate', 'ok');
      else setBadge(els.badgeUpload, 'Slow', 'poor');
    }

    // Bufferbloat / Loaded Latency grade
    if (pingMs != null && (downloadLoadedPingMs != null || uploadLoadedPingMs != null)) {
      const worstLoaded = Math.max(downloadLoadedPingMs || pingMs, uploadLoadedPingMs || pingMs);
      const bloatDelta = Math.max(0, worstLoaded - pingMs);
      let grade = 'A+';
      if (bloatDelta > 200) grade = 'D';
      else if (bloatDelta > 90) grade = 'C';
      else if (bloatDelta > 40) grade = 'B';
      else if (bloatDelta > 15) grade = 'A';
      els.bufferbloatGrade.textContent = `Latency Grade: ${grade} (+${Math.round(bloatDelta)} ms under load)`;
    }

    // Activity suitability
    if (downloadMbps != null) {
      setSuit(els.suitStreaming, downloadMbps >= 25 ? 'Ready' : downloadMbps >= 10 ? '1080p Only' : 'Limited',
        downloadMbps >= 25 ? 'pass' : downloadMbps >= 10 ? 'warn' : 'fail');
    }
    if (pingMs != null && jitterMs != null) {
      const gameOk = pingMs < 45 && jitterMs < 10;
      const gameWarn = pingMs < 85 && jitterMs < 25;
      setSuit(els.suitGaming, gameOk ? 'Optimal' : gameWarn ? 'Playable' : 'High Lag',
        gameOk ? 'pass' : gameWarn ? 'warn' : 'fail');
    }
    if (downloadMbps != null && uploadMbps != null) {
      const callsOk = downloadMbps >= 10 && uploadMbps >= 5;
      const callsWarn = downloadMbps >= 3 && uploadMbps >= 1.5;
      setSuit(els.suitCalls, callsOk ? 'Smooth HD' : callsWarn ? 'Standard' : 'Choppy',
        callsOk ? 'pass' : callsWarn ? 'warn' : 'fail');

      setSuit(els.suitBackups, uploadMbps >= 50 ? 'Very Fast' : uploadMbps >= 15 ? 'Adequate' : 'Slow',
        uploadMbps >= 50 ? 'pass' : uploadMbps >= 15 ? 'warn' : 'fail');
    }
  }

  function setSuit(el, text, cls) {
    el.textContent = text;
    el.className = `suit-status ${cls}`;
  }

  function updateBrowserNetworkHint() {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (!conn) {
      els.diagBrowserNet.textContent = 'Not exposed by browser';
      return;
    }
    const parts = [];
    if (conn.effectiveType) parts.push(conn.effectiveType.toUpperCase());
    if (typeof conn.downlink === 'number') parts.push(`~${conn.downlink} Mbps est.`);
    if (typeof conn.rtt === 'number') parts.push(`${conn.rtt} ms rtt`);
    els.diagBrowserNet.textContent = parts.length ? parts.join(' · ') : 'Supported';
  }

  // --------------------------------------------------------------------------
  // Metadata Refresh
  // --------------------------------------------------------------------------
  async function refreshMetadata() {
    els.serverLabel.textContent = 'Detecting server…';
    els.footerTarget.textContent =
      state.settings.mode === 'local' ? 'Local Server (/api/*)' : 'Cloudflare Global Edge';

    try {
      const meta = await engine.fetchMetadata(state.settings.mode);
      applyMetaUI(meta);
    } catch (err) {
      els.serverLabel.textContent =
        state.settings.mode === 'local' ? 'Local Server Offline' : 'Edge Unreachable';
      els.ipLabel.textContent = '—';
      els.diagIp.textContent = '—';
      els.diagPop.textContent = err.message || 'Check connection';
      els.diagAsn.textContent = '—';
    }
  }

  function applyMetaUI(meta) {
    els.serverLabel.textContent = meta.serverLabel;
    els.ipLabel.textContent = meta.ip;
    els.diagIp.textContent = meta.ip;
    els.diagPop.textContent = meta.serverLabel;
    els.diagAsn.textContent = meta.asn;
  }

  // --------------------------------------------------------------------------
  // Running a Speed Test
  // --------------------------------------------------------------------------
  function resetForNewTest() {
    state.currentResult = null;
    state.liveDownloadMbps = null;
    state.liveUploadMbps = null;
    state.livePingMs = null;
    state.liveJitterMs = null;
    state.chartSeries.download = [];
    state.chartSeries.upload = [];
    drawChart();

    els.valPing.textContent = '—';
    els.valJitter.textContent = '—';
    els.valDownload.textContent = '—';
    els.valUpload.textContent = '—';

    setBadge(els.badgePing, '—', '');
    setBadge(els.badgeJitter, '—', '');
    setBadge(els.badgeDownload, '—', '');
    setBadge(els.badgeUpload, '—', '');

    els.subPing.textContent = 'Unloaded idle RTT';
    els.subJitter.textContent = 'Latency variance';
    els.subDownload.textContent = 'Loaded ping: —';
    els.subUpload.textContent = 'Loaded ping: —';

    els.diagLoss.textContent = '—';
    els.diagBytes.textContent = '0 MB';
    els.bufferbloatGrade.textContent = 'Latency Grade: —';

    [els.suitStreaming, els.suitGaming, els.suitCalls, els.suitBackups].forEach((el) => {
      el.textContent = 'Testing…';
      el.className = 'suit-status';
    });

    els.btnCopySummary.hidden = true;
    els.overallProgress.style.width = '2%';
    setGaugeValue(0, state.unit);
  }

  function setPhaseUI(phase, text) {
    els.statusPill.setAttribute('data-phase', phase);
    els.gaugeWrap.setAttribute('data-phase', phase);
    els.statusText.textContent = text;

    els.cardPing.classList.toggle('is-active', phase === 'ping');
    els.cardJitter.classList.toggle('is-active', phase === 'ping');
    els.cardDownload.classList.toggle('is-active', phase === 'download');
    els.cardUpload.classList.toggle('is-active', phase === 'upload');

    const phaseTitles = {
      idle: 'READY',
      ping: 'PING',
      download: 'DOWNLOAD',
      upload: 'UPLOAD',
      done: 'COMPLETE',
      error: 'ERROR',
    };
    els.phaseLabel.textContent = phaseTitles[phase] || 'TESTING';
  }

  async function startTest() {
    if (engine.running) return;
    resetForNewTest();

    els.btnStart.disabled = true;
    els.btnStartLabel.textContent = 'Testing…';
    els.btnStop.hidden = false;

    try {
      const result = await engine.run(
        {
          mode: state.settings.mode,
          durationMs: state.settings.durationMs,
          streams: state.settings.streams,
        },
        {
          onMeta: (meta) => applyMetaUI(meta),
          onPhase: ({ phase, progress, message }) => {
            setPhaseUI(phase, message);
            els.overallProgress.style.width = `${Math.round(progress * 100)}%`;
          },
          onProgress: ({ progress }) => {
            els.overallProgress.style.width = `${Math.round(progress * 100)}%`;
          },
          onPingSample: ({ pingMs, jitterMs }) => {
            state.livePingMs = pingMs;
            state.liveJitterMs = jitterMs;
            els.valPing.textContent = pingMs.toFixed(1);
            els.valJitter.textContent = jitterMs.toFixed(1);
            setGaugeValue(0, 'ms', pingMs.toFixed(1));
          },
          onPingComplete: ({ pingMs, minPingMs, jitterMs, packetLossPct, received, sent }) => {
            state.livePingMs = pingMs;
            state.liveJitterMs = jitterMs;
            els.valPing.textContent = pingMs.toFixed(1);
            els.valJitter.textContent = jitterMs.toFixed(1);
            els.subPing.textContent = `Min ${minPingMs.toFixed(1)} ms`;
            els.diagLoss.textContent = `${packetLossPct.toFixed(1)}% (${received}/${sent})`;
            evaluateMetrics({ pingMs, jitterMs });
          },
          onDownloadSample: ({ elapsedMs, mbps, loadedPingMs, progress }) => {
            state.liveDownloadMbps = mbps;
            els.valDownload.textContent = formatSpeedNumber(mbps);
            setGaugeValue(mbps, state.unit);
            els.overallProgress.style.width = `${Math.round(progress * 100)}%`;
            if (loadedPingMs != null) {
              els.subDownload.textContent = `Loaded ping: ${loadedPingMs.toFixed(0)} ms`;
            }
            els.diagBytes.textContent = formatBytes(engine.totalBytesTransferred);

            state.chartSeries.download.push({ t: elapsedMs, mbps });
            drawChart();
          },
          onDownloadComplete: ({ mbps, loadedPingMs }) => {
            state.liveDownloadMbps = mbps;
            els.valDownload.textContent = formatSpeedNumber(mbps);
            if (loadedPingMs != null) {
              els.subDownload.textContent = `Loaded ping: ${loadedPingMs.toFixed(0)} ms`;
            }
            evaluateMetrics({
              pingMs: state.livePingMs,
              jitterMs: state.liveJitterMs,
              downloadMbps: mbps,
              downloadLoadedPingMs: loadedPingMs,
            });
          },
          onUploadSample: ({ elapsedMs, mbps, loadedPingMs, progress }) => {
            state.liveUploadMbps = mbps;
            els.valUpload.textContent = formatSpeedNumber(mbps);
            setGaugeValue(mbps, state.unit);
            els.overallProgress.style.width = `${Math.round(progress * 100)}%`;
            if (loadedPingMs != null) {
              els.subUpload.textContent = `Loaded ping: ${loadedPingMs.toFixed(0)} ms`;
            }
            els.diagBytes.textContent = formatBytes(engine.totalBytesTransferred);

            state.chartSeries.upload.push({ t: elapsedMs, mbps });
            drawChart();
          },
          onUploadComplete: ({ mbps, loadedPingMs }) => {
            state.liveUploadMbps = mbps;
            els.valUpload.textContent = formatSpeedNumber(mbps);
            if (loadedPingMs != null) {
              els.subUpload.textContent = `Loaded ping: ${loadedPingMs.toFixed(0)} ms`;
            }
          },
        }
      );

      state.currentResult = result;
      setGaugeValue(result.downloadMbps, state.unit);
      els.diagBytes.textContent = formatBytes(result.totalBytes);
      evaluateMetrics(result);

      state.history.unshift(result);
      if (state.history.length > 50) state.history.length = 50;
      saveHistory();
      renderHistory();

      els.btnCopySummary.hidden = false;
      els.btnStartLabel.textContent = 'Run Again';
    } catch (err) {
      if (err && err.name === 'AbortError') {
        setPhaseUI('idle', 'Test stopped');
        setGaugeValue(0, state.unit);
        els.overallProgress.style.width = '0%';
      } else {
        setPhaseUI('error', err.message || 'Speed test failed');
        showToast(err.message || 'Speed test failed');
      }
      els.btnStartLabel.textContent = 'Start Speed Test';
    } finally {
      els.btnStart.disabled = false;
      els.btnStop.hidden = true;
    }
  }

  // --------------------------------------------------------------------------
  // History Table & Exports
  // --------------------------------------------------------------------------
  function renderHistory() {
    const tbody = els.historyTbody;
    const hasRows = state.history.length > 0;
    els.btnExportCsv.disabled = !hasRows;
    els.btnClearHistory.disabled = !hasRows;

    if (!hasRows) {
      tbody.innerHTML =
        '<tr class="empty-row"><td colspan="8">No tests recorded yet. Run a speed test above to save your baseline.</td></tr>';
      return;
    }

    tbody.innerHTML = '';
    state.history.forEach((item, index) => {
      const tr = document.createElement('tr');
      const dt = new Date(item.timestamp);
      const dateStr = dt.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
      const loadedPing = Math.max(
        item.downloadLoadedPingMs || 0,
        item.uploadLoadedPingMs || 0
      );

      tr.innerHTML = `
        <td>${escapeHtml(dateStr)}</td>
        <td>${escapeHtml(item.server || 'Cloudflare')}</td>
        <td class="num">${item.pingMs.toFixed(1)} ms</td>
        <td class="num">${item.jitterMs.toFixed(1)} ms</td>
        <td class="num"><strong>${formatSpeedNumber(item.downloadMbps)}</strong> ${state.unit}</td>
        <td class="num"><strong>${formatSpeedNumber(item.uploadMbps)}</strong> ${state.unit}</td>
        <td class="num">${loadedPing > 0 ? `${Math.round(loadedPing)} ms` : '—'}</td>
        <td><button type="button" class="row-del-btn" data-index="${index}" aria-label="Delete test entry" title="Delete entry">✕</button></td>
      `;
      tbody.appendChild(tr);
    });
  }

  function escapeHtml(str) {
    return String(str)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function exportCsv() {
    if (!state.history.length) return;
    const headers = [
      'Timestamp',
      'Server',
      'IP',
      'Ping_ms',
      'Jitter_ms',
      'Download_Mbps',
      'Upload_Mbps',
      'Loaded_Download_Ping_ms',
      'Loaded_Upload_Ping_ms',
      'Packet_Loss_Pct',
    ];
    const rows = state.history.map((r) => [
      new Date(r.timestamp).toISOString(),
      `"${String(r.server || '').replaceAll('"', '""')}"`,
      `"${String(r.ip || '')}"`,
      r.pingMs.toFixed(2),
      r.jitterMs.toFixed(2),
      r.downloadMbps.toFixed(2),
      r.uploadMbps.toFixed(2),
      r.downloadLoadedPingMs != null ? r.downloadLoadedPingMs.toFixed(1) : '',
      r.uploadLoadedPingMs != null ? r.uploadLoadedPingMs.toFixed(1) : '',
      r.packetLossPct != null ? r.packetLossPct.toFixed(1) : '0',
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `speedtest-history-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported CSV history');
  }

  async function copySummary() {
    const r = state.currentResult;
    if (!r) return;
    const summary = [
      `Speedometer Speed Test (${new Date(r.timestamp).toLocaleString()})`,
      `Server: ${r.server}`,
      `Download: ${formatSpeedNumber(r.downloadMbps)} ${state.unit}`,
      `Upload: ${formatSpeedNumber(r.uploadMbps)} ${state.unit}`,
      `Ping: ${r.pingMs.toFixed(1)} ms | Jitter: ${r.jitterMs.toFixed(1)} ms`,
    ].join('\n');

    try {
      await navigator.clipboard.writeText(summary);
      showToast('Result summary copied to clipboard');
    } catch (_) {
      showToast('Clipboard permission unavailable');
    }
  }

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 2800);
  }

  // --------------------------------------------------------------------------
  // Unit Switching
  // --------------------------------------------------------------------------
  function setUnit(newUnit) {
    state.unit = newUnit;
    document.querySelectorAll('.seg-btn[data-unit]').forEach((btn) => {
      const active = btn.dataset.unit === newUnit;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    document.querySelectorAll('.unit-dynamic').forEach((el) => {
      el.textContent = newUnit;
    });

    renderGaugeTicks();
    if (state.liveDownloadMbps != null) {
      els.valDownload.textContent = formatSpeedNumber(state.liveDownloadMbps);
    }
    if (state.liveUploadMbps != null) {
      els.valUpload.textContent = formatSpeedNumber(state.liveUploadMbps);
    }
    if (state.currentResult) {
      setGaugeValue(state.currentResult.downloadMbps, newUnit);
    } else if (!engine.running) {
      setGaugeValue(0, newUnit);
    }
    drawChart();
    renderHistory();
  }

  // --------------------------------------------------------------------------
  // Event Wiring
  // --------------------------------------------------------------------------
  function bindEvents() {
    els.btnStart.addEventListener('click', startTest);
    els.btnStop.addEventListener('click', () => engine.abort());
    els.btnCopySummary.addEventListener('click', copySummary);
    els.btnRefreshMeta.addEventListener('click', refreshMetadata);
    els.btnExportCsv.addEventListener('click', exportCsv);

    els.btnClearHistory.addEventListener('click', () => {
      state.history = [];
      saveHistory();
      renderHistory();
      showToast('History cleared');
    });

    els.historyTbody.addEventListener('click', (e) => {
      const btn = e.target.closest('.row-del-btn');
      if (!btn) return;
      const idx = Number(btn.dataset.index);
      if (Number.isInteger(idx) && idx >= 0 && idx < state.history.length) {
        state.history.splice(idx, 1);
        saveHistory();
        renderHistory();
      }
    });

    document.querySelectorAll('.seg-btn[data-unit]').forEach((btn) => {
      btn.addEventListener('click', () => setUnit(btn.dataset.unit));
    });

    els.btnTheme.addEventListener('click', () => {
      const curr = document.documentElement.getAttribute('data-theme');
      applyTheme(curr === 'light' ? 'dark' : 'light');
    });

    // Settings dialog
    const isLocalHost =
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1';
    const localOption = els.selectEndpoint.querySelector('option[value="local"]');
    if (localOption && !isLocalHost) {
      localOption.hidden = true;
      localOption.disabled = true;
    }

    els.btnSettings.addEventListener('click', () => {
      els.selectEndpoint.value = state.settings.mode;
      els.selectDuration.value = String(state.settings.durationMs);
      els.selectStreams.value = String(state.settings.streams);
      els.settingsDialog.showModal();
    });

    els.btnCloseSettings.addEventListener('click', () => els.settingsDialog.close());

    // Backdrop click to dismiss modal
    els.settingsDialog.addEventListener('click', (e) => {
      if (e.target === els.settingsDialog) {
        els.settingsDialog.close();
      }
    });

    els.settingsForm.addEventListener('submit', () => {
      state.settings = {
        mode: els.selectEndpoint.value === 'local' ? 'local' : 'cloudflare',
        durationMs: Number(els.selectDuration.value) || 10000,
        streams: Number(els.selectStreams.value) || 4,
      };
      saveSettings();
      refreshMetadata();
      showToast('Settings saved');
    });

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => drawChart());
      ro.observe(els.chartCanvas.parentElement);
    } else {
      window.addEventListener('resize', drawChart);
    }
  }

  // --------------------------------------------------------------------------
  // Boot
  // --------------------------------------------------------------------------
  initTheme();
  initGauge();
  bindEvents();
  renderHistory();
  updateBrowserNetworkHint();
  refreshMetadata();
})();
