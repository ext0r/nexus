import { app, BrowserWindow, ipcMain, Menu, Notification, safeStorage, shell, Tray, nativeImage } from "electron";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_SERVER_URL = "https://nexus.3-141-103-132.sslip.io";

interface StoredUser {
  id: string;
  username: string;
  displayName: string;
  totpEnabled: boolean;
  createdAt: string;
}

interface StoredSession {
  serverUrl: string;
  accessToken: string;
  refreshToken: string;
  deviceId: string;
  sessionId: string;
  user: StoredUser;
}

interface ApiRequestPayload {
  path: string;
  method?: string;
  body?: unknown;
  unauthenticated?: boolean;
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let currentSession: StoredSession | null = null;
let currentServerUrl = DEFAULT_SERVER_URL;
let refreshPromise: Promise<StoredSession> | null = null;
let wsInstance: WebSocket | null = null;
let wsReconnectTimer: NodeJS.Timeout | null = null;
let wsBackoffMs = 2000;

function getSessionFilePath(): string {
  return path.join(app.getPath("userData"), "nexus-session.bin");
}

function getConfigFilePath(): string {
  return path.join(app.getPath("userData"), "nexus-config.json");
}

function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  const parsed = new URL(trimmed);
  const isLocal = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) {
    throw new Error("Server URL must use HTTPS (except localhost development).");
  }
  return parsed.origin;
}

function loadPersistedState(): void {
  try {
    const cfgPath = getConfigFilePath();
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as { serverUrl?: string };
      if (cfg.serverUrl) {
        currentServerUrl = normalizeServerUrl(cfg.serverUrl);
      }
    }
  } catch {
    currentServerUrl = DEFAULT_SERVER_URL;
  }

  try {
    const sessPath = getSessionFilePath();
    if (!fs.existsSync(sessPath)) return;
    const raw = fs.readFileSync(sessPath);
    const json = safeStorage.isEncryptionAvailable()
      ? safeStorage.decryptString(raw)
      : raw.toString("utf8");
    const parsed = JSON.parse(json) as StoredSession;
    if (parsed && parsed.accessToken && parsed.refreshToken) {
      currentSession = parsed;
      currentServerUrl = normalizeServerUrl(parsed.serverUrl || DEFAULT_SERVER_URL);
    }
  } catch {
    currentSession = null;
  }
}

function saveServerUrl(url: string): void {
  const normalized = normalizeServerUrl(url);
  currentServerUrl = normalized;
  fs.mkdirSync(app.getPath("userData"), { recursive: true });
  fs.writeFileSync(getConfigFilePath(), JSON.stringify({ serverUrl: normalized }), "utf8");
}

function saveSession(sess: StoredSession | null): void {
  currentSession = sess;
  const sessPath = getSessionFilePath();
  if (!sess) {
    if (fs.existsSync(sessPath)) {
      fs.unlinkSync(sessPath);
    }
    return;
  }
  fs.mkdirSync(app.getPath("userData"), { recursive: true });
  const payload = JSON.stringify(sess);
  const bytes = safeStorage.isEncryptionAvailable()
    ? safeStorage.encryptString(payload)
    : Buffer.from(payload, "utf8");
  fs.writeFileSync(sessPath, bytes);
}

function sendToRenderer(channel: string, data: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, data);
  }
}

async function rawHttp(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string }
): Promise<unknown> {
  const res = await fetch(url, {
    method: options.method || "GET",
    headers: options.headers,
    body: options.body
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const errObj = parsed as { error?: { message?: string; code?: string } } | null;
    const msg = errObj?.error?.message || `HTTP ${res.status}`;
    const err = new Error(msg) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = errObj?.error?.code;
    throw err;
  }
  return parsed;
}

async function refreshSession(): Promise<StoredSession> {
  if (refreshPromise) return refreshPromise;
  if (!currentSession?.refreshToken) {
    throw new Error("No refresh token stored.");
  }

  const base = currentSession.serverUrl || currentServerUrl;
  const token = currentSession.refreshToken;
  refreshPromise = (async () => {
    const data = (await rawHttp(`${base}/api/v1/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: token })
    })) as {
      accessToken: string;
      refreshToken: string;
      deviceId: string;
      sessionId: string;
      user: StoredUser;
    };

    const next: StoredSession = {
      serverUrl: base,
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      deviceId: data.deviceId,
      sessionId: data.sessionId,
      user: data.user
    };
    saveSession(next);
    return next;
  })();

  try {
    return await refreshPromise;
  } finally {
    refreshPromise = null;
  }
}

async function apiRequest(payload: ApiRequestPayload): Promise<unknown> {
  const targetPath = payload.path.startsWith("/") ? payload.path : `/${payload.path}`;
  const base = currentSession?.serverUrl || currentServerUrl;
  const doCall = async (accessToken: string | null) => {
    const headers: Record<string, string> = {};
    if (payload.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (!payload.unauthenticated && accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
    return rawHttp(`${base}${targetPath}`, {
      method: payload.method || "GET",
      headers,
      body: payload.body !== undefined ? JSON.stringify(payload.body) : undefined
    });
  };

  try {
    return await doCall(currentSession?.accessToken ?? null);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 401 && !payload.unauthenticated && currentSession?.refreshToken) {
      try {
        const renewed = await refreshSession();
        return await doCall(renewed.accessToken);
      } catch {
        disconnectWs();
        saveSession(null);
        sendToRenderer("nexus:session-expired", { message: "Session expired. Please sign in again." });
        throw err;
      }
    }
    throw err;
  }
}

function disconnectWs(): void {
  if (wsReconnectTimer) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  if (wsInstance) {
    try {
      wsInstance.close();
    } catch {
      // Ignore close error
    }
    wsInstance = null;
  }
  sendToRenderer("nexus:ws-state", { state: "offline", label: "Offline" });
}

async function connectWs(): Promise<void> {
  disconnectWs();
  if (!currentSession?.accessToken || typeof WebSocket === "undefined") {
    return;
  }

  try {
    sendToRenderer("nexus:ws-state", { state: "connecting", label: "Connecting..." });
    const ticketRes = (await apiRequest({ path: "/api/v1/ws/ticket", method: "POST" })) as {
      ticket: string;
    };
    const wsBase = currentSession.serverUrl.replace(/^http/i, "ws");
    const sock = new WebSocket(`${wsBase}/api/v1/ws?ticket=${encodeURIComponent(ticketRes.ticket)}`);
    wsInstance = sock;

    sock.addEventListener("open", () => {
      wsBackoffMs = 2000;
      sendToRenderer("nexus:ws-state", { state: "live", label: "Live" });
    });

    sock.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as {
          type?: string;
          payload?: { title?: string; body?: string };
        };
        sendToRenderer("nexus:ws-event", msg);
        if (
          msg.type &&
          msg.type.includes("notification") &&
          msg.payload?.title &&
          Notification.isSupported()
        ) {
          const toast = new Notification({
            title: msg.payload.title,
            body: msg.payload.body || "",
            icon: getIconPath()
          });
          toast.on("click", () => {
            showWindow();
          });
          toast.show();
        }
      } catch {
        // Ignore malformed event
      }
    });

    sock.addEventListener("close", () => {
      if (wsInstance !== sock) return;
      wsInstance = null;
      if (!currentSession) return;
      sendToRenderer("nexus:ws-state", { state: "reconnecting", label: "Reconnecting..." });
      const wait = wsBackoffMs;
      wsBackoffMs = Math.min(30000, wsBackoffMs * 2);
      wsReconnectTimer = setTimeout(() => {
        void connectWs();
      }, wait);
    });
  } catch {
    sendToRenderer("nexus:ws-state", { state: "degraded", label: "Polling mode" });
  }
}

function getIconPath(): string {
  const candidates = [
    path.join(__dirname, "..", "assets", "icon.png"),
    path.join(process.resourcesPath || "", "assets", "icon.png")
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return candidates[0];
}

function showWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow(): void {
  const iconImg = nativeImage.createFromPath(getIconPath());
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: "#090909",
    show: false,
    icon: iconImg,
    title: "Nexus | Windows Command Center",
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#090909",
      symbolColor: "#E5E7EB",
      height: 38
    },
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });

  mainWindow.on("close", (e) => {
    if (!isQuitting && tray) {
      e.preventDefault();
      mainWindow?.hide();
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
}

function createTray(): void {
  try {
    const iconImg = nativeImage.createFromPath(getIconPath());
    tray = new Tray(iconImg);
    tray.setToolTip("Nexus Windows Command Center");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Open Nexus", click: () => showWindow() },
        {
          label: "Refresh Data",
          click: () => {
            showWindow();
            sendToRenderer("nexus:ws-event", { type: "manual_refresh" });
          }
        },
        { type: "separator" },
        {
          label: "Quit Nexus",
          click: () => {
            isQuitting = true;
            app.quit();
          }
        }
      ])
    );
    tray.on("double-click", () => showWindow());
  } catch {
    tray = null;
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());

  app.whenReady().then(() => {
    app.setAppUserModelId("xyz.xtor.nexus.desktop");
    loadPersistedState();
    createWindow();
    createTray();
    if (currentSession) {
      void connectWs();
    }
  });
}

app.on("before-quit", () => {
  isQuitting = true;
  disconnectWs();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && !tray) {
    app.quit();
  }
});

ipcMain.handle("nexus:get-state", async () => {
  return {
    serverUrl: currentServerUrl,
    session: currentSession
      ? {
          serverUrl: currentSession.serverUrl,
          deviceId: currentSession.deviceId,
          sessionId: currentSession.sessionId,
          user: currentSession.user
        }
      : null
  };
});

ipcMain.handle("nexus:set-server-url", async (_event, url: string) => {
  saveServerUrl(url);
  return { serverUrl: currentServerUrl };
});

ipcMain.handle(
  "nexus:auth-login",
  async (_event, args: { serverUrl: string; username: string; password: string; deviceName: string }) => {
    saveServerUrl(args.serverUrl);
    const result = (await rawHttp(`${currentServerUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: args.username,
        password: args.password,
        deviceName: args.deviceName || "Windows Desktop App",
        platform: "windows_desktop"
      })
    })) as
      | { requires2fa: true; challengeToken: string; expiresInSeconds: number }
      | {
          requires2fa: false;
          accessToken: string;
          refreshToken: string;
          deviceId: string;
          sessionId: string;
          user: StoredUser;
        };

    if ("requires2fa" in result && result.requires2fa) {
      return result;
    }

    const tokens = result as {
      accessToken: string;
      refreshToken: string;
      deviceId: string;
      sessionId: string;
      user: StoredUser;
    };
    const next: StoredSession = {
      serverUrl: currentServerUrl,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      deviceId: tokens.deviceId,
      sessionId: tokens.sessionId,
      user: tokens.user
    };
    saveSession(next);
    void connectWs();
    return {
      requires2fa: false,
      session: {
        serverUrl: next.serverUrl,
        deviceId: next.deviceId,
        sessionId: next.sessionId,
        user: next.user
      }
    };
  }
);

ipcMain.handle(
  "nexus:auth-2fa",
  async (_event, args: { challengeToken: string; code: string; deviceName: string }) => {
    const tokens = (await rawHttp(`${currentServerUrl}/api/v1/auth/2fa/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeToken: args.challengeToken,
        code: args.code,
        deviceName: args.deviceName || "Windows Desktop App",
        platform: "windows_desktop"
      })
    })) as {
      accessToken: string;
      refreshToken: string;
      deviceId: string;
      sessionId: string;
      user: StoredUser;
    };

    const next: StoredSession = {
      serverUrl: currentServerUrl,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      deviceId: tokens.deviceId,
      sessionId: tokens.sessionId,
      user: tokens.user
    };
    saveSession(next);
    void connectWs();
    return {
      session: {
        serverUrl: next.serverUrl,
        deviceId: next.deviceId,
        sessionId: next.sessionId,
        user: next.user
      }
    };
  }
);

ipcMain.handle(
  "nexus:auth-bootstrap",
  async (_event, args: { serverUrl: string; username: string; displayName: string; password: string }) => {
    saveServerUrl(args.serverUrl);
    return rawHttp(`${currentServerUrl}/api/v1/auth/bootstrap`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: args.username,
        displayName: args.displayName,
        password: args.password
      })
    });
  }
);

ipcMain.handle("nexus:auth-logout", async () => {
  disconnectWs();
  if (currentSession?.accessToken) {
    try {
      await fetch(`${currentSession.serverUrl}/api/v1/auth/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${currentSession.accessToken}` }
      });
    } catch {
      // Clear local session regardless
    }
  }
  saveSession(null);
  return { ok: true };
});

ipcMain.handle("nexus:request", async (_event, payload: ApiRequestPayload) => {
  return apiRequest(payload);
});

ipcMain.handle("nexus:open-external", async (_event, url: string) => {
  const parsed = new URL(url);
  if (parsed.protocol === "https:" || parsed.protocol === "http:") {
    await shell.openExternal(url);
  }
});
