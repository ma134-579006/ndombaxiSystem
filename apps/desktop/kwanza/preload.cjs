/**
 * LPS Kwanza (Windows) — ponte mínima para a ATUALIZAÇÃO AUTOMÁTICA.
 * A página só pode pedir «instala a versão nova»; o processo principal é que
 * verifica a versão e o endereço oficial (nunca vêm da página).
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lpsKwanzaUpdate', {
  install: () => ipcRenderer.invoke('kwanza:update-install'),
  onProgress: (fn) => {
    const handler = (_e, p) => fn(p);
    ipcRenderer.on('kwanza:update-progress', handler);
    return () => ipcRenderer.removeListener('kwanza:update-progress', handler);
  },
});
