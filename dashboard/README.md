# VPN Load Simulator — Dashboard

Single-page React dashboard for the VPN load simulator benchmarking engine.

## Start (development)

```bash
cd dashboard
npm run dev
```

Opens at **http://localhost:5173**

The `npm run dev` command starts two processes concurrently:
- Express API server on port 3001 (reads `../reports/`, `../tmp/`, `../.env`)
- Vite dev server on port 5173 (proxies `/api/*` to 3001)

## Build (production)

```bash
npm run build
npm run preview
```

Or run just the API server against the built dist:

```bash
node server.js
```

Then serve `dist/` with any static file server alongside the API.

## What's in the dashboard

| Tab | Contents |
|-----|----------|
| **Overview** | Latest report — grade, go/no-go, capacity card, protocol comparison, recommendation |
| **Reports** | All JSON reports. Click any to drill into Overview / Server Profile / Capacity / Latency / Metrics Log |
| **Evaluations** | Permanent per-server evaluation records, expandable with full grade breakdown and capacity table |
| **Settings** | .env config viewer (passwords/keys redacted) |
