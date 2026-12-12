import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function findCscExe() {
  const candidates = [
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('Could not locate .NET Framework v4.0 csc.exe compiler.');
}

function trySyncCopy(src, dst) {
  try {
    fs.copyFileSync(src, dst);
    return true;
  } catch (err) {
    if (err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES')) {
      console.warn(`[build_tray] Skipped syncing ${dst} (currently running/locked).`);
      return false;
    }
    throw err;
  }
}

const sourcePath = path.join(rootDir, 'tray', 'LocalGravityTray.cs');
const iconPath = path.join(rootDir, 'client', 'src-tauri', 'icons', 'icon.ico');
const tauriResourceExe = path.join(rootDir, 'client', 'src-tauri', 'resources', 'LocalGravityTray.exe');
const outTrayExe = path.join(rootDir, 'tray', 'LocalGravityTray.exe');
const legacyTrayExe = path.join(rootDir, 'tray', 'tray.exe');

if (!fs.existsSync(sourcePath)) {
  throw new Error(`Tray source not found: ${sourcePath}`);
}

fs.mkdirSync(path.dirname(tauriResourceExe), { recursive: true });
const cscExe = findCscExe();
const args = [
  '/nologo',
  '/target:winexe',
  '/optimize+',
  `/out:${tauriResourceExe}`,
  '/r:System.Windows.Forms.dll',
  '/r:System.Drawing.dll',
  '/r:System.dll',
];
if (fs.existsSync(iconPath)) {
  args.push(`/win32icon:${iconPath}`);
}
args.push(sourcePath);

console.log('[build_tray] Compiling LocalGravityTray.cs...');
execFileSync(cscExe, args, { stdio: 'inherit' });

trySyncCopy(tauriResourceExe, outTrayExe);
trySyncCopy(tauriResourceExe, legacyTrayExe);

const sizeKb = (fs.statSync(tauriResourceExe).size / 1024).toFixed(1);
console.log(`[build_tray] Built ${tauriResourceExe} (${sizeKb} KB)`);
