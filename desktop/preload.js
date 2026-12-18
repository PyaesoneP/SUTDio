// The only bridge the shell exposes, used by the shell's own pages: Retry on the wait and
// error pages, and the setup wizard. It loads on the served UI too (http://127.0.0.1:port),
// which never calls it, and main.js ignores any call that does not come from a file:// page.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sutdio", {
  retry: () => ipcRenderer.send("retry"),
  openSetup: () => ipcRenderer.send("open-setup"),
  wizard: (action, arg) => ipcRenderer.invoke("wizard", action, arg),
  onWizard: (cb) => ipcRenderer.on("wizard-event", (_e, event, payload) => cb(event, payload)),
});
