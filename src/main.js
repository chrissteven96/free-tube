import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { updateElectronApp, UpdateSourceType, makeUserNotifier } from 'update-electron-app';

import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import started from 'electron-squirrel-startup';
import { getYtDlpPath, checkForYtDlpUpdate } from './ytdlp-updater.js';
import {
  buildDownloadPlan,
  ensureCompatibleMp4,
  ensureMp4,
  ensureMkv,
  findNewestMediaFile,
} from './media.js';

// Carpeta donde viven ffmpeg/ffprobe y el yt-dlp incluido:
// - En desarrollo están en la raíz del proyecto.
// - Empaquetados se copian a resources/ (ver extraResource en forge.config.js).
// getYtDlpPath() puede devolver una copia más nueva descargada a userData.
const binDir = app.isPackaged ? process.resourcesPath : app.getAppPath();

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) {
  app.quit();
}

const createWindow = () => {
  // Ruta del icono basada en la ruta de la app (funciona en dev y empaquetado)
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'assets', 'icon.ico')
    : path.join(app.getAppPath(), 'assets', 'icon.ico');

  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 900,
    height: 700,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // and load the index.html of the app.
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
  }

  // Open the DevTools.
  // mainWindow.webContents.openDevTools();
};

// Abrir URLs externas en el navegador por defecto
ipcMain.on('open-external-url', (event, url) => {
  if (!url) return;
  try {
    shell.openExternal(url);
  } catch (err) {
    console.error('Error abriendo URL externa:', url, err);
  }
});

// ipcMain.on('download-video', (event, url) => {
//   exec(`yt-dlp --no-playlist -f "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]" --merge-output-format mp4 -o "%(title)s.%(ext)s" ${url}`, (error, stdout, stderr) => {
//     if (error) {
//       event.reply('download-status', { success: false, message: stderr });
//     } else {
//       event.reply('download-status', { success: true, message: '✅ Descarga completa' });
//     }
//   });
// });

// Función para obtener metadatos del video
const getVideoInfo = (url) => {
  return new Promise((resolve, reject) => {
    const { spawn } = require('child_process');
    
    const infoProcess = spawn(getYtDlpPath(), [
      '--no-playlist',
      '--dump-json',
      '--no-download',
      '--no-warnings',
      '--ffmpeg-location', binDir,
      '--',
      url
    ]);
    
    let dataString = '';
    let finished = false;

    const finish = (fn, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      fn(value);
    };

    const timeout = setTimeout(() => {
      try {
        infoProcess.kill();
      } catch {
        // ignorar
      }
      finish(reject, new Error('Tiempo de espera agotado obteniendo metadatos'));
    }, 60 * 1000);
    timeout.unref?.();
    
    infoProcess.stdout.on('data', (data) => {
      dataString += data.toString();
    });
    
    infoProcess.stderr.on('data', (data) => {
      console.error('Error obteniendo info:', data.toString());
    });
    
    infoProcess.on('close', (code) => {
      if (code === 0) {
        try {
          const videoData = JSON.parse(dataString);
          const videoInfo = {
            title: videoData.title || 'Video sin título',
            thumbnail: videoData.thumbnail || '',
            url: url,
            duration: videoData.duration || 0,
            uploader: videoData.uploader || 'Desconocido'
          };
          finish(resolve, videoInfo);
        } catch (err) {
          console.error('Error parseando JSON:', err);
          finish(reject, err);
        }
      } else {
        finish(reject, new Error(`Código de salida: ${code}`));
      }
    });
    
    infoProcess.on('error', (err) => {
      finish(reject, err);
    });
  });
};

// Devuelve (y crea si hace falta) la carpeta donde se guardan las descargas.
const getDownloadDir = () => {
  const downloadDir = path.join(app.getPath('videos'), 'freetube');
  if (!fs.existsSync(downloadDir)) {
    fs.mkdirSync(downloadDir, { recursive: true });
  }
  return downloadDir;
};

// Extrae el mensaje de error más útil que imprimió yt-dlp.
const getErrorMessage = (stderr) => {
  const clean = String(stderr || '').replace(/\x1b\[[0-9;]*m/g, '');
  const lines = clean
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const errorLine = [...lines].reverse().find((line) => /^ERROR:/i.test(line));
  const message = errorLine
    ? errorLine.replace(/^ERROR:\s*/i, '')
    : lines[lines.length - 1] || '';

  return message.slice(0, 400);
};

ipcMain.on('download-video', (event, { url, quality, container } = {}) => {
  const safeUrl = String(url || '').trim();

  if (!safeUrl) {
    event.reply('download-status', {
      success: false,
      message: '❌ Ingresa un enlace válido.',
    });
    return;
  }

  let downloadDir;
  try {
    downloadDir = getDownloadDir();
  } catch (error) {
    console.error('No se pudo crear la carpeta de descargas:', error);
    event.reply('download-status', {
      success: false,
      message: '❌ No se pudo crear la carpeta de descargas. Verifica los permisos.',
    });
    return;
  }

  const plan = buildDownloadPlan({ quality, container });

  console.log('Solicitud de descarga:', {
    url: safeUrl,
    quality,
    container,
    plan,
  });

  const args = [
    '--no-playlist',
    '-f', plan.format,
    '--newline',
    '--progress',
    '--restrict-filenames',
    '--no-mtime',
    '--ffmpeg-location', binDir,
    '--output', path.join(downloadDir, '%(title)s.%(ext)s'),
  ];

  if (plan.isAudioOnly) {
    args.push('--extract-audio', '--audio-format', 'mp3', '--audio-quality', '0');
    args.push('--embed-metadata');
  } else {
    // El formato intermedio ya es seguro para el contenedor elegido.
    args.push('--merge-output-format', plan.mergeFormat || plan.postProcess || 'mp4');
    args.push('--embed-metadata');

    // La miniatura puede no existir en algunos sitios; yt-dlp solo avisa.
    args.push('--embed-thumbnail');
  }

  // "--" evita que una URL rara se interprete como opción de yt-dlp.
  args.push('--', safeUrl);

  console.log('Ejecutando yt-dlp con argumentos:', args.join(' '));

  // Cuándo empezó esta descarga: se usa para localizar el archivo final.
  const startedAt = Date.now() - 1500;

  event.reply('download-status', {
    message: '⏳ Preparando la descarga...',
    progress: 0,
  });

  const downloadProcess = spawn(getYtDlpPath(), args);

  let lastProgress = 0;
  let stderrOutput = '';
  let reportedPath = null;

  // yt-dlp imprime la ruta final en varios momentos. La guardamos para no
  // depender solo de "el archivo más reciente" de la carpeta.
  const captureReportedPath = (line) => {
    const cleanLine = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
    let match = cleanLine.match(/^\[download\] Destination: (.+)$/);
    if (!match) match = cleanLine.match(/^\[Merger\] Merging formats into "(.+)"$/);
    if (!match) match = cleanLine.match(/^\[download\] (.+) has already been downloaded(?: and merged)?$/);
    if (match) {
      reportedPath = match[1].replace(/^"|"$/g, '').trim();
    }
  };

  // Manejar salida estándar
  downloadProcess.stdout.on('data', (data) => {
    const output = data.toString();
    console.log('yt-dlp:', output);

    for (const line of output.split(/\r?\n/)) {
      captureReportedPath(line);
    }

    // yt-dlp habla de dos archivos (video y audio); mostramos el máximo
    // alcanzado para que la barra no retroceda al empezar el segundo.
    const matches = output.matchAll(/\[download\]\s+(\d+(?:\.\d+)?)%/g);
    for (const match of matches) {
      const value = parseFloat(match[1]);
      if (Number.isFinite(value) && value > lastProgress) {
        lastProgress = Math.min(value, 99);
        event.reply('download-status', { progress: lastProgress });
      }
    }
  });

  // Manejar errores (se guardan para mostrarlos si la descarga falla).
  downloadProcess.stderr.on('data', (data) => {
    const chunk = data.toString();
    stderrOutput += chunk;
    console.error('yt-dlp stderr:', chunk);
  });

  // Manejar cierre del proceso
  downloadProcess.on('close', async (code) => {
    console.log(`Proceso finalizado con código ${code}`);

    if (code !== 0) {
      event.reply('download-status', {
        success: false,
        message: `❌ Error en la descarga: ${getErrorMessage(stderrOutput) || 'intenta de nuevo.'}`,
      });
      return;
    }

    try {
      let finalPath = null;

      // Solo los videos necesitan conversión posterior. El audio ya sale en MP3.
      if (!plan.isAudioOnly && plan.postProcess) {
        event.reply('download-status', {
          progress: 99,
          message: '🔄 Convirtiendo el archivo al formato elegido...',
        });

        finalPath =
          reportedPath && fs.existsSync(reportedPath)
            ? reportedPath
            : findNewestMediaFile(downloadDir, startedAt);

        if (!finalPath) {
          console.warn('No se pudo localizar el archivo descargado para el post-proceso');
        }

        if (finalPath) {
          let result;

          if (plan.postProcess === 'mp4-compatible') {
            result = await ensureCompatibleMp4({
              ffmpegPath: path.join(binDir, 'ffmpeg.exe'),
              ffprobePath: path.join(binDir, 'ffprobe.exe'),
              inputPath: finalPath,
            });
          } else if (plan.postProcess === 'mkv') {
            result = await ensureMkv({
              ffmpegPath: path.join(binDir, 'ffmpeg.exe'),
              ffprobePath: path.join(binDir, 'ffprobe.exe'),
              inputPath: finalPath,
            });
          } else {
            result = await ensureMp4({
              ffmpegPath: path.join(binDir, 'ffmpeg.exe'),
              ffprobePath: path.join(binDir, 'ffprobe.exe'),
              inputPath: finalPath,
            });
          }

          finalPath = result.path;
          console.log(`Post-proceso (${plan.postProcess}):`, result.action, finalPath);
        }
      }

      const videoInfo = await getVideoInfo(safeUrl).catch((err) => {
        console.log('No se pudieron obtener metadatos para el historial:', err.message);
        return null;
      });

      const successMessage = plan.isAudioOnly
        ? '✅ Audio descargado correctamente'
        : '✅ Descarga completada correctamente';

      event.reply('download-status', {
        success: true,
        progress: 100,
        message: successMessage,
        filePath: finalPath || undefined,
        videoInfo: videoInfo || undefined,
      });
    } catch (error) {
      console.error('Error en el post-proceso:', error);
      event.reply('download-status', {
        success: false,
        message: `❌ El archivo se descargó, pero no se pudo preparar el formato final: ${
          error.message || 'error desconocido'
        }`,
      });
    }
  });

  // Manejar errores del proceso
  downloadProcess.on('error', (err) => {
    console.error('Error al ejecutar yt-dlp:', err);
    event.reply('download-status', {
      success: false,
      message: `❌ Error al ejecutar yt-dlp: ${err.message}`,
    });
  });
});



// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
// Auto-actualizaciones desde GitHub Releases (solo en la app empaquetada).
// update.electronjs.org lee el ultimo release publicado de github.com/chrissteven96/free-tube
// y descarga la actualizacion en segundo plano. Al reiniciar se instala.
const setupAutoUpdates = () => {
  if (!app.isPackaged) {
    console.log('Auto-actualizaciones: desactivadas en modo desarrollo');
    return;
  }

  try {
    updateElectronApp({
      updateSource: {
        type: UpdateSourceType.ElectronPublicUpdateService,
        repo: 'chrissteven96/free-tube',
      },
      updateInterval: '30 minutes',
      notifyUser: true,
      onNotifyUser: makeUserNotifier({
        title: 'Actualizacion disponible',
        detail: 'Se descargo una nueva version de FreeTube. Reinicia la app para instalarla.',
        restartButtonText: 'Reiniciar ahora',
        laterButtonText: 'Mas tarde',
      }),
      logger: console,
    });
    console.log('Auto-actualizaciones activadas');
  } catch (error) {
    console.error('No se pudieron activar las auto-actualizaciones:', error);
  }
};

app.whenReady().then(() => {
  createWindow();
  setupAutoUpdates();

  // Actualizar yt-dlp en segundo plano: no bloquea el arranque de la app.
  // La función se salta la consulta si ya revisó en las últimas 24 horas.
  checkForYtDlpUpdate({ logger: console }).catch((error) => {
    console.error('Error inesperado actualizando yt-dlp:', error);
  });

  const ytDlpUpdateTimer = setInterval(() => {
    checkForYtDlpUpdate({ logger: console }).catch((error) => {
      console.error('Error inesperado actualizando yt-dlp:', error);
    });
  }, 6 * 60 * 60 * 1000);
  ytDlpUpdateTimer.unref?.();

  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
// Handle opening the download folder
ipcMain.on('open-download-folder', () => {
  try {
    const downloadDir = getDownloadDir();
    console.log('Intentando abrir carpeta:', downloadDir);

    // Verificar permisos
    try {
      fs.accessSync(downloadDir, fs.constants.R_OK | fs.constants.W_OK);
    } catch (accessErr) {
      console.error('Error de permisos en la carpeta:', accessErr);
      return;
    }

    shell.openPath(downloadDir).then(() => {
      console.log('Carpeta abierta exitosamente');
    }).catch(err => {
      console.error('Error al abrir la carpeta:', err);
    });
  } catch (error) {
    console.error('Error inesperado al abrir la carpeta:', error);
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and import them here.
