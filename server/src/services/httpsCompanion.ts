import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import selfsigned from 'selfsigned';
import { isPortForbidden } from '../portAllocator.js';

const execFileAsync = promisify(execFile);

let activeHttpsHandle: HttpsCompanionHandle | null = null;

export function getActiveHttpsCompanion(): HttpsCompanionHandle | null {
  return activeHttpsHandle;
}

export async function isLocalCertTrusted(): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  try {
    const { stdout } = await execFileAsync('certutil', ['-user', '-verifystore', 'Root', 'LocalGravity LAN'], {
      timeout: 5000,
    });
    return /LocalGravity LAN/i.test(stdout || '');
  } catch {
    return false;
  }
}

export async function trustLocalCertOnHost(certPath: string): Promise<{ ok: boolean; message: string }> {
  if (process.platform !== 'win32') {
    return {
      ok: false,
      message: 'Automatic trust is supported on Windows. Download LocalGravity-LAN.crt and add it to your system keychain.',
    };
  }
  if (!fs.existsSync(certPath)) {
    return { ok: false, message: 'Certificate file not found on host.' };
  }
  try {
    await execFileAsync('certutil', ['-user', '-addstore', 'Root', certPath], {
      timeout: 60000,
    });
    const verified = await isLocalCertTrusted();
    return {
      ok: verified,
      message: verified
        ? 'Certificate trusted! Restart Chrome/Edge to see the secure padlock.'
        : 'Certificate install was cancelled or not confirmed.',
    };
  } catch (err: any) {
    return {
      ok: false,
      message: err?.stderr?.trim() || err?.message || 'Certificate installation cancelled or failed.',
    };
  }
}

export interface HttpsCompanionHandle {
  httpsPort: number;
  httpsLocalUrl: string;
  httpsLanUrl: string;
  certPath: string;
  keyPath: string;
  close: () => Promise<void>;
}

function collectLocalLanIpv4s(): string[] {
  const ips: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const addr of entries) {
      if (addr.family === 'IPv4' && !addr.internal && addr.address) {
        if (!ips.includes(addr.address)) ips.push(addr.address);
      }
    }
  }
  return ips;
}

async function ensureSelfSignedCert(certDir: string): Promise<{
  cert: string;
  key: string;
  certPath: string;
  keyPath: string;
  lanIps: string[];
}> {
  fs.mkdirSync(certDir, { recursive: true });
  const certPath = path.join(certDir, 'localgravity-cert.pem');
  const keyPath = path.join(certDir, 'localgravity-key.pem');
  const sansPath = path.join(certDir, 'sans.json');

  const lanIps = collectLocalLanIpv4s();
  const hostname = os.hostname();
  const desiredSans = {
    dns: Array.from(new Set(['localhost', hostname].filter(Boolean))).sort(),
    ips: Array.from(new Set(['127.0.0.1', ...lanIps])).sort(),
  };
  const desiredFingerprint = JSON.stringify(desiredSans);

  if (fs.existsSync(certPath) && fs.existsSync(keyPath) && fs.existsSync(sansPath)) {
    try {
      const existingFingerprint = fs.readFileSync(sansPath, 'utf-8').trim();
      if (existingFingerprint === desiredFingerprint) {
        return {
          cert: fs.readFileSync(certPath, 'utf-8'),
          key: fs.readFileSync(keyPath, 'utf-8'),
          certPath,
          keyPath,
          lanIps,
        };
      }
    } catch {}
  }

  const altNames: Array<{ type: 2 | 7; value?: string; ip?: string }> = [
    ...desiredSans.dns.map((d) => ({ type: 2 as const, value: d })),
    ...desiredSans.ips.map((ip) => ({ type: 7 as const, ip })),
  ];

  const attrs = [
    { name: 'commonName', value: 'LocalGravity LAN' },
    { name: 'organizationName', value: 'LocalGravity' },
  ];

  const generateFn = (selfsigned as any).generate || (selfsigned as any).default?.generate;
  const pems = await generateFn(attrs, {
    keySize: 2048,
    algorithm: 'sha256',
    notBeforeDate: new Date(Date.now() - 24 * 60 * 60 * 1000),
    notAfterDate: new Date(Date.now() + 820 * 24 * 60 * 60 * 1000),
    extensions: [
      { name: 'basicConstraints', cA: true },
      {
        name: 'keyUsage',
        keyCertSign: true,
        digitalSignature: true,
        keyEncipherment: true,
      },
      {
        name: 'extKeyUsage',
        serverAuth: true,
      },
      {
        name: 'subjectAltName',
        altNames,
      },
    ],
  });

  fs.writeFileSync(certPath, pems.cert, 'utf-8');
  fs.writeFileSync(keyPath, pems.private, 'utf-8');
  fs.writeFileSync(sansPath, desiredFingerprint, 'utf-8');

  return {
    cert: pems.cert,
    key: pems.private,
    certPath,
    keyPath,
    lanIps,
  };
}

/**
 * Starts a lightweight self-signed HTTPS + WSS reverse proxy forwarding cleanly
 * to the local Fastify HTTP daemon (e.g. 127.0.0.1:3390). This unlocks browser
 * secure-context APIs (microphone getUserMedia, WSS, clipboard) over LAN IPs
 * without needing Chrome insecure-origin flags.
 */
export async function startHttpsCompanion(options: {
  repoRoot: string;
  targetHttpPort: number;
  host?: string;
  preferredHttpsPort?: number;
}): Promise<HttpsCompanionHandle | null> {
  const preferredPort = Number(process.env.LG_HTTPS_PORT || options.preferredHttpsPort || 3443);
  if (isPortForbidden(preferredPort)) {
    console.warn(`[HttpsCompanion] Skipping forbidden HTTPS port ${preferredPort}`);
    return null;
  }

  const certDir = path.join(options.repoRoot, '.runtime', 'certs');
  const { cert, key, certPath, keyPath, lanIps } = await ensureSelfSignedCert(certDir);

  const server = https.createServer({ key, cert }, (req, res) => {
    const proxyReq = http.request(
      {
        hostname: '127.0.0.1',
        port: options.targetHttpPort,
        path: req.url || '/',
        method: req.method || 'GET',
        headers: {
          ...req.headers,
          'x-forwarded-proto': 'https',
        },
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
      }
    );

    proxyReq.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain' });
      }
      res.end('LocalGravity HTTPS proxy error');
    });

    req.pipe(proxyReq);
  });

  // Transparent TCP tunnel for WebSocket upgrades (/ws/sync, /ws/gemini-live, etc.)
  server.on('upgrade', (req, clientSocket, head) => {
    const upstream = net.connect(options.targetHttpPort, '127.0.0.1', () => {
      const headerLines: string[] = [
        `${req.method || 'GET'} ${req.url || '/'} HTTP/${req.httpVersion || '1.1'}`,
      ];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        headerLines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      }
      headerLines.push('', '');
      upstream.write(headerLines.join('\r\n'));
      if (head && head.length > 0) upstream.write(head);

      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });

    const cleanup = () => {
      try {
        upstream.destroy();
      } catch {}
      try {
        clientSocket.destroy();
      } catch {}
    };
    upstream.on('error', cleanup);
    clientSocket.on('error', cleanup);
  });

  const bindHost = options.host || '0.0.0.0';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(preferredPort, bindHost, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const primaryLanIp = lanIps[0] || '127.0.0.1';
  const handle: HttpsCompanionHandle = {
    httpsPort: preferredPort,
    httpsLocalUrl: `https://localhost:${preferredPort}`,
    httpsLanUrl: `https://${primaryLanIp}:${preferredPort}`,
    certPath,
    keyPath,
    close: () =>
      new Promise<void>((resolve) => {
        if (activeHttpsHandle === handle) activeHttpsHandle = null;
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
      }),
  };
  activeHttpsHandle = handle;
  return handle;
}
