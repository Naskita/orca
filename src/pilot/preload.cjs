const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('orcaPilot', {
  invoke: (op, arg) => ipcRenderer.invoke('pilot:action', op, arg),
  subscribe: (fn) => {
    const handler = (_event, state) => fn(state)
    ipcRenderer.on('pilot:state', handler)
    return () => ipcRenderer.off('pilot:state', handler)
  }
})
