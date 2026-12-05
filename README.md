<div align="center">

  <h1>📺 freeTube</h1>
  <p><b>Aplicación de escritorio moderna, rápida y ligera para la gestión y descarga de contenido de video y audio.</b></p>

  [![GitHub release](https://img.shields.io/github/v/release/chrissteven96/free-tube?style=for-the-badge&color=blue)](https://github.com/chrissteven96/free-tube/releases/latest)
  [![License](https://img.shields.io/badge/License-MIT-green.svg?style=for-the-badge)](LICENSE)
  [![Electron](https://img.shields.io/badge/Electron-4B8BBE?style=for-the-badge&logo=electron&logoColor=white)](https://www.electronjs.org/)
  [![React](https://img.shields.io/badge/React-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)
  [![Vite](https://img.shields.io/badge/Vite-646C15?style=for-the-badge&logo=vite&logoColor=white)](https://vitejs.dev/)

  <br />

  <a href="https://github.com/chrissteven96/free-tube/releases/latest">
    <img src="https://img.shields.io/badge/⬇️_DESCARGAR_PARA_WINDOWS-0078D4?style=for-the-badge&logo=windows&logoColor=white" alt="Descargar para Windows" height="40"/>
  </a>

</div>

---

## 📸 Capturas de Pantalla

<div align="center">
  <img src="https://i.imgur.com/lQEAJpS.png" alt="Interfaz de freeTube" width="100%" style="border-radius: 8px;">
</div>

---

## ✨ Características Principales

- ⚡ **Descargas Rápidas:** Optimizado para procesar descargas de video y extracción de audio en alta calidad.
- 🌐 **Más de 1000 sitios:** YouTube, TikTok, Facebook, Instagram, X/Twitter, Vimeo y muchos más gracias a yt-dlp.
- 🎬 **MP4 compatible:** perfil H.264 + AAC pensado para radios y Android antiguos.
- 🔄 **Autoactualizaciones:** la app y yt-dlp se mantienen al día automáticamente.
- 🎨 **Interfaz Moderna e Intuitiva:** Desarrollado con React y Electron para ofrecer una experiencia fluida y reactiva.
- 🖥️ **Multiplataforma:** Construido sobre Electron Framework para ejecución nativa en escritorio.
- 🎵 **Soporte de Formatos:** Descarga fácil de contenido multimedia en múltiples formatos.
- 🆓 **100% Código Abierto:** Sin rastreadores ni publicidad integrada.

---

## 🚀 Instalación y Uso

1. Ve a la sección de **[Releases](https://github.com/chrissteven96/free-tube/releases/latest)**.
2. Descarga el instalador `FreeTubebyChristoTech-<versión> Setup.exe`.
3. Ejecútalo. Si Windows muestra SmartScreen, elige **Más información → Ejecutar de todas formas** (la app todavía no tiene firma de código).
4. Abre la app, pega el enlace y descarga.

> **Importante:** si tenías la versión antigua instalada con Inno Setup, desinstálala primero. A partir de la versión **1.1.0** la app se actualiza automáticamente desde GitHub Releases.

---

## 🛠️ Tecnologías Utilizadas

- **[Electron](https://www.electronjs.org/)** — Framework para desarrollo de aplicaciones de escritorio.
- **[React](https://react.dev/)** — Librería de interfaz de usuario.
- **[Electron Forge](https://www.electronforge.io/)** — Herramienta completa para empaquetar y publicar apps de Electron.
- **[yt-dlp](https://github.com/yt-dlp/yt-dlp)** — Motor principal de descarga y procesamiento de contenido.

---

## 💻 Desarrollo Local

Clona el proyecto e instala las dependencias:

```bash
git clone https://github.com/chrissteven96/free-tube.git
cd free-tube
npm install
```

Los binarios `ffmpeg.exe`, `ffprobe.exe` y `yt-dlp.exe` **no se suben a Git** porque superan el límite de 100 MB de GitHub. Colócalos en la raíz del proyecto antes de arrancar:

```text
free-tube/
├── ffmpeg.exe
├── ffprobe.exe
├── yt-dlp.exe
└── ...
```

Inicia la app en modo desarrollo:

```bash
npm start
```

### Compilar el instalador

```bash
npm run make
```

El instalador queda en:

```text
out/make/squirrel.windows/x64/FreeTubebyChristoTech-<versión> Setup.exe
```

### Publicar una versión nueva

Desde PowerShell:

```powershell
$env:GITHUB_TOKEN = "TU_TOKEN_DE_GITHUB"
npm run publish
```

Luego entra a **GitHub → Releases**, revisa el borrador y pulsa **Publish release**.
