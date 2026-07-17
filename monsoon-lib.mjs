/**
 * Monsoon Report Library
 * =======================
 * Reusable module exported from monsoon-report.mjs.
 * Provides all data-fetching and report-generation functions.
 *
 * Exports:
 *   CONFIG, setVerbose, fetchWeather, fetchReservoirs, fetchNews,
 *   checkAlerts, generateReport
 */

"use strict";

// ─── Configuration ──────────────────────────────────────────────────────────
export const CONFIG = {
  geminiApiKey: "AIzaSyDmWZRC8lzXKuimnun2zwAEXE80vvUrzzY",
  geminiModel: "gemini-2.0-flash",

  // Browser UA to avoid 503 blocks on RSS/news sites
  browserUA: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",

  // TN monsoon-relevant cities
  cities: [
    { name: "Chennai",        lat: 13.08, lon: 80.27 },
    { name: "Vellore",        lat: 12.92, lon: 79.13 },
    { name: "Cuddalore",      lat: 11.75, lon: 79.75 },
    { name: "Nagapattinam",   lat: 10.77, lon: 79.84 },
    { name: "Thoothukudi",    lat:  8.76, lon: 78.13 },
    { name: "Coimbatore",     lat: 11.02, lon: 76.96 },
  ],

  // News sources (RSS)
  newsFeeds: [
    { name: "The Hindu (TN)",   url: "https://www.thehindu.com/news/national/tamil-nadu/feeder/default.rss" },
    { name: "TOI (TN)",         url: "https://timesofindia.indiatimes.com/rssfeeds/2950623.cms" },
    { name: "NDTV (India)",     url: "https://feeds.feedburner.com/ndtvnews-india-news" },
  ],

  // Official TN govt reservoir data (updated daily)
  reservoirUrl: "https://tnagriculture.in/ARS/home/reservoir",

  outputDir: "./reports",
};

// ─── Internal Helpers ────────────────────────────────────────────────────────
const STATS = { geminiCalls: 0, geminiOk: false };

let _verbose = false;

export function setVerbose(v) {
  _verbose = v;
}

function log(...args) {
  if (_verbose) console.error("[M]", ...args);
}

function today() { return new Date().toISOString().slice(0, 10); }

function fmtDate(iso) {
  return new Date(iso).toLocaleDateString("en-IN", {
    weekday: "long", year: "numeric", month: "long", day: "numeric",
  });
}

async function fetchURL(url, timeoutMs = 15000, extra = {}) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": CONFIG.browserUA, ...(extra.headers || {}) },
      ...extra,
    });
    clearTimeout(id);
    return resp;
  } catch (err) {
    clearTimeout(id);
    throw err;
  }
}

function wmo(c) {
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

// ─── 1. WEATHER (Open-Meteo — free, no key) ────────────────────────────────

export async function fetchWeather() {
  log("Fetching weather...");
  const results = [];

  for (const city of CONFIG.cities) {
    const url = `https://api.open-meteo.com/v1/forecast`
      + `?latitude=${city.lat}&longitude=${city.lon}`
      + `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max`
      + `&current=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m`
      + `&timezone=Asia%2FKolkata&forecast_days=3`;

    try {
      const resp = await fetchURL(url, 10000);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const d = await resp.json();

      results.push({
        city: city.name,
        now: {
          temp: d.current?.temperature_2m,
          hum:  d.current?.relative_humidity_2m,
          rain: d.current?.precipitation ?? 0,
          wind: d.current?.wind_speed_10m,
          cond: wmo(d.current?.weather_code),
        },
        forecast: (d.daily?.time || []).map((t, i) => ({
          date: t,
          hi: d.daily.temperature_2m_max[i],
          lo: d.daily.temperature_2m_min[i],
          rain: d.daily.precipitation_sum[i] ?? 0,
          chance: d.daily.precipitation_probability_max[i] ?? 0,
        })),
      });
    } catch (err) {
      log(`Weather fail ${city.name}: ${err.message}`);
      results.push({ city: city.name, error: err.message });
    }
  }
  return results;
}

// ─── 2. RESERVOIRS (TN Agriculture Dept — official govt data) ──────────────

export async function fetchReservoirs() {
  log("Fetching reservoirs from TN Agriculture Dept...");
  const result = { table: null, error: null };

  try {
    const resp = await fetchURL(CONFIG.reservoirUrl + "?date=" + today(), 15000);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const html = await resp.text();

    // Find the reservoir table
    const tableStart = html.indexOf("<table");
    const tableEnd   = html.indexOf("</table>", tableStart);
    if (tableStart === -1 || tableEnd === -1) throw new Error("Table not found");

    const tableHtml = html.slice(tableStart, tableEnd + 8);

    // Parse reservoir rows
    const rows = [];
    const dataRowRe = /<tr\s+class="bg[^"]*"\s*>([\s\S]*?)(?:<tr[\s>]|<\/tbody)/gi;
    let rm;
    while ((rm = dataRowRe.exec(tableHtml)) !== null) {
      const cells = [...rm[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)]
        .map(m => m[1].replace(/<[^>]+>/g, "").replace(/&[^;]+;/g, "").trim());
      if (cells.length >= 7) rows.push(cells);
    }

    result.table = rows;
    log(`Parsed ${rows.length} reservoir rows`);
  } catch (err) {
    log(`Reservoir fetch failed: ${err.message}`);
    result.error = err.message;
  }
  return result;
}

// ─── 3. NEWS (RSS feeds) ─────────────────────────────────────────────────

export async function fetchNews() {
  log("Fetching news...");
  const all = [];

  for (const feed of CONFIG.newsFeeds) {
    try {
      const resp = await fetchURL(feed.url, 12000);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const xml = await resp.text();

      const itemRe = /<item>([\s\S]*?)<\/item>/gi;
      let m;
      while ((m = itemRe.exec(xml)) !== null) {
        const ix = m[1];
        const get = (tag) => {
          const r = new RegExp("<" + tag + "[^>]*>(?:<!\\[CDATA\\[)?([^<]*)", "i");
          const x = r.exec(ix);
          return x ? x[1].replace(/&[^;]+;/g, "").trim() : "";
        };
        const title = get("title");
        const desc  = get("description").replace(/<[^>]+>/g, "");
        if (title) all.push({ title, summary: desc.slice(0, 200), source: feed.name });
      }
    } catch (err) {
      log(`News "${feed.name}" fail: ${err.message}`);
    }
  }
  return all;
}

// ─── ALERTS ──────────────────────────────────────────────────────────────────

export function checkAlerts(weather, reservoirs, news) {
  const alerts = [];

  // Weather-based alerts
  for (const w of weather) {
    if (w.error) continue;
    for (const f of w.forecast) {
      const rain = f.rain || 0;
      if (rain > 50) {
        alerts.push({
          severity: "critical",
          title: `Heavy rainfall in ${w.city}`,
          description: `${w.city}: ${rain}mm forecast on ${f.date} — risk of flooding and waterlogging.`,
        });
      } else if (rain >= 30) {
        alerts.push({
          severity: "warning",
          title: `Moderate rainfall in ${w.city}`,
          description: `${w.city}: ${rain}mm forecast on ${f.date} — potential waterlogging.`,
        });
      } else if (rain >= 20) {
        alerts.push({
          severity: "info",
          title: `Light rainfall in ${w.city}`,
          description: `${w.city}: ${rain}mm forecast on ${f.date}.`,
        });
      }
    }
  }

  // Reservoir-based alerts
  if (reservoirs && reservoirs.table) {
    for (const row of reservoirs.table) {
      if (row.length < 7) continue;
      const name = row[0], maxDepth = row[1], curLevel = row[3];
      const pct = maxDepth && parseFloat(maxDepth) > 0
        ? (parseFloat(curLevel || "0") / parseFloat(maxDepth)) * 100
        : 0;
      if (pct > 85) {
        alerts.push({
          severity: "critical",
          title: `Reservoir near capacity: ${name}`,
          description: `${name} is at ${pct.toFixed(0)}% capacity — monitor closely for overflow risk.`,
        });
      } else if (pct >= 70) {
        alerts.push({
          severity: "warning",
          title: `Reservoir filling up: ${name}`,
          description: `${name} is at ${pct.toFixed(0)}% capacity.`,
        });
      }
    }
  }

  // News-based alerts
  const criticalNews = ["flood", "cyclone", "evacuat"];
  const warningNews = ["heavy rain", "orange alert", "red alert", "depression", "warning", "alert"];
  for (const n of news) {
    const lower = (n.title + " " + n.summary).toLowerCase();
    const isCritical = criticalNews.some(kw => lower.includes(kw));
    const isWarning = warningNews.some(kw => lower.includes(kw));
    if (isCritical) {
      alerts.push({
        severity: "critical",
        title: `News: ${n.title}`,
        description: n.summary.slice(0, 200),
      });
    } else if (isWarning) {
      alerts.push({
        severity: "warning",
        title: `News: ${n.title}`,
        description: n.summary.slice(0, 200),
      });
    }
  }

  return alerts;
}

// ─── 4. SYNTHESIS (Gemini + fallback) ─────────────────────────────────────

async function synthesize(weather, reservoirs, news) {
  // Build compact summaries
  const wLines = [];
  for (const w of weather) {
    if (w.error) { wLines.push(`  ${w.city}: [no data]`); continue; }
    wLines.push(`  ${w.city}: ${w.now.temp}°C ${w.now.cond} H:${w.now.hum}% W:${w.now.wind}km/h R:${w.now.rain}mm`);
    for (const f of w.forecast) {
      wLines.push(`    ${f.date.slice(5)}: ${f.lo}-${f.hi}°C ${f.rain}mm(${f.chance}%)`);
    }
  }

  const rLines = [];
  if (reservoirs.table) {
    for (const row of reservoirs.table) {
      if (row.length < 7) continue;
      const pct = row[1] && parseFloat(row[1]) > 0
        ? ((parseFloat(row[3] || "0") / parseFloat(row[1])) * 100).toFixed(0) + "%"
        : "?";
      rLines.push(`  ${row[0]}: ${row[3]}/${row[1]}ft (${pct}) St:${row[4]} In:${row[5]} Out:${row[6]}`);
    }
  } else {
    rLines.push("  [Data unavailable]");
  }

  const nLines = news.slice(0, 10).map(n => `  - ${n.title}`);

  // Try Gemini first
  const prompt = `You are a Tamil Nadu monsoon analyst. Generate a CONCISE 1-page briefing from the data below. Use PLAIN TEXT with section headers. Max 60 lines. This is for disaster response teams.

TODAY: ${fmtDate(today())}

## WEATHER
${wLines.join("\n")}

## RESERVOIRS
${rLines.join("\n")}

## NEWS
${nLines.join("\n")}

---
FORMAT:
=== TAMIL NADU MONSOON SITUATION REPORT ===
Date: ...

### 1. WEATHER OVERVIEW
2-3 sentence summary. Mention heaviest rain areas.

### 2. KEY READINGS
- Chennai: ...
- Coastal (Cuddalore/Nagapattinam): ...
- Interior: ...

### 3. RESERVOIR STATUS
- Mettur: level/max, change direction, inflow alert?
- Other key reservoirs: near capacity?
Add 1-line risk assessment.

### 4. ALERTS
- Flood warnings, orange/red alerts from news
- Bay of Bengal depression/cyclone forming?
- "No immediate alerts" if clear

### 5. 3-DAY OUTLOOK
Worsening / stabilizing / improving — based on forecast data.`;

  try {
    const resp = await fetchURL(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${CONFIG.geminiApiKey}`,
      30000,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.3, maxOutputTokens: 1024, topP: 0.9 },
        }),
      }
    );

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Gemini ${resp.status}: ${errText.slice(0, 200)}`);
    }

    STATS.geminiCalls++;
    STATS.geminiOk = true;
    const data = await resp.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error("Empty response");
    return text;
  } catch (err) {
    log(`Gemini failed: ${err.message}`);
    return fallbackReport(weather, reservoirs, news);
  }
}

// ─── FALLBACK REPORT (works without Gemini) ──────────────────────────────

function fallbackReport(weather, reservoirs, news) {
  const L = [];

  // Compute some insights
  let maxRain = 0, maxRainCity = "";
  for (const w of weather) {
    if (!w.error) {
      const total = w.forecast.reduce((s, f) => s + (f.rain || 0), 0);
      if (total > maxRain) { maxRain = total; maxRainCity = w.city; }
    }
  }

  L.push("=".repeat(54));
  L.push("  TAMIL NADU MONSOON SITUATION REPORT");
  L.push(`  ${fmtDate(today())}`);
  if (!STATS.geminiOk) L.push("  [Auto-generated — Gemini synthesis unavailable]");
  L.push("=".repeat(54));
  L.push("");

  // ── Weather Summary ──
  L.push("1. WEATHER OVERVIEW");
  L.push("");
  const rainCities = weather.filter(w => !w.error && w.forecast.some(f => f.rain > 0));
  if (rainCities.length > 0) {
    const coastal = ["Chennai", "Cuddalore", "Nagapattinam"].filter(c =>
      weather.some(w => w.city === c && !w.error)
    ).join(", ");
    L.push(`  Rain expected across ${rainCities.length}/${CONFIG.cities.length} cities.`);
    if (maxRainCity) L.push(`  Highest forecast rainfall: ${maxRainCity} (${maxRain.toFixed(1)}mm over 3 days).`);
    L.push(`  Coastal areas: ${coastal}.`);
  } else {
    L.push("  Generally dry conditions across most cities.");
  }
  L.push("");

  // ── Key Readings ──
  L.push("2. KEY READINGS");
  L.push("");
  for (const w of weather) {
    if (w.error) { L.push(`  ${w.city}: [No data]`); continue; }
    const f = w.forecast;
    L.push(`  ${w.city}: ${w.now.temp}°C, ${w.now.cond}, H:${w.now.hum}%, W:${w.now.wind}km/h`);
    L.push(`    3-day: ${f[0]?.lo}-${f[0]?.hi}°C ${f[0]?.rain}mm | ${f[1]?.lo}-${f[1]?.hi}°C ${f[1]?.rain}mm | ${f[2]?.lo}-${f[2]?.hi}°C ${f[2]?.rain}mm`);
  }
  L.push("");

  // ── Reservoir Status ──
  L.push("3. RESERVOIR STATUS");
  L.push("");
  if (reservoirs.table) {
    const keyNames = ["METTUR", "BHAVANISAGAR", "AMARAVATHI", "VAIGAI", "PAPANASAM", "PARAMBIKULAM", "ALIYAR"];
    const printed = new Set();

    for (const row of reservoirs.table) {
      if (row.length < 7) continue;
      const name = row[0], maxDepth = row[1], curLevel = row[3], inflow = row[5], outflow = row[6];
      const pct = maxDepth && parseFloat(maxDepth) > 0
        ? ((parseFloat(curLevel || "0") / parseFloat(maxDepth)) * 100).toFixed(0)
        : "?";
      const alert = parseInt(pct) >= 90 ? " ⚠️ NEAR FULL" : "";
      const isKey = keyNames.some(k => name.toUpperCase().includes(k));
      if (isKey && !printed.has(name)) {
        L.push(`  ${name}: ${curLevel}/${maxDepth}ft (${pct}%)  In:${inflow} Out:${outflow}${alert}`);
        printed.add(name);
      }
    }
    if (reservoirs.table.length > printed.size) {
      L.push(`  (${reservoirs.table.length - printed.size} more reservoirs tracked — see full data)`);
    }
  } else {
    L.push("  [Reservoir data unavailable]");
  }
  L.push("");

  // ── Alerts ──
  L.push("4. ALERTS & CONCERNS");
  L.push("");
  let foundAlert = false;

  for (const w of weather) {
    if (!w.error) {
      for (const f of w.forecast) {
        if (f.rain >= 20) {
          L.push(`  ${w.city}: ${f.date.slice(5)} has ${f.rain}mm rain forecast — potential waterlogging.`);
          foundAlert = true;
        }
      }
    }
  }

  if (reservoirs.table) {
    for (const row of reservoirs.table) {
      if (row.length < 7) continue;
      const name = row[0], maxDepth = row[1], curLevel = row[3];
      const pct = maxDepth && parseFloat(maxDepth) > 0
        ? (parseFloat(curLevel || "0") / parseFloat(maxDepth)) * 100
        : 0;
      if (pct >= 90 && !name.toUpperCase().includes("METTUR")) {
        L.push(`  ${name}: ${pct.toFixed(0)}% full — monitor closely.`);
        foundAlert = true;
      }
    }
  }

  const alertKeywords = ["flood", "alert", "warning", "orange", "red alert", "evacuat", "cyclone", "depression"];
  for (const n of news) {
    const lower = (n.title + " " + n.summary).toLowerCase();
    for (const kw of alertKeywords) {
      if (lower.includes(kw)) {
        L.push(`  NEWS: ${n.title}`);
        foundAlert = true;
        break;
      }
    }
  }

  if (!foundAlert) L.push("  No immediate alerts. Conditions are normal.");
  L.push("");

  // ── 3-Day Outlook ──
  L.push("5. 3-DAY OUTLOOK");
  L.push("");
  const rainDays = weather.reduce((sum, w) => {
    if (w.error) return sum;
    return sum + w.forecast.reduce((s, f) => s + (f.rain || 0), 0);
  }, 0);
  const avgRain = weather.filter(w => !w.error).length * 3 || 1;
  const intensity = rainDays / avgRain;
  if (intensity > 5) L.push("  Rain intensity increasing. Conditions may worsen — prepare for waterlogging.");
  else if (intensity > 2) L.push("  Moderate rain expected. Conditions likely stable.");
  else L.push("  Generally light rain or dry. Conditions expected to remain stable.");
  L.push("");

  return L.join("\n");
}

// ─── Generate Report ────────────────────────────────────────────────────────

export async function generateReport(weather, reservoirs, news) {
  // Reset Gemini stats before each report generation
  STATS.geminiCalls = 0;
  STATS.geminiOk = false;

  const text = await synthesize(weather, reservoirs, news);
  const alerts = checkAlerts(weather, reservoirs, news);

  return {
    text,
    date: today(),
    weather,
    reservoirs,
    news,
    alerts,
    geminiUsed: STATS.geminiOk,
  };
}
