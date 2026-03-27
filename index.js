/**
 * OBS Watchdog
 * Monitors OBS via WebSocket and restarts the stream if it goes offline.
 */

const OBSWebSocket = require("obs-websocket-js").default;

// --- Configuration ---
const OBS_HOST             = process.env.OBS_HOST             || "localhost";
const OBS_PORT             = parseInt(process.env.OBS_PORT             || "4455",  10);
const OBS_PASSWORD         = process.env.OBS_PASSWORD         || "";
const CHECK_INTERVAL_MS    = parseInt(process.env.CHECK_INTERVAL_MS    || "10000", 10);
const RECONNECT_BASE_MS    = parseInt(process.env.RECONNECT_BASE_MS    || "5000",  10);
const RECONNECT_MAX_MS     = parseInt(process.env.RECONNECT_MAX_MS     || "60000", 10);
const START_RETRY_LIMIT    = parseInt(process.env.START_RETRY_LIMIT    || "3",     10);
const START_RETRY_DELAY_MS = parseInt(process.env.START_RETRY_DELAY_MS || "5000",  10);
// ---------------------

const obs = new OBSWebSocket();
let connected        = false;
let checkTimer       = null;
let reconnectTimer   = null;
let reconnectAttempt = 0;
let startRetryCount  = 0;
let startRetryTimer  = null;

// ── Logging ──────────────────────────────────────────────────────────────────

function log(level, msg) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] [${level}] ${msg}`);
}
const info  = (m) => log("INFO ", m);
const warn  = (m) => log("WARN ", m);
const error = (m) => log("ERROR", m);

// ── Exponential back-off reconnect ───────────────────────────────────────────

function reconnectDelay() {
  // 5s, 10s, 20s, 40s … capped at RECONNECT_MAX_MS
  return Math.min(RECONNECT_BASE_MS * Math.pow(2, reconnectAttempt), RECONNECT_MAX_MS);
}

function scheduleReconnect() {
  clearInterval(checkTimer);
  clearTimeout(reconnectTimer);
  clearTimeout(startRetryTimer);
  checkTimer = null;

  const delay = reconnectDelay();
  reconnectAttempt++;
  warn(`OBS unreachable. Reconnect attempt #${reconnectAttempt} in ${delay / 1000}s …`);
  reconnectTimer = setTimeout(connect, delay);
}

async function connect() {
  clearTimeout(reconnectTimer);
  const url = `ws://${OBS_HOST}:${OBS_PORT}`;
  info(`Connecting to OBS at ${url} …`);
  try {
    await obs.connect(url, OBS_PASSWORD || undefined);
    // on success, reconnectAttempt is reset inside the "Identified" handler
  } catch (err) {
    // Distinguish common failure reasons for clearer log output
    const msg = err.message || String(err);
    if (msg.includes("ECONNREFUSED")) {
      warn("OBS is not running or WebSocket server is disabled.");
    } else if (msg.includes("4009") || msg.toLowerCase().includes("authentication")) {
      error("Authentication failed — check OBS_PASSWORD.");
    } else {
      warn(`Connection error: ${msg}`);
    }
    scheduleReconnect();
  }
}

// ── Stream watchdog ───────────────────────────────────────────────────────────

async function tryStartStream() {
  try {
    info(`Sending StartStream command (attempt ${startRetryCount + 1}/${START_RETRY_LIMIT}) …`);
    await obs.call("StartStream");
    info("StartStream accepted by OBS.");
    startRetryCount = 0;
  } catch (err) {
    const msg = err.message || String(err);
    // OBS error code 500 = already streaming
    if (msg.includes("500") || msg.toLowerCase().includes("already")) {
      info("Stream is already active (race condition). OK.");
      startRetryCount = 0;
      return;
    }
    startRetryCount++;
    error(`StartStream failed: ${msg}`);
    if (startRetryCount < START_RETRY_LIMIT) {
      warn(`Retrying StartStream in ${START_RETRY_DELAY_MS / 1000}s …`);
      startRetryTimer = setTimeout(tryStartStream, START_RETRY_DELAY_MS);
    } else {
      error(`StartStream failed ${START_RETRY_LIMIT} times. Will retry on next check cycle.`);
      startRetryCount = 0;
    }
  }
}

async function checkStream() {
  if (!connected) return;
  try {
    const { outputActive, outputReconnecting } = await obs.call("GetStreamStatus");

    if (outputActive) {
      info("Stream is LIVE.");
      startRetryCount = 0;
    } else if (outputReconnecting) {
      warn("Stream is reconnecting — waiting for OBS to recover …");
    } else {
      warn("Stream is NOT active.");
      if (startRetryCount === 0) {
        await tryStartStream();
      } else {
        warn("StartStream retry already in progress — skipping this cycle.");
      }
    }
  } catch (err) {
    error(`GetStreamStatus failed: ${err.message}`);
    // If the call failed, the connection may be stale — let the error/close event handle it.
  }
}

// ── OBS WebSocket events ──────────────────────────────────────────────────────

obs.on("ConnectionOpened", () => {
  info("WebSocket connection opened.");
});

obs.on("Identified", () => {
  connected        = true;
  reconnectAttempt = 0;
  startRetryCount  = 0;
  info(`Authenticated. Watchdog active — checking every ${CHECK_INTERVAL_MS / 1000}s.`);
  checkStream();
  checkTimer = setInterval(checkStream, CHECK_INTERVAL_MS);
});

obs.on("ConnectionClosed", (err) => {
  if (!connected) return; // already handling reconnect
  const reason = err?.message || err?.code || "unknown reason";
  warn(`Connection closed (${reason}). Will reconnect …`);
  connected = false;
  scheduleReconnect();
});

obs.on("ConnectionError", (err) => {
  const reason = err?.message || String(err);
  warn(`Connection error (${reason}).`);
  connected = false;
  scheduleReconnect();
});

// Optionally log OBS stream state-change events for visibility
obs.on("StreamStateChanged", ({ outputActive, outputState }) => {
  if (outputActive) {
    info(`OBS event: stream started (state=${outputState}).`);
    startRetryCount = 0;
  } else {
    warn(`OBS event: stream stopped (state=${outputState}).`);
    // Only trigger an immediate check when stream fully stopped, not during transitions
    if (outputState === "OBS_STREAM_STOPPED") {
      clearTimeout(startRetryTimer);
      startRetryCount = 0;
      setTimeout(checkStream, 2000); // small delay to let OBS settle
    }
  }
});

// ── Graceful shutdown ─────────────────────────────────────────────────────────

async function shutdown(signal) {
  info(`Received ${signal}. Shutting down watchdog …`);
  clearInterval(checkTimer);
  clearTimeout(reconnectTimer);
  clearTimeout(startRetryTimer);
  if (connected) {
    try { await obs.disconnect(); } catch (_) {}
  }
  process.exit(0);
}

process.on("SIGINT",  () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

// ── Start ─────────────────────────────────────────────────────────────────────

info("OBS Watchdog starting …");
info(`Target: ws://${OBS_HOST}:${OBS_PORT} | Check interval: ${CHECK_INTERVAL_MS / 1000}s | StartStream retries: ${START_RETRY_LIMIT}`);
connect();
