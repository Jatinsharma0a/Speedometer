# Speedometer — Internet Speed Test

A zero-dependency browser-based internet speed test that measures **ping latency**, **jitter**, **multi-stream download speed**, **multi-stream upload speed**, and **loaded latency (bufferbloat)** directly in Chrome or any modern browser.

**Live Site:** https://speedometer-dgy.pages.dev

## Features

- **Real Internet Testing:** Uses CORS-enabled Cloudflare Global Edge endpoints (`speed.cloudflare.com/__down` and `__up`) with automatic POP, IP, and ASN detection.
- **Live Telemetry UI:** 240° SVG speedometer gauge with non-linear scale ticks, real-time dual-series Canvas throughput chart, `Mbps` / `MB/s` / `Gbps` unit switcher, and dark/light theme support.
- **Diagnostics & Ratings:** Loaded latency (bufferbloat) grade (`A+` to `D`), packet loss probe readout, and suitability indicators for 4K streaming, online gaming, HD video calls, and cloud backups.
- **Local History & Export:** Stores test history in `localStorage` with CSV export and one-click summary copy.
- **Optional Local Mode:** Includes [server.ps1](server.ps1) and [start.bat](start.bat) for local Windows PowerShell testing (`/api/ping`, `/api/download`, `/api/upload`).

## Project Structure

- `index.html` — Main application markup, SEO metadata, and settings `<dialog>`
- `styles.css` — Responsive dark/light theme styles
- `speedtest.js` — Real-time HTTP throughput & latency engine (`SpeedTestEngine`)
- `ui.js` — SVG gauge, Canvas chart, diagnostics, and history controller
- `robots.txt` & `sitemap.xml` — Search engine crawl and sitemap files
- `server.ps1` & `start.bat` — Optional local Windows HTTP server
- `dist/` — Clean static deployment bundle

## Running Locally (Windows)

Double-click `start.bat` or run:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File ".\server.ps1" -Port 8787
```

Then open `http://localhost:8787/`.
