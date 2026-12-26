import { app, BrowserWindow, components, session as electronSession, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, Notification, screen, shell, systemPreferences, Tray } from 'electron';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAudioPort } from './audio-port.js';
import { createDesktopWorker } from './desktop-worker.js';
import { createActionOverlay, pointerOn } from './overlay.js';
import { allowDisplayCapture, allowMediaKeys, allowMicrophone, inputCommand, localAppUrl, sameFrame, trustedFrame, validateAction } from './policy.js';
import { pythonExecutable, socketProtocols, startServer, tokenCookie, withToken } from './server.js';
import { CHANNELS, validateAudioFrame, validateBoxHeight, validateCaptureFailure, validateCaptureFrame, validateCaptureResult, validateClientEvent, validateOpenThread, validateOrbMove, validateStart } from './session-contract.js';
import { createPointerWatch, streamOptions } from './stream.js';
import { createSessionController } from './session-controller.js';
import { createAutomationTray } from './tray.js';
import { SWITCH_ACCELERATOR, createWindowSwitch } from './window-mode.js';
import { boxLayout, defaultOrbBounds, moveOrb } from './window-state.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const origin = localAppUrl(process.env.OSMO_DESKTOP_URL);
const appIcon = nativeImage.createFromPath(path.join(here, '../assets/icon.png'));
const STOP_SHORTCUT = 'CommandOrControl+Shift+Escape';

export function runApp() {
  let workspace;
  let floating;
  let audioWindow;
  let overlayWindow;
  let captureWindow;
  let orbBounds;
  let boxHeight = 0;
  let switcher;
  let quitting = false;
  let enabled = false;
  let epoch = 0;
  let busy = false;
  let backend;
  let token;
  let tray;

  const status = () => ({ enabled, platform: process.platform, stopShortcut: STOP_SHORTCUT });
  const live = contents => contents && !contents.isDestroyed();
  const windows = () => [workspace, floating].filter(win => win && live(win.webContents));
  const broadcast = (channel, payload) => { for (const win of windows()) win.webContents.send(channel, payload); };

  const audio = createAudioPort((channel, payload) => { if (audioWindow && live(audioWindow.webContents)) audioWindow.webContents.send(channel, payload); });
  let stops = 0;
  const port = {
    ...audio.port,
    async start(callback) {
      const version = stops;
      await microphone();
      if (version !== stops) throw new Error('Microphone capture stopped before it started');
      return audio.port.start(callback);
    },
    stop() { stops++; audio.port.stop(); },
  };
  const overlayReady = () => overlayWindow !== undefined && !overlayWindow.isDestroyed() && live(overlayWindow.webContents) && !overlayWindow.webContents.isCrashed();
  const overlay = createActionOverlay({
    enabled: process.env.OSMO_ACTION_OVERLAY !== '0',
    ready: overlayReady,
    send: (channel, payload) => overlayWindow.webContents.send(channel, payload),
    setVisible: visible => { if (visible) overlayWindow.showInactive(); else overlayWindow.hide(); },
    setOpacity: opacity => { if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.setOpacity(opacity); },
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    pointer: () => pointerOn(screen.getCursorScreenPoint(), screen.getPrimaryDisplay().bounds),
  });
  const streaming = streamOptions();
  const pointerWatch = createPointerWatch({
    read: () => screen.getCursorScreenPoint(),
    busy: () => busy,
    onUser: () => session.desktopEvent({ type: 'desktop.user', kind: 'pointer' }),
  });
  const captureReady = () => captureWindow !== undefined && !captureWindow.isDestroyed() && live(captureWindow.webContents);
  function startStream() {
    if (!streaming.enabled) return;
    pointerWatch.start();
    if (captureReady()) captureWindow.webContents.send(CHANNELS.captureStart, streaming);
  }
  function stopStream() {
    pointerWatch.stop();
    if (captureReady()) captureWindow.webContents.send(CHANNELS.captureStop);
  }
  const session = createSessionController({
    url: `${origin.replace(/^http/, 'ws')}/ws`,
    createSocket: url => new WebSocket(url, socketProtocols(token)),
    audio: port,
    desktop: { execute: value => execute(value) },
    onEvent: event => broadcast(CHANNELS.event, event),
    onStatus: snapshot => broadcast(CHANNELS.status, snapshot),
    onDisconnected: () => revoke(),
  });

  function revoke() {
    enabled = false;
    epoch++;
    worker.stop();
    stopStream();
    overlay.clear();
    overlay.hide();
    session.setDesktopEnabled(false);
    if (workspace && live(workspace.webContents)) workspace.webContents.send('desktop:status', status());
  }

  async function microphone() {
    if (process.platform !== 'darwin' || systemPreferences.getMediaAccessStatus('microphone') === 'granted') return;
    if (await systemPreferences.askForMediaAccess('microphone')) return;
    throw new Error('Allow Osmo in System Settings → Privacy & Security → Microphone, then quit Osmo (Cmd+Q) and reopen it.');
  }

  function authorize(event, ...allowed) {
    if (!allowed.some(win => win && event.sender === win.webContents) || event.senderFrame !== event.sender.mainFrame
        || !trustedFrame(event.senderFrame?.url, origin)) throw new Error('Untrusted desktop caller');
  }

  const worker = createDesktopWorker({
    python: pythonExecutable,
    script: app.isPackaged ? path.join(process.resourcesPath, 'desktop_worker.py') : path.join(here, '../python/desktop_worker.py'),
  });
  const input = (action, bounds) => worker.request('input', { ...action, bounds });

  async function execute(value) {
    if (value?.action === 'annotate') {
      const { annotation } = validateAction(value);
      return enabled ? overlay.annotate(annotation) : { shown: false, reason: 'computer_support_off' };
    }
    if (!enabled) throw new Error('Computer support is disabled');
    if (busy) throw new Error('Another desktop operation is running');
    const action = validateAction(value);
    const version = epoch;
    busy = true;
    try {
      await overlay.before(action);
      const display = screen.getPrimaryDisplay();
      let result;
      if (action.action === 'screenshot') {
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1440, height: 1440 } });
        if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
          throw new Error('Allow Osmo in System Settings → Privacy & Security → Screen Recording, then quit Osmo (Cmd+Q) and reopen it.');
        }
        const source = sources.find(item => item.display_id === String(display.id));
        if (!source || source.thumbnail.isEmpty()) throw new Error('Primary display capture is unavailable');
        const size = source.thumbnail.getSize();
        result = { image: source.thumbnail.toJPEG(75).toString('base64'), width: size.width, height: size.height };
      } else if (action.action === 'observe') {
        result = await worker.request('screen', {});
      } else if (action.action === 'open_url') {
        if (!enabled || version !== epoch) throw new Error('Computer support stopped');
        await shell.openExternal(action.url, { activate: true });
        result = { ok: true };
      } else {
        if (!enabled || version !== epoch) throw new Error('Computer support stopped');
        result = await input(inputCommand(action), display.bounds);
      }
      if (!enabled || version !== epoch) throw new Error('Computer support stopped');
      return result;
    } finally {
      busy = false;
      if (!['screenshot', 'observe'].includes(action.action)) pointerWatch.agentMoved();
      overlay.after(action);
    }
  }

  ipcMain.handle('desktop:status', event => { authorize(event, workspace); return status(); });
  ipcMain.handle('desktop:enable', async (event, next) => {
    authorize(event, workspace);
    if (typeof next !== 'boolean') throw new Error('Expected a boolean');
    revoke();
    if (next) {
      const version = epoch;
      const result = await dialog.showMessageBox(workspace, {
        type: 'question', buttons: ['Cancel', 'Enable computer support'], defaultId: 0, cancelId: 0,
        title: 'Allow Osmo to help on this computer?',
        message: 'Osmo can capture your primary screen, click, type and press keys.',
        detail: 'Screen images are sent to your configured vision provider. Actions run in your current desktop session. Stop anytime with Ctrl/Cmd+Shift+Escape or the Computer support button.',
      });
      if (result.response === 1 && version === epoch) {
        if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(true)) {
          throw new Error('Allow Osmo in System Settings → Privacy & Security → Accessibility, then enable again.');
        }
        enabled = true;
        session.setDesktopEnabled(true);
        overlay.show();
        startStream();
        worker.warm();
        workspace.webContents.send('desktop:status', status());
      }
    }
    return status();
  });

  ipcMain.handle(CHANNELS.snapshot, event => { authorize(event, workspace, floating); return session.snapshot(); });
  ipcMain.handle(CHANNELS.start, (event, options) => { authorize(event, workspace, floating); return session.start(validateStart(options)); });
  ipcMain.handle(CHANNELS.end, event => { authorize(event, workspace, floating); return session.end(); });
  ipcMain.handle(CHANNELS.interrupt, event => { authorize(event, workspace, floating); session.interrupt(); });
  ipcMain.handle(CHANNELS.send, (event, value) => { authorize(event, workspace, floating); session.send(validateClientEvent(value)); });
  ipcMain.handle(CHANNELS.openThread, (event, threadId) => { authorize(event, workspace); session.setOpenThread(validateOpenThread(threadId)); });
  ipcMain.handle(CHANNELS.audioReady, event => { authorize(event, audioWindow); audio.ready(); });
  ipcMain.handle(CHANNELS.audioStarted, (event, result) => { authorize(event, audioWindow); audio.captured(validateCaptureResult(result)); });
  ipcMain.handle(CHANNELS.audioFrame, (event, pcm16) => { authorize(event, audioWindow); audio.frame(validateAudioFrame(pcm16)); });
  ipcMain.handle(CHANNELS.audioBargeIn, event => { authorize(event, audioWindow); session.bargedIn(); });
  ipcMain.handle(CHANNELS.captureFrame, (event, frame) => {
    authorize(event, captureWindow);
    if (!enabled) return false;
    return session.desktopEvent({ type: 'desktop.frame', ...validateCaptureFrame(frame) });
  });
  ipcMain.handle(CHANNELS.captureFailed, (event, reason) => {
    authorize(event, captureWindow);
    console.warn('The screen stream stopped; computer support goes on with screenshots:', validateCaptureFailure(reason));
  });
  const place = () => {
    const layout = boxLayout(orbBounds, screen.getDisplayMatching(orbBounds).workArea, boxHeight);
    floating.setBounds(layout.bounds);
    return { side: layout.side, orbLeft: layout.orbLeft };
  };
  ipcMain.handle(CHANNELS.showFull, event => { authorize(event, floating); switcher.toFull(); });
  ipcMain.handle(CHANNELS.box, (event, height) => {
    authorize(event, floating);
    boxHeight = validateBoxHeight(height);
    return place();
  });
  ipcMain.handle(CHANNELS.move, (event, value) => {
    authorize(event, floating);
    const { dx, dy } = validateOrbMove(value);
    const target = { ...orbBounds, x: orbBounds.x + dx, y: orbBounds.y + dy };
    orbBounds = moveOrb(orbBounds, screen.getDisplayMatching(target).workArea, dx, dy);
    return place();
  });

  function secure(win, { revokeOnNavigation, revokeOnCrash = true }) {
    const contents = win.webContents;
    contents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://')) void shell.openExternal(url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (!trustedFrame(url, origin)) { event.preventDefault(); revoke(); }
    });
    if (revokeOnNavigation) contents.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => { if (isMainFrame && !inPlace) revoke(); });
    if (revokeOnCrash) contents.on('render-process-gone', revoke);
  }

  const webPreferences = { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false };
  const chrome = { title: 'Osmo', icon: appIcon };

  function createAudio() {
    audioWindow = new BrowserWindow({
      show: false, width: 200, height: 200, skipTaskbar: true,
      webPreferences: { ...webPreferences, preload: path.join(here, 'audio-preload.cjs'), autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false },
    });
    const contents = audioWindow.webContents;
    const allow = (wc, permission, requestingOrigin, details) =>
      allowMicrophone(wc, contents, permission, requestingOrigin, details, origin)
      || allowMediaKeys(wc, workspace?.webContents, permission, requestingOrigin, details, origin)
      || allowDisplayCapture(wc, captureWindow?.webContents, permission, requestingOrigin, details, origin);
    contents.session.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => allow(wc, permission, requestingOrigin, details));
    contents.session.setPermissionRequestHandler((wc, permission, callback, details) => callback(allow(wc, permission, '', details)));
    secure(audioWindow, { revokeOnNavigation: false });
    contents.on('render-process-gone', () => { audio.lost(); session.end(); audioWindow.reload(); });
    audioWindow.on('closed', () => { audioWindow = undefined; });
    const audioUrl = process.env.OSMO_AUDIO_DEBUG === '1' ? `${origin}/?debugAudio=1#audio` : `${origin}/#audio`;
    void audioWindow.loadURL(audioUrl);
  }

  function createCapture() {
    captureWindow = new BrowserWindow({
      show: false, width: 200, height: 200, skipTaskbar: true,
      webPreferences: { ...webPreferences, preload: path.join(here, 'capture-preload.cjs'), backgroundThrottling: false },
    });
    const contents = captureWindow.webContents;
    contents.session.setDisplayMediaRequestHandler(async (request, callback) => {
      try {
        if (!captureReady() || !enabled || !sameFrame(request.frame, contents.mainFrame) || !trustedFrame(request.frame?.url, origin)) { callback({}); return; }
        const display = screen.getPrimaryDisplay();
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        const source = sources.find(item => item.display_id === String(display.id)) ?? sources[0];
        callback(source ? { video: source } : {});
      } catch { callback({}); }
    }, { useSystemPicker: false });
    secure(captureWindow, { revokeOnNavigation: false, revokeOnCrash: false });
    let reloads = 0;
    contents.on('render-process-gone', () => {
      if (reloads++ >= 3 || !captureReady()) return;
      contents.once('did-finish-load', () => { if (enabled) startStream(); });
      captureWindow.reload();
    });
    captureWindow.on('closed', () => { captureWindow = undefined; });
    void captureWindow.loadURL(`${origin}/#capture`);
  }

  function createWorkspace() {
    workspace = new BrowserWindow({
      ...chrome, width: 1100, height: 800, minWidth: 520, minHeight: 600, backgroundColor: '#111111', show: false, webPreferences,
    });
    secure(workspace, { revokeOnNavigation: true });
    workspace.on('minimize', () => switcher.toOrb());
    workspace.on('close', event => {
      if (quitting) return;
      event.preventDefault();
      revoke();
      switcher.toOrb();
    });
    workspace.on('closed', () => { workspace = undefined; });
    void workspace.loadURL(origin).catch(() => {
      void dialog.showMessageBox(workspace, { type: 'error', message: 'Osmo server is unavailable', detail: `Start the Osmo server at ${origin}. See clients/desktop/README.md for setup.` });
    });
  }

  function createFloating() {
    orbBounds = defaultOrbBounds(screen.getPrimaryDisplay().workArea);
    floating = new BrowserWindow({
      ...orbBounds, ...chrome, frame: false, transparent: true, hasShadow: false, alwaysOnTop: true, resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, show: false, webPreferences,
    });
    secure(floating, { revokeOnNavigation: false });
    floating.on('closed', () => { floating = undefined; });
    void floating.loadURL(`${origin}/#orb`);
  }

  function createOverlay() {
    const fit = () => { if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.setBounds(screen.getPrimaryDisplay().bounds); };
    overlayWindow = new BrowserWindow({
      ...screen.getPrimaryDisplay().bounds, frame: false, transparent: true, hasShadow: false, focusable: false, skipTaskbar: true,
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, show: false, enableLargerThanScreen: true,
      webPreferences: { ...webPreferences, preload: path.join(here, 'overlay-preload.cjs'), backgroundThrottling: false },
    });
    overlayWindow.setIgnoreMouseEvents(true);
    overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    overlayWindow.excludedFromShownWindowsMenu = true;
    fit();
    secure(overlayWindow, { revokeOnNavigation: false, revokeOnCrash: false });
    let reloads = 0;
    overlayWindow.webContents.on('render-process-gone', () => {
      if (reloads++ >= 3 || !overlayWindow || overlayWindow.isDestroyed()) return;
      overlayWindow.hide();
      overlayWindow.webContents.once('did-finish-load', () => overlay.setOn(overlay.on));
      overlayWindow.reload();
    });
    overlayWindow.on('closed', () => { overlayWindow = undefined; });
    screen.on('display-metrics-changed', fit);
    screen.on('display-added', fit);
    screen.on('display-removed', fit);
    void overlayWindow.loadURL(`${origin}/#overlay`);
  }

  app.setName('Osmo');
  if (process.platform === 'darwin' && app.dock) app.dock.setIcon(appIcon);
  if (!app.requestSingleInstanceLock()) app.quit();
  else {
    app.on('second-instance', () => switcher?.toFull());
    app.whenReady().then(async () => {
      try { await components.whenReady(); }
      catch (error) { console.warn('Widevine is unavailable; Spotify playback will not work:', String(error)); }
      if (!process.env.OSMO_DESKTOP_URL) {
        try { backend = await startServer({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, origin, token: process.env.OSMO_DESKTOP_TOKEN || randomBytes(32).toString('hex') }); }
        catch (error) {
          await dialog.showMessageBox({ type: 'error', message: 'Osmo could not start', detail: String(error) });
          app.quit();
          return;
        }
      }
      token = backend?.token ?? process.env.OSMO_DESKTOP_TOKEN;
      if (token) await electronSession.defaultSession.cookies.set(tokenCookie(origin, token));
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        { label: 'Osmo', submenu: [
          { label: 'Stop computer support', accelerator: STOP_SHORTCUT, click: revoke },
          { label: 'Show agent actions on screen', type: 'checkbox', checked: overlay.on, click: item => overlay.setOn(item.checked) },
          { role: 'quit' },
        ] },
        { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
      ]));
      createAudio();
      createWorkspace();
      createFloating();
      createOverlay();
      createCapture();
      switcher = createWindowSwitch({ full: workspace, orb: floating });
      switcher.toOrb();
      if (!globalShortcut.register(STOP_SHORTCUT, revoke)) {
        void dialog.showMessageBox(workspace, { type: 'warning', message: 'The stop shortcut is unavailable', detail: 'Use Computer support → Stop or the Osmo menu to stop control.' });
      }
      if (!globalShortcut.register(SWITCH_ACCELERATOR, () => switcher.toggle())) {
        void dialog.showMessageBox(workspace, { type: 'warning', message: 'The orb shortcut is unavailable', detail: 'Minimize the window to show the orb, and double-click the orb to come back.' });
      }
      app.on('activate', () => switcher.toFull());
      tray = createAutomationTray({
        request: async (route, init) => {
          const response = await fetch(`${origin}${route}`, withToken(init, token));
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.json();
        },
        createTray: () => new Tray(appIcon.isEmpty() ? appIcon : appIcon.resize({ width: 16, height: 16 })),
        buildMenu: template => Menu.buildFromTemplate(template),
        notify: ({ title, body }) => { if (Notification.isSupported()) new Notification({ title, body, silent: true }).show(); },
        open: () => switcher.toFull(),
        openCalendar: () => { switcher.toFull(); void workspace?.loadURL(`${origin}/#calendar`); },
        quit: () => app.quit(),
      });
    });
    app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
    app.on('before-quit', () => { quitting = true; revoke(); session.end(); tray?.stop(); backend?.stop(); });
    app.on('will-quit', () => globalShortcut.unregisterAll());
  }
}
