import { spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import express, { Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';

const PORT = Number(process.env.APP_PORT ?? process.env.DEFAULT_APP_PORT ?? 3000);
const CONTROL_PLANE_PORT = Number(process.env.CONTROL_PLANE_PORT ?? 8000);
const RAW_PY_PORT = Number(process.env.API_PORT ?? 18000);
const PY_HOST = '127.0.0.1';
const PY_PORT =
  !Number.isFinite(RAW_PY_PORT) || RAW_PY_PORT <= 0 || RAW_PY_PORT === CONTROL_PLANE_PORT || RAW_PY_PORT === PORT
    ? 18000
    : RAW_PY_PORT;
const BACKEND_DIR = path.resolve(process.cwd(), 'backend');
const VENV_UVICORN = path.join(BACKEND_DIR, '.venv', 'bin', 'uvicorn');

let pyProc: ChildProcess | null = null;
let backendStarting = false;

function isBackendHealthy(): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(
      { host: PY_HOST, port: PY_PORT, path: '/api/health', timeout: 800 },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensurePythonBackend(): Promise<void> {
  if (backendStarting) return;
  backendStarting = true;
  try {
    if (await isBackendHealthy()) {
      console.log(`[FleetPulse] Python FastAPI backend already running on http://${PY_HOST}:${PY_PORT}`);
      return;
    }

    const executable = fs.existsSync(VENV_UVICORN) ? VENV_UVICORN : 'uvicorn';
    console.log(`[FleetPulse] Starting Python FastAPI backend on http://${PY_HOST}:${PY_PORT}...`);

    const proc = spawn(
      executable,
      ['app.main:app', '--host', PY_HOST, '--port', String(PY_PORT)],
      {
        cwd: BACKEND_DIR,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, API_PORT: String(PY_PORT) },
      }
    );
    pyProc = proc;

    proc.on('error', (err) => {
      console.error(`[FastAPI] Failed to launch ${executable}: ${err.message}`);
      if (pyProc === proc) pyProc = null;
    });

    proc.stdout?.on('data', (chunk: Buffer) => {
      const msg = chunk.toString().trim();
      if (msg) console.log(`[FastAPI] ${msg}`);
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      const msg = chunk.toString().trim();
      if (msg) console.error(`[FastAPI] ${msg}`);
    });
    proc.on('exit', (code) => {
      console.log(`[FastAPI] Process exited with code ${code}`);
      if (pyProc === proc) pyProc = null;
    });

    // Poll briefly until ready (non-blocking for Express startup)
    const start = Date.now();
    while (Date.now() - start < 25000) {
      if (!pyProc) return;
      if (await isBackendHealthy()) {
        console.log(`[FleetPulse] FastAPI backend ready on http://${PY_HOST}:${PY_PORT}.`);
        return;
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    console.warn('[FleetPulse] FastAPI backend did not respond within 25s; proxy will continue forwarding.');
  } finally {
    backendStarting = false;
  }
}

function proxyToFastAPI(req: Request, res: Response): void {
  const options: http.RequestOptions = {
    host: PY_HOST,
    port: PY_PORT,
    path: req.originalUrl,
    method: req.method,
    headers: {
      ...req.headers,
      host: `${PY_HOST}:${PY_PORT}`,
    },
  };

  const proxyReq = http.request(options, (proxyRes) => {
    res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
    proxyRes.pipe(res, { end: true });
  });

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.status(503).json({
        detail: 'FleetPulse Python backend is starting or unavailable.',
        error: err.message,
      });
    }
  });

  req.pipe(proxyReq, { end: true });
}

function cleanup(): void {
  if (pyProc && !pyProc.killed) {
    pyProc.kill('SIGTERM');
    pyProc = null;
  }
}

process.on('SIGINT', () => {
  cleanup();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanup();
  process.exit(0);
});
process.on('exit', cleanup);

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');

  // Expose only the public browser-scoped Google Maps JS key at runtime
  // (never private secrets) so prebuilt bundles still resolve runtime-injected keys.
  app.get('/runtime-config.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawKey = (
      process.env.VITE_GOOGLE_MAPS_API_KEY ||
      process.env.GOOGLE_MAPS_API_KEY ||
      ''
    ).trim();
    const googleMapsApiKey =
      rawKey && rawKey !== 'MY_GOOGLE_MAPS_API_KEY' && rawKey !== 'YOUR_API_KEY'
        ? rawKey
        : '';
    res.json({ googleMapsApiKey });
  });

  // Proxy all FastAPI routes, OpenAPI schema, and Swagger UI docs
  app.use(['/api', '/docs', '/redoc', '/openapi.json'], (req, res) => {
    proxyToFastAPI(req, res);
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[FleetPulse] Full-stack server listening on http://localhost:${PORT} (FastAPI proxy -> http://${PY_HOST}:${PY_PORT})`);
    void ensurePythonBackend();
  });
}

startServer().catch((err) => {
  console.error('[FleetPulse] Failed to start server:', err);
  cleanup();
  process.exit(1);
});
