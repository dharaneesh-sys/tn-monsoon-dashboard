#!/usr/bin/env bun
/**
 * Monsoon Situation Report Agent — CLI
 * ======================================
 * Generates a daily 1-page briefing on Tamil Nadu's monsoon situation.
 *
 * Uses monsoon-lib.mjs for all data fetching and report generation.
 *
 * Usage: bun monsoon-report.mjs                        # save to ./reports/YYYY-MM-DD.md
 *        bun monsoon-report.mjs --stdout                # print only
 *        bun monsoon-report.mjs --json                  # JSON output to stdout
 *        bun monsoon-report.mjs --json --save           # JSON to stdout + file
 *        bun monsoon-report.mjs --verbose               # debug logging
 *
 * Data sources (all free, no API keys):
 *   - Open-Meteo: weather forecast (free, 10K calls/day, no key)
 *   - TN Agriculture Dept: official reservoir levels (govt site, daily updates)
 *   - The Hindu / TOI / NDTV RSS: monsoon headlines
 *   - Google Gemini 2.0 Flash: synthesis (free tier key, 1 call/day)
 */

"use strict";

import {
  CONFIG,
  setVerbose,
  fetchWeather,
  fetchReservoirs,
  fetchNews,
  generateReport,
  checkAlerts,
} from "./monsoon-lib.mjs";

// ─── CLI Helpers ─────────────────────────────────────────────────────────────

function log(...args) {
  if (process.argv.includes("--verbose")) console.error("[M]", ...args);
}

function today() { return new Date().toISOString().slice(0, 10); }

function generateSummary(report) {
  const { weather, reservoirs, alerts } = report;

  // Weather summary
  const rainCities = weather.filter(w => !w.error && w.forecast.some(f => (f.rain || 0) > 0));
  const parts = [];

  if (rainCities.length > 0) {
    const maxRain = rainCities.reduce((best, w) => {
      const total = w.forecast.reduce((s, f) => s + (f.rain || 0), 0);
      return total > best.total ? { city: w.city, total } : best;
    }, { city: "", total: 0 });
    parts.push(`Rain expected across ${rainCities.length} cities, heaviest in ${maxRain.city} (${maxRain.total.toFixed(1)}mm over 3 days).`);
  } else {
    parts.push("Generally dry conditions across Tamil Nadu.");
  }

  // Reservoir summary
  if (reservoirs.table && reservoirs.table.length > 0) {
    const highRes = reservoirs.table.filter(row => {
      if (row.length < 7) return false;
      const pct = parseFloat(row[1]) > 0
        ? (parseFloat(row[3] || "0") / parseFloat(row[1])) * 100
        : 0;
      return pct > 85;
    });
    if (highRes.length > 0) {
      parts.push(`${highRes.length} reservoir(s) are above 85% capacity and being monitored closely.`);
    }
  }

  // Alert summary
  const criticalAlerts = alerts.filter(a => a.severity === "critical");
  if (criticalAlerts.length > 0) {
    parts.push(`${criticalAlerts.length} critical alert(s) in effect — ${criticalAlerts[0].title}.`);
  }

  return parts.join(" ") || "No significant weather events to report.";
}

// ─── MAIN ───────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const onlyStdout = args.includes("--stdout");
  const jsonMode = args.includes("--json");
  const jsonSave = jsonMode && args.includes("--save");

  // Pass verbose flag to library
  if (args.includes("--verbose")) setVerbose(true);

  // Handle --output-dir
  const idx = args.indexOf("--output-dir");
  if (idx >= 0 && idx < args.length - 1) CONFIG.outputDir = args[idx + 1];

  log("Starting...");
  const t0 = Date.now();

  // Fetch all 3 data sources in parallel
  const [weather, reservoirs, news] = await Promise.all([
    fetchWeather(),
    fetchReservoirs(),
    fetchNews(),
  ]);

  log(`Data: ${weather.length} cities, ${reservoirs.table?.length || 0} reservoir rows, ${news.length} news items`);

  // Generate report
  const report = await generateReport(weather, reservoirs, news);
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  // ── JSON mode ──
  if (jsonMode) {
    const jsonOutput = {
      date: report.date,
      weather: report.weather,
      reservoirs: report.reservoirs,
      news: report.news,
      alerts: report.alerts,
      report_text: report.text,
      summary: generateSummary(report),
    };

    console.log(JSON.stringify(jsonOutput, null, 2));

    if (jsonSave) {
      const dir = CONFIG.outputDir.replace(/^~/, process.env.HOME || "/home/dinusus");
      const { mkdir, writeFile } = await import("fs/promises");
      await mkdir(dir, { recursive: true }).catch(() => {});
      const path = `${dir}/${report.date}.json`;
      await writeFile(path, JSON.stringify(jsonOutput, null, 2), "utf-8");
      console.error(`JSON report → ${path}`);
    }
    return;
  }

  // ── Text mode ──
  const footer = [
    "",
    "---",
    `Generated: ${new Date().toISOString()} | ${elapsed}s | ${report.geminiUsed ? 1 : 0} Gemini call(s)`,
    `Sources: Open-Meteo + TN Agriculture Dept + RSS`,
  ].join("\n");

  // Save to file (unless --stdout)
  if (!onlyStdout) {
    const dir = CONFIG.outputDir.replace(/^~/, process.env.HOME || "/home/dinusus");
    const { mkdir, writeFile } = await import("fs/promises");
    await mkdir(dir, { recursive: true }).catch(() => {});
    const path = `${dir}/${report.date}.md`;
    await writeFile(path, report.text + footer, "utf-8");
    console.log(`Report → ${path}`);
  }

  // Print to stdout
  console.log("\n" + report.text + footer);
}

main().catch(err => { console.error("FATAL:", err.message); process.exit(1); });
