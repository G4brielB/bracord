const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('picker', {
    getSources: () => ipcRenderer.invoke('picker:list'),
    choose: (id) => ipcRenderer.send('picker:choose', id),
    cancel: () => ipcRenderer.send('picker:cancel'),
});