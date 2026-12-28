const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  onImageDetected: (cb) => ipcRenderer.on('image-detected', (_, data) => cb(data)),
  onExternalImages: (cb) => ipcRenderer.on('external-images', (_, data) => cb(data)),
  getDefaultDir: () => ipcRenderer.invoke('get-default-dir'),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  openFolder: (dir) => ipcRenderer.invoke('open-folder', dir),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  beginBatch: (batchId) => ipcRenderer.invoke('begin-batch', batchId),
  endBatch: (batchId) => ipcRenderer.invoke('end-batch', batchId),
  fetchImageRaw: (payload) => ipcRenderer.invoke('fetch-image-raw', payload),
  saveImageFile: (payload) => ipcRenderer.invoke('save-image-file', payload),
  downloadAndSaveDirect: (payload) => ipcRenderer.invoke('download-and-save-direct', payload),
  captureWebviewSlice: (payload) => ipcRenderer.invoke('capture-webview-slice', payload),
  clearBrowserCache: () => ipcRenderer.invoke('clear-browser-cache'),
  setBlockPopups: (enabled) => ipcRenderer.invoke('set-block-popups', enabled),
  setKeepAwake: (enabled) => ipcRenderer.invoke('set-keep-awake', enabled)
});
