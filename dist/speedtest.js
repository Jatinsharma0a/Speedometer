/* ==========================================================================
   Speedometer — Real-Time HTTP Speed Test Engine
   Measures Ping, Jitter, Loaded Latency, Download Mbps, and Upload Mbps
   using Cloudflare Global Edge (CORS) or an optional Local Server (/api/*).
   ========================================================================== */

(() => {
  'use strict';

  const ENDPOINTS = {
    cloudflare: {
      id: 'cloudflare',
      name: 'Cloudflare Global Edge',
      pingUrl: () => `https://speed.cloudflare.com/__down?bytes=0&r=${randId()}`,
      downloadUrl: (bytes, measId) =>
        `https://speed.cloudflare.com/__down?bytes=${bytes}&measId=${measId}&r=${randId()}`,
      uploadUrl: (measId) =>
        `https://speed.cloudflare.com/__up?measId=${measId}&r=${randId()}`,
    },
    local: {
      id: 'local',
      name: 'Local Server',
      pingUrl: () => `/api/ping?r=${randId()}`,
      downloadUrl: (bytes) => `/api/download?bytes=${bytes}&r=${randId()}`,
      uploadUrl: () => `/api/upload?r=${randId()}`,
    },
  };

  function randId() {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  }

  function median(values) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0
      ? (sorted[mid - 1] + sorted[mid]) / 2
      : sorted[mid];
  }

  function mean(values) {
    if (!values.length) return 0;
    return values.reduce((acc, v) => acc + v, 0) / values.length;
  }

  /**
   * Generates an incompressible random Blob of `sizeBytes` using 64KB
   * crypto.getRandomValues blocks repeated with slight byte offsets.
   */
  function createRandomPayload(sizeBytes) {
    const block = new Uint8Array(65536);
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      window.crypto.getRandomValues(block);
    } else {
      for (let i = 0; i < block.length; i++) {
        block[i] = (i * 131 + 17) & 0xff;
      }
    }

    const buffer = new Uint8Array(sizeBytes);
    let offset = 0;
    let seed = 0;
    while (offset < sizeBytes) {
      const len = Math.min(block.length, sizeBytes - offset);
      buffer.set(block.subarray(0, len), offset);
      // Perturb first few bytes per block so chunks are not identical
      buffer[offset] ^= seed & 0xff;
      offset += len;
      seed += 37;
    }
    return new Blob([buffer], { type: 'application/octet-stream' });
  }

  class SpeedTestEngine {
    constructor() {
      this.running = false;
      this.abortController = null;
      this.activeXhrs = new Set();
      this.totalBytesTransferred = 0;
    }

    getEndpoint(mode) {
      return ENDPOINTS[mode] || ENDPOINTS.cloudflare;
    }

    /**
     * Probes endpoint metadata (IP, Cloudflare colo, city, country, ASN)
     */
    async fetchMetadata(mode = 'cloudflare') {
      const endpoint = this.getEndpoint(mode);
      const url = endpoint.pingUrl();
      const start = performance.now();
      const res = await fetch(url, { cache: 'no-store', mode: 'cors' });
      const rtt = performance.now() - start;

      if (!res.ok) {
        throw new Error(`Endpoint returned HTTP ${res.status}`);
      }

      const ip = res.headers.get('cf-meta-ip') || null;
      const colo = res.headers.get('cf-meta-colo') || null;
      const city = res.headers.get('cf-meta-city') || null;
      const country = res.headers.get('cf-meta-country') || null;
      const asn = res.headers.get('cf-meta-asn') || null;

      let serverLabel = endpoint.name;
      if (colo && city && country) {
        serverLabel = `${colo} · ${city}, ${country}`;
      } else if (colo) {
        serverLabel = `Cloudflare ${colo}`;
      } else if (mode === 'local') {
        serverLabel = `Local (${window.location.host || 'localhost'})`;
      }

      return {
        mode,
        serverLabel,
        ip: ip || (mode === 'local' ? '127.0.0.1 / Local' : 'Unavailable'),
        colo,
        city,
        country,
        asn: asn ? `AS${asn}` : (mode === 'local' ? 'Local Loopback' : '—'),
        probeRttMs: rtt,
      };
    }

    abort() {
      if (this.abortController) {
        this.abortController.abort();
      }
      for (const xhr of this.activeXhrs) {
        try {
          xhr.abort();
        } catch (_) {
          // Ignore abort errors on closed XHRs
        }
      }
      this.activeXhrs.clear();
      this.running = false;
    }

    /**
     * Single latency probe using fetch + Server-Timing adjustment when exposed.
     */
    async singlePing(endpoint, signal) {
      const url = endpoint.pingUrl();
      const t0 = performance.now();
      const res = await fetch(url, { cache: 'no-store', signal });
      await res.arrayBuffer();
      const elapsed = performance.now() - t0;

      // Subtract Cloudflare server processing time if present
      let serverDur = 0;
      const st = res.headers.get('server-timing');
      if (st) {
        const match = st.match(/dur=([0-9.]+)/);
        if (match) {
          serverDur = parseFloat(match[1]) || 0;
        }
      }

      return Math.max(0.5, elapsed - serverDur);
    }

    /**
     * Runs the complete test sequence:
     * 1. Metadata + Unloaded Ping/Jitter
     * 2. Multi-stream Download + Loaded Latency
     * 3. Multi-stream Upload + Loaded Latency
     */
    async run(options = {}, callbacks = {}) {
      if (this.running) {
        throw new Error('Speed test is already running.');
      }

      const {
        mode = 'cloudflare',
        durationMs = 10000,
        streams = 4,
      } = options;

      const emit = (type, payload) => {
        if (typeof callbacks[type] === 'function') {
          callbacks[type](payload);
        }
      };

      const endpoint = this.getEndpoint(mode);
      const measId = randId();
      this.running = true;
      this.totalBytesTransferred = 0;
      this.abortController = new AbortController();
      const { signal } = this.abortController;

      try {
        // ------------------------------------------------------------------
        // Phase 0: Metadata check
        // ------------------------------------------------------------------
        emit('onPhase', { phase: 'ping', progress: 0.02, message: 'Connecting to test server…' });
        let meta = null;
        try {
          meta = await this.fetchMetadata(mode);
          emit('onMeta', meta);
        } catch (err) {
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
          throw new Error(
            mode === 'local'
              ? 'Local server endpoints (/api/*) did not respond. Start server.ps1 or switch to Cloudflare Global Edge.'
              : `Unable to reach ${endpoint.name}. Check your internet connection.`
          );
        }

        // ------------------------------------------------------------------
        // Phase 1: Unloaded Ping & Jitter (14 probes, discard first 2 warmups)
        // ------------------------------------------------------------------
        emit('onPhase', { phase: 'ping', progress: 0.05, message: 'Measuring ping & jitter…' });
        const totalProbes = 14;
        const warmupProbes = 2;
        const rtts = [];
        let failures = 0;

        for (let i = 0; i < totalProbes; i++) {
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
          try {
            const rtt = await this.singlePing(endpoint, signal);
            if (i >= warmupProbes) {
              rtts.push(rtt);
              const currentMedian = median(rtts);
              const currentJitter = this.computeJitter(rtts);
              emit('onPingSample', {
                sample: rtt,
                pingMs: currentMedian,
                jitterMs: currentJitter,
                completed: i + 1,
                total: totalProbes,
              });
            }
          } catch (err) {
            if (signal.aborted) throw err;
            failures++;
          }
          emit('onProgress', { progress: 0.05 + ((i + 1) / totalProbes) * 0.13 });
        }

        if (!rtts.length) {
          throw new Error('All latency probes failed.');
        }

        const pingMs = median(rtts);
        const minPingMs = Math.min(...rtts);
        const jitterMs = this.computeJitter(rtts);
        const packetLossPct = (failures / totalProbes) * 100;

        emit('onPingComplete', {
          pingMs,
          minPingMs,
          jitterMs,
          packetLossPct,
          received: totalProbes - failures,
          sent: totalProbes,
        });

        // ------------------------------------------------------------------
        // Phase 2: Multi-stream Download + Loaded Latency
        // ------------------------------------------------------------------
        emit('onPhase', { phase: 'download', progress: 0.2, message: 'Testing download speed…' });
        const dlResult = await this.measureDownload({
          endpoint,
          measId,
          durationMs,
          streams,
          signal,
          onSample: (sample) => {
            const frac = Math.min(1, sample.elapsedMs / durationMs);
            emit('onDownloadSample', {
              ...sample,
              progress: 0.2 + frac * 0.4,
            });
          },
        });

        emit('onDownloadComplete', dlResult);

        // Brief settle pause between download and upload
        await this.sleep(350, signal);

        // ------------------------------------------------------------------
        // Phase 3: Multi-stream Upload + Loaded Latency
        // ------------------------------------------------------------------
        emit('onPhase', { phase: 'upload', progress: 0.62, message: 'Testing upload speed…' });
        const ulResult = await this.measureUpload({
          endpoint,
          measId,
          durationMs,
          streams,
          signal,
          estimatedDownMbps: dlResult.mbps,
          onSample: (sample) => {
            const frac = Math.min(1, sample.elapsedMs / durationMs);
            emit('onUploadSample', {
              ...sample,
              progress: 0.62 + frac * 0.36,
            });
          },
        });

        emit('onUploadComplete', ulResult);
        emit('onPhase', { phase: 'done', progress: 1, message: 'Speed test complete' });

        return {
          timestamp: Date.now(),
          server: meta.serverLabel,
          mode,
          ip: meta.ip,
          asn: meta.asn,
          pingMs,
          minPingMs,
          jitterMs,
          packetLossPct,
          downloadMbps: dlResult.mbps,
          downloadLoadedPingMs: dlResult.loadedPingMs,
          uploadMbps: ulResult.mbps,
          uploadLoadedPingMs: ulResult.loadedPingMs,
          totalBytes: this.totalBytesTransferred,
        };
      } finally {
        this.running = false;
        this.activeXhrs.clear();
        this.abortController = null;
      }
    }

    computeJitter(rtts) {
      if (rtts.length < 2) return 0;
      let sum = 0;
      for (let i = 1; i < rtts.length; i++) {
        sum += Math.abs(rtts[i] - rtts[i - 1]);
      }
      return sum / (rtts.length - 1);
    }

    sleep(ms, signal) {
      return new Promise((resolve, reject) => {
        if (signal && signal.aborted) {
          return reject(new DOMException('Aborted', 'AbortError'));
        }
        const id = setTimeout(resolve, ms);
        if (signal) {
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(id);
              reject(new DOMException('Aborted', 'AbortError'));
            },
            { once: true }
          );
        }
      });
    }

    async measureDownload({ endpoint, measId, durationMs, streams, signal, onSample }) {
      const startTime = performance.now();
      const endTime = startTime + durationMs;
      let bytesReceived = 0;
      let chunkSize = 1_000_000; // Start with 1 MB for rapid ramp-up
      const samples = []; // { t, bytes }
      const loadedRtts = [];
      let stopRequested = false;

      const phaseCtrl = new AbortController();
      const onParentAbort = () => phaseCtrl.abort();
      signal.addEventListener('abort', onParentAbort, { once: true });

      const chooseNextChunkSize = (currentMbps) => {
        if (currentMbps > 350) return 25_000_000;
        if (currentMbps > 120) return 12_000_000;
        if (currentMbps > 40) return 6_000_000;
        if (currentMbps > 12) return 2_500_000;
        return 1_000_000;
      };

      const worker = async () => {
        while (!stopRequested && !phaseCtrl.signal.aborted && performance.now() < endTime) {
          const url = endpoint.downloadUrl(chunkSize, measId);
          try {
            const res = await fetch(url, { cache: 'no-store', signal: phaseCtrl.signal });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            if (!res.body) {
              const buf = await res.arrayBuffer();
              bytesReceived += buf.byteLength;
              this.totalBytesTransferred += buf.byteLength;
              continue;
            }
            const reader = res.body.getReader();
            while (!stopRequested && !phaseCtrl.signal.aborted) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) {
                bytesReceived += value.byteLength;
                this.totalBytesTransferred += value.byteLength;
              }
              if (performance.now() >= endTime) {
                stopRequested = true;
                try {
                  await reader.cancel();
                } catch (_) {
                  // ignore cancel errors
                }
                break;
              }
            }
          } catch (err) {
            if (phaseCtrl.signal.aborted || signal.aborted) break;
            // Brief backoff before retrying on transient error
            await this.sleep(100, phaseCtrl.signal).catch(() => {});
          }
        }
      };

      // Periodic loaded latency probe during download
      const loadedPingLoop = async () => {
        await this.sleep(400, phaseCtrl.signal).catch(() => {});
        while (!stopRequested && !phaseCtrl.signal.aborted && performance.now() < endTime - 300) {
          try {
            const rtt = await this.singlePing(endpoint, phaseCtrl.signal);
            loadedRtts.push(rtt);
          } catch (_) {
            // ignore
          }
          await this.sleep(650, phaseCtrl.signal).catch(() => {});
        }
      };

      // Sampler interval (100ms) for smooth gauge & chart
      let smoothedMbps = 0;
      const samplerId = setInterval(() => {
        const now = performance.now();
        const elapsedMs = now - startTime;
        samples.push({ t: elapsedMs, bytes: bytesReceived });

        // Compute instantaneous speed over trailing ~1000ms window
        const windowTarget = Math.max(0, elapsedMs - 1000);
        let ref = samples[0];
        for (let i = samples.length - 1; i >= 0; i--) {
          if (samples[i].t <= windowTarget) {
            ref = samples[i];
            break;
          }
        }
        const dt = (elapsedMs - ref.t) / 1000;
        const instantMbps = dt > 0.08 ? ((bytesReceived - ref.bytes) * 8) / (dt * 1e6) : 0;
        smoothedMbps = smoothedMbps === 0 ? instantMbps : smoothedMbps * 0.55 + instantMbps * 0.45;
        chunkSize = chooseNextChunkSize(smoothedMbps);

        onSample({
          elapsedMs,
          mbps: smoothedMbps,
          bytes: bytesReceived,
          loadedPingMs: loadedRtts.length ? median(loadedRtts) : null,
        });
      }, 100);

      try {
        const workers = Array.from({ length: streams }, () => worker());
        const pinger = loadedPingLoop();
        await Promise.race([
          Promise.all(workers),
          this.sleep(durationMs + 250, signal).then(() => {
            stopRequested = true;
            phaseCtrl.abort();
          }),
        ]);
        stopRequested = true;
        phaseCtrl.abort();
        await Promise.allSettled([...workers, pinger]);
      } finally {
        clearInterval(samplerId);
        signal.removeEventListener('abort', onParentAbort);
      }

      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const finalMbps = this.computeSteadyStateMbps(samples, bytesReceived, performance.now() - startTime);
      return {
        mbps: finalMbps,
        bytes: bytesReceived,
        loadedPingMs: loadedRtts.length ? median(loadedRtts) : null,
      };
    }

    async measureUpload({ endpoint, measId, durationMs, streams, signal, estimatedDownMbps, onSample }) {
      const startTime = performance.now();
      const endTime = startTime + durationMs;
      let bytesSent = 0;
      const samples = [];
      const loadedRtts = [];
      let stopRequested = false;

      // Pre-build a small cache of random payload blobs by size
      const payloadCache = new Map();
      const getPayload = (size) => {
        if (!payloadCache.has(size)) {
          payloadCache.set(size, createRandomPayload(size));
        }
        return payloadCache.get(size);
      };

      // Pick conservative initial upload chunk size based on download estimate
      let chunkSize = estimatedDownMbps > 100 ? 2_000_000 : estimatedDownMbps > 20 ? 1_000_000 : 512_000;
      // Warm cache for initial size
      getPayload(chunkSize);

      const chooseNextUploadSize = (currentMbps) => {
        if (currentMbps > 250) return 8_000_000;
        if (currentMbps > 80) return 4_000_000;
        if (currentMbps > 20) return 2_000_000;
        if (currentMbps > 5) return 1_000_000;
        return 512_000;
      };

      const sendSingleChunk = (size) =>
        new Promise((resolve, reject) => {
          if (stopRequested || signal.aborted) {
            return reject(new DOMException('Aborted', 'AbortError'));
          }
          const xhr = new XMLHttpRequest();
          let lastLoaded = 0;
          this.activeXhrs.add(xhr);

          xhr.open('POST', endpoint.uploadUrl(measId), true);
          xhr.upload.onprogress = (e) => {
            if (e.lengthComputable || e.loaded > lastLoaded) {
              const delta = Math.max(0, e.loaded - lastLoaded);
              lastLoaded = e.loaded;
              bytesSent += delta;
              this.totalBytesTransferred += delta;
            }
          };

          xhr.onload = () => {
            this.activeXhrs.delete(xhr);
            if (xhr.status >= 200 && xhr.status < 400) {
              resolve();
            } else {
              reject(new Error(`Upload HTTP ${xhr.status}`));
            }
          };

          xhr.onerror = () => {
            this.activeXhrs.delete(xhr);
            reject(new Error('Upload network error'));
          };

          xhr.onabort = () => {
            this.activeXhrs.delete(xhr);
            reject(new DOMException('Aborted', 'AbortError'));
          };

          xhr.send(getPayload(size));
        });

      const worker = async () => {
        while (!stopRequested && !signal.aborted && performance.now() < endTime) {
          try {
            await sendSingleChunk(chunkSize);
          } catch (err) {
            if (stopRequested || signal.aborted) break;
            await this.sleep(100, signal).catch(() => {});
          }
        }
      };

      const phaseCtrl = new AbortController();
      const onParentAbort = () => phaseCtrl.abort();
      signal.addEventListener('abort', onParentAbort, { once: true });

      const loadedPingLoop = async () => {
        await this.sleep(400, phaseCtrl.signal).catch(() => {});
        while (!stopRequested && !phaseCtrl.signal.aborted && performance.now() < endTime - 300) {
          try {
            const rtt = await this.singlePing(endpoint, phaseCtrl.signal);
            loadedRtts.push(rtt);
          } catch (_) {
            // ignore
          }
          await this.sleep(650, phaseCtrl.signal).catch(() => {});
        }
      };

      let smoothedMbps = 0;
      const samplerId = setInterval(() => {
        const now = performance.now();
        const elapsedMs = now - startTime;
        samples.push({ t: elapsedMs, bytes: bytesSent });

        const windowTarget = Math.max(0, elapsedMs - 1100);
        let ref = samples[0];
        for (let i = samples.length - 1; i >= 0; i--) {
          if (samples[i].t <= windowTarget) {
            ref = samples[i];
            break;
          }
        }
        const dt = (elapsedMs - ref.t) / 1000;
        const instantMbps = dt > 0.1 ? ((bytesSent - ref.bytes) * 8) / (dt * 1e6) : 0;
        smoothedMbps = smoothedMbps === 0 ? instantMbps : smoothedMbps * 0.55 + instantMbps * 0.45;
        chunkSize = chooseNextUploadSize(smoothedMbps);

        onSample({
          elapsedMs,
          mbps: smoothedMbps,
          bytes: bytesSent,
          loadedPingMs: loadedRtts.length ? median(loadedRtts) : null,
        });
      }, 100);

      try {
        const workers = Array.from({ length: streams }, () => worker());
        const pinger = loadedPingLoop();
        await Promise.race([
          Promise.all(workers),
          this.sleep(durationMs + 250, signal).then(() => {
            stopRequested = true;
            for (const xhr of this.activeXhrs) {
              try {
                xhr.abort();
              } catch (_) {}
            }
            phaseCtrl.abort();
          }),
        ]);
        stopRequested = true;
        phaseCtrl.abort();
        for (const xhr of this.activeXhrs) {
          try {
            xhr.abort();
          } catch (_) {}
        }
        await Promise.allSettled([...workers, pinger]);
      } finally {
        clearInterval(samplerId);
        signal.removeEventListener('abort', onParentAbort);
      }

      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const finalMbps = this.computeSteadyStateMbps(samples, bytesSent, performance.now() - startTime);
      return {
        mbps: finalMbps,
        bytes: bytesSent,
        loadedPingMs: loadedRtts.length ? median(loadedRtts) : null,
      };
    }

    /**
     * Excludes initial TCP/TLS slow-start ramp-up (~first 15% or 1.2s)
     * to compute accurate steady-state throughput.
     */
    computeSteadyStateMbps(samples, totalBytes, totalElapsedMs) {
      if (samples.length >= 6) {
        const last = samples[samples.length - 1];
        const warmupCutoff = Math.min(1400, last.t * 0.2);
        let startSample = samples[0];
        for (const s of samples) {
          if (s.t >= warmupCutoff) {
            startSample = s;
            break;
          }
        }
        const dtSec = (last.t - startSample.t) / 1000;
        const deltaBytes = last.bytes - startSample.bytes;
        if (dtSec > 0.5 && deltaBytes > 0) {
          return (deltaBytes * 8) / (dtSec * 1e6);
        }
      }
      const sec = Math.max(0.1, totalElapsedMs / 1000);
      return (totalBytes * 8) / (sec * 1e6);
    }
  }

  window.SpeedTestEngine = SpeedTestEngine;
})();
