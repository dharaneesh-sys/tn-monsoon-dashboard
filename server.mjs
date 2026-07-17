#!/usr/bin/env bun
// allow: SIZE_OK — cohesive standalone server; splitting into modules would
// harm single-session readability for a file that is inherently a router +
// handler unit. All six handlers share the same import scope and patterns.

/**
 * Monsoon Report HTTP API Server
 * ===============================
 * Serves REST API endpoints and static frontend files.
 * Uses Bun.serve() — no Express, no npm dependencies.
 *
 * Usage:  bun server.mjs
 *         PORT=3030 bun server.mjs
 */

"use strict";

import {
  fetchWeather,
  fetchReservoirs,
  fetchNews,
  generateReport,
  checkAlerts,
  CONFIG,
} from "./monsoon-lib.mjs";

import { readdir, readFile, mkdir, writeFile, stat } from "fs/promises";
import { join, extname, resolve } from "path";

// ─── Server Configuration ──────────────────────────────────────────────────

const PORT = parseInt(process.env.PORT || "3030", 10);
const HOSTNAME = "localhost";
const VERSION = "1.0.0";
const startTime = Date.now();

const REPORTS_DIR = resolve(process.cwd(), "reports");
const PUBLIC_DIR = resolve(import.meta.dirname, "public");

// ─── MIME Types ─────────────────────────────────────────────────────────────

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css":  "text/css; charset=utf-8",
  ".js":   "application/javascript; charset=utf-8",
  ".mjs":  "application/javascript; charset=utf-8",
  ".json": "application/json",
  ".png":  "image/png",
  ".jpg":  "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif":  "image/gif",
  ".svg":  "image/svg+xml",
  ".ico":  "image/x-icon",
  ".woff": "font/woff",
  ".woff2":"font/woff2",
  ".txt":  "text/plain; charset=utf-8",
  ".pdf":  "application/pdf",
};

function mimeType(path) {
  return MIME_TYPES[extname(path).toLowerCase()] || "application/octet-stream";
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function today() {
  return new Date().toISOString().slice(0, 10);
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}

function errorResponse(message, status = 500) {
  return jsonResponse({ error: message }, status);
}

function validateDate(dateStr) {
  return /^\d{4}-\d{2}-\d{2}$/.test(dateStr);
}

// ─── Generate summary (mirrors monsoon-report.mjs logic) ─────────────────

function generateSummary(report) {
  const { weather, reservoirs, alerts } = report;

  const rainCities = weather.filter(
    (w) => !w.error && w.forecast.some((f) => (f.rain || 0) > 0)
  );
  const parts = [];

  if (rainCities.length > 0) {
    const maxRain = rainCities.reduce(
      (best, w) => {
        const total = w.forecast.reduce((s, f) => s + (f.rain || 0), 0);
        return total > best.total ? { city: w.city, total } : best;
      },
      { city: "", total: 0 }
    );
    parts.push(
      `Rain expected across ${rainCities.length} cities, heaviest in ${maxRain.city} (${maxRain.total.toFixed(1)}mm over 3 days).`
    );
  } else {
    parts.push("Generally dry conditions across Tamil Nadu.");
  }

  if (reservoirs.table && reservoirs.table.length > 0) {
    const highRes = reservoirs.table.filter((row) => {
      if (row.length < 7) return false;
      const pct =
        parseFloat(row[1]) > 0
          ? (parseFloat(row[3] || "0") / parseFloat(row[1])) * 100
          : 0;
      return pct > 85;
    });
    if (highRes.length > 0) {
      parts.push(
        `${highRes.length} reservoir(s) are above 85% capacity and being monitored closely.`
      );
    }
  }

  const criticalAlerts = alerts.filter((a) => a.severity === "critical");
  if (criticalAlerts.length > 0) {
    parts.push(
      `${criticalAlerts.length} critical alert(s) in effect — ${criticalAlerts[0].title}.`
    );
  }

  return parts.join(" ") || "No significant weather events to report.";
}

// ─── API Handlers ──────────────────────────────────────────────────────────

async function handleHealth() {
  return jsonResponse({
    status: "ok",
    uptime: Math.floor((Date.now() - startTime) / 1000),
    version: VERSION,
  });
}

async function handleCurrentData() {
  const [weather, reservoirs, news] = await Promise.all([
    fetchWeather(),
    fetchReservoirs(),
    fetchNews(),
  ]);
  const alerts = checkAlerts(weather, reservoirs, news);
  return jsonResponse({ weather, reservoirs, news, alerts });
}

async function handleGenerate() {
  const [weather, reservoirs, news] = await Promise.all([
    fetchWeather(),
    fetchReservoirs(),
    fetchNews(),
  ]);

  const report = await generateReport(weather, reservoirs, news);

  // Save JSON to reports/YYYY-MM-DD.json (same format as monsoon-report.mjs --json --save)
  const jsonOutput = {
    date: report.date,
    weather: report.weather,
    reservoirs: report.reservoirs,
    news: report.news,
    alerts: report.alerts,
    report_text: report.text,
    summary: generateSummary(report),
  };

  await mkdir(REPORTS_DIR, { recursive: true });
  const filePath = join(REPORTS_DIR, `${report.date}.json`);
  await writeFile(filePath, JSON.stringify(jsonOutput, null, 2), "utf-8");

  // Return the full generateReport object
  return jsonResponse(report);
}

async function handleLatestReport() {
  let files;
  try {
    files = await readdir(REPORTS_DIR);
  } catch {
    return errorResponse("No reports found", 404);
  }

  const jsonFiles = files
    .filter((f) => f.endsWith(".json"))
    .sort()
    .reverse();

  if (jsonFiles.length === 0) {
    return errorResponse("No reports found", 404);
  }

  const content = await readFile(join(REPORTS_DIR, jsonFiles[0]), "utf-8");
  return jsonResponse(JSON.parse(content));
}

async function handleReportByDate(dateStr) {
  if (!validateDate(dateStr)) {
    return errorResponse(
      `Invalid date format "${dateStr}". Expected YYYY-MM-DD.`,
      400
    );
  }

  const filePath = join(REPORTS_DIR, `${dateStr}.json`);
  try {
    const content = await readFile(filePath, "utf-8");
    return jsonResponse(JSON.parse(content));
  } catch {
    return errorResponse(`Report not found for date ${dateStr}`, 404);
  }
}

async function handleLocation(url) {
  const name = url.searchParams.get("name") || "";
  const latParam = url.searchParams.get("lat");
  const lonParam = url.searchParams.get("lon");

  // Resolve coordinates
  let resolvedLat, resolvedLon, resolvedName = name || "Unknown location";

  if (latParam && lonParam) {
    resolvedLat = parseFloat(latParam);
    resolvedLon = parseFloat(lonParam);
  } else if (name) {
    // Search predefined cities for match (case-insensitive, partial)
    const city = CONFIG.cities.find(c =>
      c.name.toLowerCase().includes(name.toLowerCase())
    );
    if (city) {
      resolvedLat = city.lat;
      resolvedLon = city.lon;
      resolvedName = city.name;
    } else {
      // Default to central TN if no match
      resolvedLat = 10.79;
      resolvedLon = 78.70;
    }
  } else {
    return errorResponse("Provide ?name=CityName or ?lat=X&lon=Y", 400);
  }

  // Fetch weather for resolved coordinates
  let weather = null;
  try {
    const url2 = `https://api.open-meteo.com/v1/forecast`
      + `?latitude=${resolvedLat}&longitude=${resolvedLon}`
      + `&current=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m`
      + `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max`
      + `&timezone=Asia%2FKolkata&forecast_days=3`;

    const resp = await fetch(url2, {
      headers: { "User-Agent": CONFIG.browserUA },
      signal: AbortSignal.timeout(10000),
    });
    if (resp.ok) {
      const d = await resp.json();
      weather = {
        now: {
          temp: d.current?.temperature_2m,
          hum: d.current?.relative_humidity_2m,
          rain: d.current?.precipitation ?? 0,
          wind: d.current?.wind_speed_10m,
          cond: wmoCode(d.current?.weather_code),
        },
        forecast: (d.daily?.time || []).map((t, i) => ({
          date: t,
          hi: d.daily.temperature_2m_max[i],
          lo: d.daily.temperature_2m_min[i],
          rain: d.daily.precipitation_sum[i] ?? 0,
          chance: d.daily.precipitation_probability_max[i] ?? 0,
        })),
      };
    }
  } catch (err) {
    // Weather fetch failed — proceed with partial data
  }

  // Fetch reservoirs and news for context
  let [reservoirs, news] = await Promise.all([
    fetchReservoirs().catch(() => ({ table: null, error: "Failed" })),
    fetchNews().catch(() => []),
  ]);

  // Compute overflow risk from fill percentage
  function overflowRisk(pct) {
    const n = parseFloat(pct);
    if (isNaN(n)) return "UNKNOWN";
    if (n > 85) return "HIGH";
    if (n >= 70) return "MODERATE";
    return "LOW";
  }

  // Compute rain risk from forecast precipitation
  let rainRisk = "UNKNOWN";
  if (weather && weather.forecast && weather.forecast.length > 0) {
    const totalRain = weather.forecast.reduce((s, f) => s + (f.rain || 0), 0);
    if (totalRain >= 50) rainRisk = "HIGH";
    else if (totalRain >= 20) rainRisk = "MODERATE";
    else rainRisk = "LOW";
  }

  // Filter reservoirs by name match with the location
  let nearbyReservoirs = [];
  if (reservoirs.table && name) {
    const nameLower = name.toLowerCase();

    // Extended mapping: city keywords → relevant reservoir name fragments
    // Covers the predefined CONFIG cities for better location relevance
    const cityReservoirMap = {
      "chennai":    ["mettur", "krishnagiri", "sathanur"],
      "madurai":    ["vaigai", "periyar"],
      "coimbatore": ["aliyar", "thirumurthy", "parambikulam", "sholayar"],
      "tiruchirappalli": ["mettur", "sathanur"],
      "trichy":     ["mettur", "sathanur"],
      "tirunelveli": ["papanasam", "manimuthar"],
      "kanyakumari": ["perunchani", "pechiparai"],
      "thoothukudi": ["papanasam", "manimuthar"],
      "krishnagiri": ["krishnagiri"],
      "dharmapuri":  ["krishnagiri", "sathanur"],
      "cuddalore":   ["sathanur"],
      "thanjavur":   ["mettur"],
      "dindigul":    ["parambikulam", "vaigai", "amaravathi"],
      "tiruvannamalai": ["sathanur"],
      "vellore":     ["mettur", "sathanur", "krishnagiri"],
      "salem":       ["mettur", "bhavanisagar"],
    };

    // Collect reservoir search terms: try direct name match first, then city map
    let searchTerms = [nameLower];
    for (const [key, vals] of Object.entries(cityReservoirMap)) {
      if (nameLower.includes(key) || key.includes(nameLower)) {
        searchTerms = searchTerms.concat(vals.map(v => v.toLowerCase()));
        break;
      }
    }

    nearbyReservoirs = reservoirs.table.filter(row => {
      if (row.length < 7) return false;
      return searchTerms.some(term => row[0].toLowerCase().includes(term));
    }).map(row => {
      const fillPct = (parseFloat(row[1]) > 0
        ? ((parseFloat(row[3] || "0") / parseFloat(row[1])) * 100).toFixed(0)
        : "?");
      return {
        name: row[0],
        maxDepth: row[1],
        fullCapacity: row[2],
        currentLevel: row[3],
        currentStorage: row[4],
        inflow: row[5],
        outflow: row[6],
        fillPercent: fillPct,
        overflowRisk: overflowRisk(fillPct),
      };
    });
  }

  // Filter news by location name match
  let relevantNews = [];
  if (news.length > 0 && name) {
    const nameLower = name.toLowerCase();
    relevantNews = news.filter(n =>
      (n.title + " " + n.summary).toLowerCase().includes(nameLower)
    );
  }

  // Generate alerts for this location
  const alerts = weather
    ? checkAlerts(
        [{ city: resolvedName, now: weather.now, forecast: weather.forecast }],
        reservoirs,
        relevantNews
      )
    : [];

  // Compute overflow risk — only from name-matched reservoirs for this location
  let overflowRiskLevel = "NONE";
  if (nearbyReservoirs.length > 0) {
    const levels = { HIGH: 3, MODERATE: 2, LOW: 1, UNKNOWN: 0 };
    const maxMatch = nearbyReservoirs.reduce((max, r) =>
      levels[r.overflowRisk] > levels[max.overflowRisk] ? r : max, nearbyReservoirs[0]);
    overflowRiskLevel = maxMatch.overflowRisk;
  }

  return jsonResponse({
    location: {
      name: resolvedName,
      query: name || `${latParam},${lonParam}`,
      lat: resolvedLat,
      lon: resolvedLon,
    },
    weather,
    nearby_reservoirs: nearbyReservoirs,
    relevant_news: relevantNews,
    alerts,
    risk_assessment: {
      rain_risk: rainRisk,
      overflow_risk: overflowRiskLevel,
    },
  });
}

// ─── WMO code helper (inlined since monsoon-lib doesn't export it) ─────

function wmoCode(c) {
  if (c == null) return "Unknown";
  if (c === 0) return "Clear";
  if (c <= 3) return "P Cloudy";
  if (c <= 48) return "Fog";
  if (c <= 57) return "Drizzle";
  if (c <= 67) return "Rain";
  if (c <= 77) return "Rain";
  if (c <= 86) return "Showers";
  if (c <= 99) return "T Storm";
  return `WMO-${c}`;
}

async function handleListReports() {
  let files;
  try {
    files = await readdir(REPORTS_DIR);
  } catch {
    return jsonResponse([]);
  }

  // Collect available dates from both .json and .md files
  const dateMap = new Map();

  for (const f of files) {
    if (f.endsWith(".json")) {
      const date = f.slice(0, -5); // remove .json
      const entry = dateMap.get(date) || { date, hasJson: false, hasMarkdown: false };
      entry.hasJson = true;
      dateMap.set(date, entry);
    } else if (f.endsWith(".md")) {
      const date = f.slice(0, -3); // remove .md
      const entry = dateMap.get(date) || { date, hasJson: false, hasMarkdown: false };
      entry.hasMarkdown = true;
      dateMap.set(date, entry);
    }
  }

  // Sort newest first
  const result = [...dateMap.values()].sort((a, b) => b.date.localeCompare(a.date));
  return jsonResponse(result);
}

// ─── Static File Serving ──────────────────────────────────────────────────

async function serveStatic(urlPath) {
  // Prevent directory traversal
  const safePath = urlPath.replace(/\.\.\//g, "").replace(/\.\./g, "");

  // Try serving from public/ directory
  let filePath = join(PUBLIC_DIR, safePath);

  // If path ends with /, try index.html
  let isDirectory = false;
  try {
    const s = await stat(filePath);
    isDirectory = s.isDirectory();
  } catch {
    isDirectory = false;
  }

  if (isDirectory) {
    filePath = join(filePath, "index.html");
  }

  try {
    const content = await readFile(filePath);
    const type = mimeType(filePath);
    return new Response(content, {
      status: 200,
      headers: {
        "Content-Type": type,
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch {
    return errorResponse("Not found", 404);
  }
}

// ─── Router ────────────────────────────────────────────────────────────────

async function route(req) {
  const url = new URL(req.url, `http://${req.headers.get("host") || HOSTNAME}`);
  const method = req.method;
  const pathname = url.pathname;

  // CORS preflight
  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      },
    });
  }

  // API routes
  if (pathname.startsWith("/api")) {
    try {
      // GET /api/health
      if (pathname === "/api/health" && method === "GET") {
        return await handleHealth();
      }

      // GET /api/data/current
      if (pathname === "/api/data/current" && method === "GET") {
        return await handleCurrentData();
      }

      // POST /api/generate
      if (pathname === "/api/generate" && method === "POST") {
        return await handleGenerate();
      }

      // GET /api/location?name=X or /api/location?lat=X&lon=Y
      if (pathname === "/api/location" && method === "GET") {
        return await handleLocation(url);
      }

      // GET /api/report/latest
      if (pathname === "/api/report/latest" && method === "GET") {
        return await handleLatestReport();
      }

      // GET /api/report/:date
      const reportDateMatch = pathname.match(/^\/api\/report\/([\w-]+)$/);
      if (reportDateMatch && method === "GET") {
        return await handleReportByDate(reportDateMatch[1]);
      }

      // GET /api/reports
      if (pathname === "/api/reports" && method === "GET") {
        return await handleListReports();
      }

      // 404 for unknown API routes
      return errorResponse("Not found", 404);
    } catch (err) {
      console.error(`[ERROR] ${pathname}: ${err.message}`);
      return errorResponse(err.message, 500);
    }
  }

  // Static files
  return serveStatic(pathname);
}

// ─── Server ────────────────────────────────────────────────────────────────

const server = Bun.serve({
  port: PORT,
  hostname: HOSTNAME,
  async fetch(req) {
    const t0 = performance.now();
    const url = new URL(req.url, `http://${req.headers.get("host") || HOSTNAME}`);
    const method = req.method;
    const pathname = url.pathname;

    const res = await route(req);

    const duration = (performance.now() - t0).toFixed(1);
    const timestamp = new Date().toISOString();
    console.log(`[${timestamp}] ${method} ${pathname} → ${res.status} (${duration}ms)`);

    return res;
  },
});

console.log(`Monsoon Dashboard API running on http://${HOSTNAME}:${PORT}`);

// ─── Graceful Shutdown ────────────────────────────────────────────────────

function shutdown() {
  console.log("\nShutting down...");
  server.stop();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
