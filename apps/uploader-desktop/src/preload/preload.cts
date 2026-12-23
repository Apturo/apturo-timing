// Gives the window a small, fixed set of things it can ask the main process
// for. The window has no Node.js access of its own.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AppView, Bridge, FeedEntry, ProbeEvent } from '../shared/types.js';

const call = (method: keyof Bridge, ...args: unknown[]): Promise<never> => ipcRenderer.invoke('apturo', method, ...args) as Promise<never>;

function listen<T>(channel: string, cb: (v: T) => void): () => void {
  const fn = (_e: IpcRendererEvent, v: T) => cb(v);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.off(channel, fn);
}

const bridge: Bridge = {
  state: () => call('state'),
  onState: (cb) => listen<AppView>('state', cb),
  listPorts: () => call('listPorts'),
  probeStart: (id, timy) => call('probeStart', id, timy),
  probeStop: () => call('probeStop'),
  onProbe: (cb) => listen<ProbeEvent>('probe', cb),
  checkLedger: (kind, address) => call('checkLedger', kind, address),
  createDraft: () => call('createDraft'),
  update: (id, patch) => call('update', id, patch),
  connect: (id, kind, url) => call('connect', id, kind, url),
  setPaused: (id, paused) => call('setPaused', id, paused),
  forgetKey: (id) => call('forgetKey', id),
  remove: (id) => call('remove', id),
  setApp: (patch) => call('setApp', patch),
  log: (id) => call('log', id),
  onLog: (cb) => listen<{ id: string; line: string; labelled: string }>('log', cb),
  feed: (id) => call('feed', id),
  onFeed: (cb) => {
    const fn = (_e: IpcRendererEvent, id: string, entry: FeedEntry) => cb(id, entry);
    ipcRenderer.on('feed', fn);
    return () => ipcRenderer.off('feed', fn);
  },
  sendTest: (id) => call('sendTest', id),
  simulate: (id, channel) => call('simulate', id, channel),
  openExternal: (url) => call('openExternal', url),
  showDataFolder: () => call('showDataFolder'),
  closeWindow: () => call('closeWindow'),
};

contextBridge.exposeInMainWorld('apturo', bridge);
