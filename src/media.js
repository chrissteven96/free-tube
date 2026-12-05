import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Utilidades de formato y compatibilidad.
// La idea del perfil "mp4-compatible" es garantizar H.264 + AAC + yuv420p,
// que es lo que reproducen radios y Android antiguos. Si la fuente ya es
// compatible, solo se remuxea (rápido y sin pérdida). Si no, se recodifica.

const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mkv',
  '.webm',
  '.avi',
  '.mov',
  '.flv',
  '.ts',
  '.m4v',
  '.3gp',
  '.mpg',
  '.mpeg',
]);

export const buildDownloadPlan = ({ quality, container }) => {
  const qualityValue = String(quality || 'best');
  const isAudioOnly = qualityValue === 'audio';
  const isWorst = qualityValue === 'worst';
  const height = ['1080', '720', '480'].includes(qualityValue) ? qualityValue : null;
  const heightFilter = height ? `[height<=${height}]` : '';

  if (isAudioOnly) {
    return {
      isAudioOnly: true,
      format: 'bestaudio/best',
      mergeFormat: null,
      postProcess: null,
    };
  }

  // Perfil recomendado: H.264 + AAC dentro de MP4.
  if (container === 'mp4-compatible') {
    const format = isWorst
      ? 'wv*[ext=mp4][vcodec^=avc1]+wa[ext=m4a]/wv*[vcodec^=avc1]+wa[acodec^=mp4a]/w[ext=mp4][vcodec^=avc1]/wv*+wa/w'
      : `bv*${heightFilter}[ext=mp4][vcodec^=avc1]+ba[ext=m4a]/bv*${heightFilter}[vcodec^=avc1]+ba[acodec^=mp4a]/b${heightFilter}[ext=mp4][vcodec^=avc1]/bv*${heightFilter}+ba/b${heightFilter}`;

    return {
      isAudioOnly: false,
      format,
      // MKV acepta cualquier combinación de códecs. Si el resultado no es
      // H.264/AAC, el post-proceso lo convierte a MP4 compatible.
      mergeFormat: 'mkv',
      postProcess: 'mp4-compatible',
    };
  }

  // MKV acepta cualquier códec: no se recodifica, solo se cambia el contenedor.
  if (container === 'mkv') {
    return {
      isAudioOnly: false,
      format: isWorst ? 'wv*+wa/w' : `bv*${heightFilter}+ba/b${heightFilter}`,
      mergeFormat: 'mkv',
      postProcess: 'mkv',
    };
  }

  // MP4 "máxima calidad": se fusiona primero en MKV (seguro para cualquier códec)
  // y después se pasa a MP4 sin recodificar si es posible.
  return {
    isAudioOnly: false,
    format: isWorst ? 'wv*+wa/w' : `bv*${heightFilter}+ba/b${heightFilter}`,
    mergeFormat: 'mkv',
    postProcess: 'mp4',
  };
};

const runProcess = (binaryPath, args) =>
  new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let finished = false;

    const finish = (result) => {
      if (!finished) {
        finished = true;
        resolve(result);
      }
    };

    try {
      const child = spawn(binaryPath, args, { windowsHide: true });
      child.stdout.on('data', (data) => {
        stdout += data.toString();
      });
      child.stderr.on('data', (data) => {
        stderr += data.toString();
      });
      child.on('error', (error) => finish({ code: -1, stdout, stderr: stderr + error.message }));
      child.on('close', (code) => finish({ code: code ?? -1, stdout, stderr }));

      const timeout = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignorar
        }
        finish({ code: -1, stdout, stderr: stderr + '\nTiempo de espera agotado' });
      }, 30 * 60 * 1000);
      timeout.unref?.();
    } catch (error) {
      finish({ code: -1, stdout, stderr: String(error) });
    }
  });

export const probeMedia = async (ffprobePath, filePath) => {
  const { code, stdout } = await runProcess(ffprobePath, [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_streams',
    filePath,
  ]);

  if (code !== 0 || !stdout.trim()) {
    return null;
  }

  try {
    const data = JSON.parse(stdout);
    const streams = Array.isArray(data.streams) ? data.streams : [];
    const video = streams.find((stream) => stream.codec_type === 'video');
    const audio = streams.find((stream) => stream.codec_type === 'audio');

    return {
      ext: path.extname(filePath).toLowerCase(),
      videoCodec: video?.codec_name || null,
      audioCodec: audio?.codec_name || null,
      pixFmt: video?.pix_fmt || null,
    };
  } catch {
    return null;
  }
};

const isCompatibleMp4 = (info) =>
  Boolean(
    info &&
      info.ext === '.mp4' &&
      info.videoCodec === 'h264' &&
      (!info.audioCodec || info.audioCodec === 'aac') &&
      info.pixFmt === 'yuv420p',
  );

const canStreamCopyToMp4 = (info) =>
  Boolean(
    info &&
      info.videoCodec === 'h264' &&
      (!info.audioCodec || info.audioCodec === 'aac') &&
      info.pixFmt === 'yuv420p',
  );

const removeIfExists = (filePath) => {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // ignorar
  }
};

const uniquePath = (desiredPath) => {
  if (!fs.existsSync(desiredPath)) return desiredPath;

  const dir = path.dirname(desiredPath);
  const ext = path.extname(desiredPath);
  const base = path.basename(desiredPath, ext);

  for (let i = 1; i < 1000; i += 1) {
    const candidate = path.join(dir, `${base} (${i})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }

  return path.join(dir, `${base}-${Date.now()}${ext}`);
};

/**
 * Mueve el archivo temporal a su destino final y elimina el original.
 * Si el original ya tiene la extensión destino, conserva el mismo nombre.
 */
const replaceWithConverted = (originalPath, tempPath, targetExt) => {
  const dir = path.dirname(originalPath);
  const originalExt = path.extname(originalPath).toLowerCase();
  const extension = `.${targetExt}`;

  let finalPath;
  if (originalExt === extension) {
    finalPath = originalPath;
  } else {
    const base = path.basename(originalPath, path.extname(originalPath));
    finalPath = uniquePath(path.join(dir, `${base}${extension}`));
  }

  removeIfExists(finalPath);
  removeIfExists(originalPath);
  fs.renameSync(tempPath, finalPath);
  return finalPath;
};

const buildTempPath = (inputPath, targetExt) => {
  const dir = path.dirname(inputPath);
  const base = path.basename(inputPath, path.extname(inputPath));
  return path.join(dir, `${base}.freetube-temp.${targetExt}`);
};

const remuxTo = async (ffmpegPath, inputPath, targetExt) => {
  const tempPath = buildTempPath(inputPath, targetExt);
  removeIfExists(tempPath);

  const args = [
    '-y',
    '-i',
    inputPath,
    '-map',
    '0:v:0?',
    '-map',
    '0:a:0?',
    '-c',
    'copy',
  ];

  if (targetExt === 'mp4') {
    args.push('-movflags', '+faststart');
  }

  args.push(tempPath);

  const { code, stderr } = await runProcess(ffmpegPath, args);
  if (code !== 0) {
    removeIfExists(tempPath);
    return { ok: false, stderr };
  }

  return { ok: true, tempPath };
};

const recodeToMp4 = async (ffmpegPath, inputPath, { crf = 23 } = {}) => {
  const tempPath = buildTempPath(inputPath, 'mp4');
  removeIfExists(tempPath);

  const args = [
    '-y',
    '-i',
    inputPath,
    '-map',
    '0:v:0?',
    '-map',
    '0:a:0?',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    String(crf),
    '-profile:v',
    'main',
    '-pix_fmt',
    'yuv420p',
    // Garantiza dimensiones pares, necesario para yuv420p.
    '-vf',
    'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    '-map_metadata',
    '0',
    tempPath,
  ];

  const { code, stderr } = await runProcess(ffmpegPath, args);
  if (code !== 0) {
    removeIfExists(tempPath);
    return { ok: false, stderr };
  }

  return { ok: true, tempPath };
};

/**
 * Deja el archivo como MP4 H.264/AAC/yuv420p.
 * Primero intenta remuxear sin pérdida; solo recodifica si es necesario.
 */
export const ensureCompatibleMp4 = async ({ ffmpegPath, ffprobePath, inputPath }) => {
  const info = await probeMedia(ffprobePath, inputPath);

  if (isCompatibleMp4(info)) {
    return { path: inputPath, action: 'none' };
  }

  if (canStreamCopyToMp4(info) && info.ext !== '.mp4') {
    const remuxed = await remuxTo(ffmpegPath, inputPath, 'mp4');
    if (remuxed.ok) {
      return {
        path: replaceWithConverted(inputPath, remuxed.tempPath, 'mp4'),
        action: 'remux',
      };
    }
  }

  const recoded = await recodeToMp4(ffmpegPath, inputPath, { crf: 23 });
  if (!recoded.ok) {
    throw new Error(recoded.stderr.split(/\r?\n/).filter(Boolean).pop() || 'Error convirtiendo a MP4');
  }

  return {
    path: replaceWithConverted(inputPath, recoded.tempPath, 'mp4'),
    action: 'recode',
  };
};

/**
 * Intenta dejar el archivo en MP4 conservando la máxima calidad posible.
 * Si los códecs son compatibles, solo remuxea. Si no, recodifica.
 */
export const ensureMp4 = async ({ ffmpegPath, ffprobePath, inputPath }) => {
  const info = await probeMedia(ffprobePath, inputPath);

  if (info && info.ext === '.mp4') {
    return { path: inputPath, action: 'none' };
  }

  if (canStreamCopyToMp4(info)) {
    const remuxed = await remuxTo(ffmpegPath, inputPath, 'mp4');
    if (remuxed.ok) {
      return {
        path: replaceWithConverted(inputPath, remuxed.tempPath, 'mp4'),
        action: 'remux',
      };
    }
  }

  const recoded = await recodeToMp4(ffmpegPath, inputPath, { crf: 20 });
  if (!recoded.ok) {
    throw new Error(recoded.stderr.split(/\r?\n/).filter(Boolean).pop() || 'Error convirtiendo a MP4');
  }

  return {
    path: replaceWithConverted(inputPath, recoded.tempPath, 'mp4'),
    action: 'recode',
  };
};

/**
 * Deja el archivo en MKV sin recodificar (MKV acepta casi cualquier códec).
 */
export const ensureMkv = async ({ ffmpegPath, ffprobePath, inputPath }) => {
  const info = await probeMedia(ffprobePath, inputPath);

  if (info && info.ext === '.mkv') {
    return { path: inputPath, action: 'none' };
  }

  const remuxed = await remuxTo(ffmpegPath, inputPath, 'mkv');
  if (!remuxed.ok) {
    return { path: inputPath, action: 'none' };
  }

  return {
    path: replaceWithConverted(inputPath, remuxed.tempPath, 'mkv'),
    action: 'remux',
  };
};

/**
 * Busca el archivo de video más reciente en la carpeta de descargas.
 * Se usa como respaldo si yt-dlp no imprime la ruta final.
 */
export const findNewestMediaFile = (dir, sinceMs = 0) => {
  let newest = null;

  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!VIDEO_EXTENSIONS.has(ext)) continue;

    const filePath = path.join(dir, entry.name);
    try {
      const stat = fs.statSync(filePath);
      if (stat.mtimeMs >= sinceMs && (!newest || stat.mtimeMs > newest.mtimeMs)) {
        newest = { path: filePath, mtimeMs: stat.mtimeMs };
      }
    } catch {
      // ignorar archivos que desaparecen
    }
  }

  return newest?.path || null;
};
