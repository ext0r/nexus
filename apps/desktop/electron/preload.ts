import { contextBridge, ipcRenderer } from "electron";

export interface PublicDesktopSession {
  serverUrl: string;
  deviceId: string;
  sessionId: string;
  user: {
    id: string;
    username: string;
    displayName: string;
    totpEnabled: boolean;
    createdAt: string;
  };
}

export interface NexusDesktopBridge {
  getState: () => Promise<{ serverUrl: string; session: PublicDesktopSession | null }>;
  setServerUrl: (url: string) => Promise<{ serverUrl: string }>;
  login: (args: {
    serverUrl: string;
    username: string;
    password: string;
    deviceName: string;
  }) => Promise<
    | { requires2fa: true; challengeToken: string; expiresInSeconds: number }
    | { requires2fa: false; session: PublicDesktopSession }
  >;
  verify2fa: (args: {
    challengeToken: string;
    code: string;
    deviceName: string;
  }) => Promise<{ session: PublicDesktopSession }>;
  bootstrapOwner: (args: {
    serverUrl: string;
    username: string;
    displayName: string;
    password: string;
  }) => Promise<{ user: PublicDesktopSession["user"]; totp: { otpauthUri: string } }>;
  logout: () => Promise<{ ok: boolean }>;
  request: <T>(payload: {
    path: string;
    method?: string;
    body?: unknown;
    unauthenticated?: boolean;
  }) => Promise<T>;
  openExternal: (url: string) => Promise<void>;
  onWsState: (cb: (data: { state: string; label: string }) => void) => () => void;
  onWsEvent: (cb: (data: { type?: string }) => void) => () => void;
  onSessionExpired: (cb: (data: { message: string }) => void) => () => void;
}

const bridge: NexusDesktopBridge = {
  getState: () => ipcRenderer.invoke("nexus:get-state"),
  setServerUrl: (url) => ipcRenderer.invoke("nexus:set-server-url", url),
  login: (args) => ipcRenderer.invoke("nexus:auth-login", args),
  verify2fa: (args) => ipcRenderer.invoke("nexus:auth-2fa", args),
  bootstrapOwner: (args) => ipcRenderer.invoke("nexus:auth-bootstrap", args),
  logout: () => ipcRenderer.invoke("nexus:auth-logout"),
  request: (payload) => ipcRenderer.invoke("nexus:request", payload),
  openExternal: (url) => ipcRenderer.invoke("nexus:open-external", url),
  onWsState: (cb) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { state: string; label: string }) => cb(data);
    ipcRenderer.on("nexus:ws-state", handler);
    return () => ipcRenderer.removeListener("nexus:ws-state", handler);
  },
  onWsEvent: (cb) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { type?: string }) => cb(data);
    ipcRenderer.on("nexus:ws-event", handler);
    return () => ipcRenderer.removeListener("nexus:ws-event", handler);
  },
  onSessionExpired: (cb) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { message: string }) => cb(data);
    ipcRenderer.on("nexus:session-expired", handler);
    return () => ipcRenderer.removeListener("nexus:session-expired", handler);
  }
};

contextBridge.exposeInMainWorld("nexusDesktop", bridge);
