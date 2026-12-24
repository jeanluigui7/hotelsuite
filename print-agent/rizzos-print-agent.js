#!/usr/bin/env node
/**
 * RIZZOS Print Bridge — local print agent (PoC).
 *
 * Runs on the reception PC (as a SYSTEM scheduled task, see install.ps1). It connects OUTBOUND to
 * the PMS over HTTPS, long-polls the print queue and sends each job (raw ESC/POS bytes) to a printer:
 *   - Windows printer name  → Windows spooler in RAW mode (USB printers, e.g. Epson TM-T20III)
 *   - "tcp://IP:9100"       → straight to a network printer (Ethernet models)
 *
 * No dependencies: Node 18+ only. Usage:
 *   node rizzos-print-agent.js            run the bridge (reads config.json)
 *   node rizzos-print-agent.js --list     list the Windows printers
 *   node rizzos-print-agent.js --test "EPSON TM-T20III Receipt"   local test ticket (no server)
 */
'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const VERSION = '0.1.0';
const DIR = __dirname;
const CONFIG_FILE = path.join(DIR, 'config.json');
const DATA_DIR = path.join(DIR, 'data');
const LOG_DIR = path.join(DIR, 'logs');
const JOURNAL_FILE = path.join(DATA_DIR, 'printed.json');
const LOG_FILE = path.join(LOG_DIR, 'agent.log');
const STATUS_PORT = 17811; // local status page + single-instance lock (127.0.0.1 only)
const HEARTBEAT_MS = 30_000;
const JOURNAL_MAX = 1000;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(LOG_DIR, { recursive: true });

// ───────────────────────── logging ─────────────────────────
function log(level, msg, extra) {
  const line = `${new Date().toISOString()} [${level}] ${msg}${extra ? ' ' + JSON.stringify(extra) : ''}\n`;
  process.stdout.write(line);
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) {
      fs.renameSync(LOG_FILE, path.join(LOG_DIR, 'agent.old.log'));
    }
    fs.appendFileSync(LOG_FILE, line);
  } catch {
    /* logging must never crash the agent */
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

// ───────────────────────── printers (Windows) ─────────────────────────
// A single PowerShell process (print-worker.ps1) stays loaded: starting PowerShell per job costs
// several seconds; through the worker a job takes milliseconds. It is restarted if it dies or hangs.
const b64 = (t) => Buffer.from(String(t), 'utf8').toString('base64');
const unb64 = (t) => Buffer.from(String(t || ''), 'base64').toString('utf8');

class PrintWorker {
  constructor() { this.proc = null; this.ready = null; this.pending = new Map(); this.seq = 0; this.stopping = false; }

  start() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(DIR, 'print-worker.ps1')], { windowsHide: true });
      this.proc = proc;
      let buf = '';
      let started = false;
      const bootTimer = setTimeout(() => { if (!started) { proc.kill(); reject(new Error('El proceso de impresión no arrancó')); } }, 60_000);
      proc.stdout.on('data', (d) => {
        buf += d.toString('latin1');
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).replace(/\r$/, '');
          buf = buf.slice(i + 1);
          if (line === 'READY') { started = true; clearTimeout(bootTimer); resolve(); continue; }
          const [id, status, data] = line.split('\t');
          const job = this.pending.get(id);
          if (!job) continue;
          this.pending.delete(id);
          clearTimeout(job.timer);
          if (status === 'OK') job.resolve(data ? unb64(data) : '');
          else job.reject(new Error(unb64(data) || 'Error de impresión'));
        }
      });
      proc.stderr.on('data', (d) => log('WARN', 'print-worker', { e: d.toString().trim().slice(0, 300) }));
      proc.on('exit', (code) => {
        if (!this.stopping) log('WARN', 'El proceso de impresión terminó; se reiniciará con el próximo trabajo', { code });
        clearTimeout(bootTimer);
        if (!started) reject(new Error('El proceso de impresión terminó al arrancar'));
        for (const job of this.pending.values()) { clearTimeout(job.timer); job.reject(new Error('El proceso de impresión se reinició')); }
        this.pending.clear();
        this.proc = null;
        this.ready = null;
      });
    });
    return this.ready;
  }

  async call(parts, timeoutMs = 30_000) {
    await this.start();
    const id = String(++this.seq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('La impresora no respondió a tiempo'));
        if (this.proc) this.proc.kill(); // a hung spooler call: start a fresh worker next time
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write([parts[0], id, ...parts.slice(1)].join('\t') + '\n');
    });
  }

  stop() { this.stopping = true; if (this.proc) this.proc.kill(); }
}
const worker = new PrintWorker();

async function listPrinters() {
  if (process.platform !== 'win32') return [];
  const json = await worker.call(['LIST'], 60_000);
  const parsed = json ? JSON.parse(json) : [];
  return (Array.isArray(parsed) ? parsed : [parsed]).map((p) => ({
    name: String(p.name),
    port: p.port ? String(p.port) : undefined,
    driver: p.driver ? String(p.driver) : undefined,
    status: p.status ? String(p.status) : undefined,
  }));
}

function printTcp(target, bytes) {
  const m = /^tcp:\/\/([^:/]+)(?::(\d+))?/i.exec(target);
  if (!m) return Promise.reject(new Error(`Destino TCP inválido: ${target}`));
  const host = m[1];
  const port = Number(m[2] || 9100);
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    sock.setTimeout(15_000);
    sock.on('connect', () => sock.end(bytes));
    sock.on('timeout', () => { sock.destroy(); reject(new Error(`Sin respuesta de ${host}:${port}`)); });
    sock.on('error', (e) => reject(new Error(`No se pudo conectar con ${host}:${port} (${e.code || e.message})`)));
    sock.on('close', (hadError) => { if (!hadError) resolve(); });
  });
}

async function printWindows(printer, bytes, docName) {
  const tmp = path.join(DATA_DIR, `job-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
  fs.writeFileSync(tmp, bytes);
  try {
    await worker.call(['PRINT', b64(printer), b64(tmp), b64(docName)]);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

async function sendToPrinter(printer, bytes, docName) {
  if (!printer) throw new Error('No hay impresora asignada (configure la impresora predeterminada del puente)');
  if (/^tcp:\/\//i.test(printer)) return printTcp(printer, bytes);
  if (process.platform !== 'win32') throw new Error('La impresión por nombre requiere Windows; use tcp://IP:9100');
  return printWindows(printer, bytes, docName);
}

/** Small local test ticket (ESC/POS, WPC1252) — used by --test, independent of the server. */
function localTestBytes() {
  const enc = (s) => Buffer.from(s, 'latin1');
  return Buffer.concat([
    Buffer.from([0x1b, 0x40, 0x1b, 0x74, 16, 0x1b, 0x61, 1, 0x1d, 0x21, 0x11]),
    enc('RIZZOS PMS\n'),
    Buffer.from([0x1d, 0x21, 0x00]),
    enc('Prueba local del puente de impresión\n'),
    enc(`${new Date().toLocaleString('es-PE')}\n`),
    enc(`Equipo: ${os.hostname()}\n`),
    enc('á é í ó ú ñ Ñ ¿? ¡!\n'),
    Buffer.from([0x1b, 0x61, 0, 0x1d, 0x56, 66, 3]),
  ]);
}

// ───────────────────────── server API ─────────────────────────
const config = readJson(CONFIG_FILE, {});
const state = {
  version: VERSION,
  startedAt: new Date().toISOString(),
  connected: false,
  lastContactAt: null,
  lastError: null,
  serverDefaultPrinter: null,
  printed: 0,
  failed: 0,
  lastJob: null,
};

async function api(method, route, body, timeoutMs = 20_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(String(config.server).replace(/\/+$/, '') + route, {
      method,
      headers: { 'content-type': 'application/json', 'x-print-agent-token': String(config.token || '') },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = (json && json.error && json.error.message) || `HTTP ${res.status}`;
      const e = new Error(msg);
      e.status = res.status;
      throw e;
    }
    state.connected = true;
    state.lastContactAt = new Date().toISOString();
    return json ? json.data : null;
  } finally {
    clearTimeout(timer);
  }
}

// ───────────────────────── journal (no duplicates) ─────────────────────────
// Ids of jobs already printed by THIS PC. If the server re-sends a job (e.g. our confirmation was
// lost on the network), we just confirm it again instead of printing it twice.
const journal = new Set(readJson(JOURNAL_FILE, []));
function remember(id) {
  journal.add(id);
  const ids = [...journal].slice(-JOURNAL_MAX);
  journal.clear();
  ids.forEach((x) => journal.add(x));
  try { fs.writeFileSync(JOURNAL_FILE, JSON.stringify(ids)); } catch (e) { log('WARN', 'No se pudo guardar el diario', { e: e.message }); }
}

async function ack(id, ok, error) {
  for (let i = 0; i < 5; i++) {
    try {
      await api('POST', `/api/print-agent/jobs/${encodeURIComponent(id)}/ack`, ok ? { ok: true } : { ok: false, error });
      return;
    } catch (e) {
      log('WARN', 'Confirmación fallida, reintentando', { id, e: e.message });
      await sleep(2000 * (i + 1));
    }
  }
  // Give up: the server will re-send it after its timeout and the journal will avoid a reprint.
}

async function handleJob(job) {
  const printer = job.printer || config.defaultPrinter || state.serverDefaultPrinter || '';
  state.lastJob = { id: job.id, title: job.title, printer, at: new Date().toISOString() };
  if (journal.has(job.id)) {
    log('INFO', 'Trabajo ya impreso antes; solo se confirma', { id: job.id });
    return ack(job.id, true);
  }
  if (job.format !== 'ESCPOS') return ack(job.id, false, `Formato no soportado: ${job.format}`);
  const bytes = Buffer.from(job.payload, 'base64');
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await sendToPrinter(printer, bytes, `RIZZOS ${job.title || job.kind}`);
      remember(job.id);
      state.printed++;
      log('INFO', 'Impreso', { id: job.id, kind: job.kind, printer });
      return ack(job.id, true);
    } catch (e) {
      lastErr = e;
      log('WARN', `Fallo de impresión (intento ${attempt}/3)`, { id: job.id, printer, e: e.message });
      if (attempt < 3) await sleep(3000);
    }
  }
  state.failed++;
  return ack(job.id, false, lastErr ? lastErr.message : 'Error de impresión');
}

async function heartbeatLoop() {
  for (;;) {
    try {
      const printers = await listPrinters().catch((e) => {
        log('WARN', 'No se pudieron listar las impresoras', { e: e.message });
        return [];
      });
      const r = await api('POST', '/api/print-agent/heartbeat', { version: VERSION, hostname: os.hostname(), printers });
      state.serverDefaultPrinter = r ? r.defaultPrinter : null;
      state.lastError = null;
    } catch (e) {
      state.connected = false;
      state.lastError = e.message;
      log('WARN', 'Heartbeat fallido', { e: e.message });
    }
    await sleep(HEARTBEAT_MS);
  }
}

async function pollLoop() {
  let backoff = 2000;
  let resume = true; // first successful pull after start: recover jobs a previous run left unconfirmed
  for (;;) {
    try {
      const jobs = (await api('GET', `/api/print-agent/jobs?wait=25${resume ? '&resume=1' : ''}`, null, 40_000)) || [];
      resume = false;
      backoff = 2000;
      for (const job of jobs) await handleJob(job);
    } catch (e) {
      state.connected = false;
      state.lastError = e.message;
      log('WARN', 'Sin conexión con el PMS; reintentando', { e: e.message, inMs: backoff });
      await sleep(e.status === 401 ? 60_000 : backoff);
      backoff = Math.min(backoff * 2, 60_000);
    }
  }
}

/** Local status page (http://127.0.0.1:17811/status) that doubles as a single-instance lock. */
function startStatusServer() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ...state, server: config.server, defaultPrinter: config.defaultPrinter || null }, null, 2));
    });
    srv.once('error', reject);
    srv.listen(STATUS_PORT, '127.0.0.1', () => resolve(srv));
  });
}

// ───────────────────────── entry point ─────────────────────────
async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--list') {
    console.table(await listPrinters());
    worker.stop();
    return;
  }
  if (args[0] === '--test') {
    const printer = args[1] || config.defaultPrinter;
    await sendToPrinter(printer, localTestBytes(), 'RIZZOS prueba local');
    console.log(`Prueba enviada a: ${printer}`);
    worker.stop();
    return;
  }

  if (!config.server || !config.token) {
    log('ERROR', 'Falta config.json con "server" y "token" (ver config.example.json)');
    process.exit(1);
  }
  try {
    await startStatusServer();
  } catch (e) {
    if (e.code === 'EADDRINUSE') {
      log('INFO', 'El puente ya está en ejecución; esta instancia se cierra');
      return;
    }
    throw e;
  }
  log('INFO', `RIZZOS Print Bridge ${VERSION} iniciado`, { server: config.server, host: os.hostname() });
  void heartbeatLoop();
  void pollLoop();
}

process.on('unhandledRejection', (e) => log('ERROR', 'Promesa no controlada', { e: String(e && e.message ? e.message : e) }));
process.on('uncaughtException', (e) => {
  log('ERROR', 'Excepción no controlada; el programador de tareas reiniciará el puente', { e: e.message });
  process.exit(1);
});

main().catch((e) => {
  log('ERROR', e.message);
  worker.stop();
  process.exit(1);
});
