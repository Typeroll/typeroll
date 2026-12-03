// The renderer's only door to the agent: a fixed set of calls, no Node access.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('agent', {
  snapshot: () => ipcRenderer.invoke('agent:snapshot'),
  signIn: input => ipcRenderer.invoke('agent:sign-in', input),
  cancelSignIn: () => ipcRenderer.invoke('agent:cancel-sign-in'),
  signOut: () => ipcRenderer.invoke('agent:sign-out'),
  pause: () => ipcRenderer.invoke('agent:pause'),
  resume: () => ipcRenderer.invoke('agent:resume'),
  setConcurrency: value => ipcRenderer.invoke('agent:concurrency', value),
  refreshEngine: () => ipcRenderer.invoke('agent:refresh-engine'),
  checkUpdates: () => ipcRenderer.invoke('agent:check-updates'),
  setupDetect: () => ipcRenderer.invoke('setup:detect'),
  setupRun: id => ipcRenderer.invoke('setup:run', id),
  setupCancel: () => ipcRenderer.invoke('setup:cancel'),
  copy: value => ipcRenderer.invoke('setup:copy', value),
  openPortal: () => ipcRenderer.invoke('agent:open-portal'),
  openRelease: () => ipcRenderer.invoke('agent:open-release'),
  onChange: listener => { ipcRenderer.on('agent:change', (_event, snapshot) => listener(snapshot)); },
});
