import { app, net } from 'electron';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Auto-actualización de yt-dlp.
// YouTube cambia seguido, así que descargamos la última versión del binario a
// una carpeta escribible (userData) y la usamos en lugar del binario incluido.
// Si algo falla, seguimos usando el binario empaquetado.

const RELEASE_API = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';
const DOWNLOAD_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
const CHECKSUM_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS';
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000; // revisar como máximo 1 vez al día
const USER_AGENT = 'FreeTube-by-ChristoTech';

const getBundledPath = () =>
  path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'yt-dlp.exe');

const getUpdateDir = () => path.join(app.getPath('userData'), 'bin');
const getStatePath = () => path.join(app.getPath('userData'), 'ytdlp-update.json');

const readState = () => {
  try {
    return JSON.parse(fs.readFileSync(getStatePath(), 'utf8'));
  } catch {
    return {};
  }
};

const writeState = (state) => {
  try {
    fs.mkdirSync(path.dirname(getStatePath()), { recursive: true });
    fs.writeFileSync(getStatePath(), JSON.stringify(state, null, 2));
  } catch (error) {
    console.error('No se pudo guardar el estado del updater de yt-dlp:', error);
  }
};

/**
 * Devuelve la ruta del yt-dlp que debemos usar: el actualizado si existe,
 * o el que viene incluido con la app.
 */
export const getYtDlpPath = () => {
  const state = readState();
  if (state.file) {
    const updatedPath = path.join(getUpdateDir(), state.file);
    if (fs.existsSync(updatedPath)) {
      return updatedPath;
    }
  }
  return getBundledPath();
};

const parseVersion = (version) =>
  String(version || '')
    .replace(/^v/i, '')
    .split(/[.\-+]/)
    .map((part) => (/^\d+$/.test(part) ? Number(part) : 0));

// Compara versiones tipo 2026.08.19. Devuelve >0 si a es más nueva que b.
const compareVersions = (a, b) => {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const length = Math.max(pa.length, pb.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

const getBinaryVersion = (binaryPath) =>
  new Promise((resolve) => {
    let finished = false;
    const finish = (value) => {
      if (!finished) {
        finished = true;
        resolve(value);
      }
    };

    try {
      const child = spawn(binaryPath, ['--version'], { windowsHide: true });
      let output = '';

      child.stdout.on('data', (data) => {
        output += data.toString();
      });
      child.on('error', () => finish(null));
      child.on('close', (code) => {
        finish(code === 0 ? output.trim().split(/\r?\n/)[0] : null);
      });

      const timeout = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignorar
        }
        finish(null);
      }, 15000);
      timeout.unref?.();
    } catch {
      finish(null);
    }
  });

const fetchOk = async (url, options = {}) => {
  const response = await net.fetch(url, {
    ...options,
    headers: {
      'User-Agent': USER_AGENT,
      ...(options.headers || {}),
    },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} al pedir ${url}`);
  }
  return response;
};

const getLatestVersion = async () => {
  const response = await fetchOk(RELEASE_API, {
    headers: { Accept: 'application/vnd.github+json' },
  });
  const data = await response.json();
  return String(data.tag_name || '').replace(/^v/i, '');
};

const getExpectedChecksum = async () => {
  const response = await fetchOk(CHECKSUM_URL);
  const text = await response.text();

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/(?:^|\s)\*?yt-dlp\.exe$/.test(trimmed)) {
      return trimmed.split(/\s+/)[0].toLowerCase();
    }
  }
  return null;
};

const downloadBinary = async (version) => {
  const response = await fetchOk(DOWNLOAD_URL);
  const buffer = Buffer.from(await response.arrayBuffer());

  if (buffer.length < 1_000_000) {
    throw new Error('La descarga de yt-dlp es demasiado pequeña, se canceló');
  }

  const expected = await getExpectedChecksum();
  if (expected) {
    const actual = crypto.createHash('sha256').update(buffer).digest('hex');
    if (actual !== expected) {
      throw new Error('El checksum de yt-dlp no coincide, se canceló la actualización');
    }
  }

  const updateDir = getUpdateDir();
  fs.mkdirSync(updateDir, { recursive: true });

  const fileName = `yt-dlp-${version}.exe`;
  const targetPath = path.join(updateDir, fileName);
  const tempPath = path.join(updateDir, `yt-dlp-${version}.download.exe`);

  fs.writeFileSync(tempPath, buffer);

  // Verificar que el binario descargado realmente se puede ejecutar.
  const downloadedVersion = await getBinaryVersion(tempPath);
  if (!downloadedVersion || compareVersions(downloadedVersion, version) !== 0) {
    fs.rmSync(tempPath, { force: true });
    throw new Error('El yt-dlp descargado no pasó la verificación de ejecución');
  }

  fs.renameSync(tempPath, targetPath);

  // Borrar versiones anteriores (si no están en uso).
  try {
    for (const file of fs.readdirSync(updateDir)) {
      if (/^yt-dlp-.*\.exe$/.test(file) && file !== fileName) {
        try {
          fs.rmSync(path.join(updateDir, file));
        } catch {
          // puede estar en uso; se limpiará en la próxima actualización
        }
      }
    }
  } catch {
    // ignorar errores de limpieza
  }

  return fileName;
};

/**
 * Revisa GitHub y descarga la última versión de yt-dlp si es más nueva.
 * No lanza excepciones: devuelve un objeto con el resultado.
 */
export const checkForYtDlpUpdate = async ({ force = false, logger = console } = {}) => {
  const state = readState();
  const now = Date.now();

  // Si ya revisamos recientemente y no hubo errores, no volvemos a consultar.
  // Si hubo un error, permitimos reintentar en el próximo arranque.
  if (
    !force &&
    !state.lastError &&
    state.lastChecked &&
    now - state.lastChecked < CHECK_INTERVAL_MS
  ) {
    return { status: 'skipped', reason: 'recent-check', version: state.version };
  }

  let latestVersion;
  try {
    latestVersion = await getLatestVersion();
  } catch (error) {
    logger.error('No se pudo consultar la última versión de yt-dlp:', error.message);
    writeState({ ...state, lastChecked: now, lastError: String(error.message || error) });
    return { status: 'error', error: String(error.message || error) };
  }

  if (!latestVersion) {
    logger.error('GitHub no devolvió una versión válida de yt-dlp');
    writeState({ ...state, lastChecked: now, lastError: 'Versión inválida' });
    return { status: 'error', error: 'Versión inválida' };
  }

  const currentVersion = await getBinaryVersion(getYtDlpPath());
  logger.log(`yt-dlp actual: ${currentVersion || 'desconocida'} | última: ${latestVersion}`);

  if (currentVersion && compareVersions(latestVersion, currentVersion) <= 0) {
    writeState({
      ...state,
      lastChecked: now,
      version: currentVersion,
      file: state.file,
      lastError: null,
    });
    return { status: 'up-to-date', version: currentVersion };
  }

  try {
    const fileName = await downloadBinary(latestVersion);
    writeState({
      lastChecked: now,
      version: latestVersion,
      file: fileName,
      updatedAt: new Date().toISOString(),
      lastError: null,
    });
    logger.log(`yt-dlp se actualizó a la versión ${latestVersion}`);
    return { status: 'updated', version: latestVersion, file: fileName };
  } catch (error) {
    logger.error('No se pudo actualizar yt-dlp:', error.message);
    writeState({ ...state, lastChecked: now, lastError: String(error.message || error) });
    return { status: 'error', error: String(error.message || error) };
  }
};
