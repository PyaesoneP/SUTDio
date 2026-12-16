// The only bridge the shell exposes. Used by the shell's own wait/error pages for the
// Retry button. The served UI (http://127.0.0.1:port) never talks to the main process.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sutdio", {
  retry: () => ipcRenderer.send("retry"),
});
