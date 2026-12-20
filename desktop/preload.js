// The only bridge the shell exposes. Retry and the setup wizard are for the shell's own
// file:// pages, the model manager for the app's page (http://127.0.0.1:port/). It loads on
// both, and main.js ignores a call that comes from the wrong one.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sutdio", {
  retry: () => ipcRenderer.send("retry"),
  openSetup: () => ipcRenderer.send("open-setup"),
  wizard: (action, arg) => ipcRenderer.invoke("wizard", action, arg),
  onShowModels: (cb) => ipcRenderer.on("show-models", () => cb()),
  onModelsChanged: (cb) => ipcRenderer.on("models-changed", () => cb()),
  models: (action, arg) => ipcRenderer.invoke("models", action, arg),
  onModels: (cb) => ipcRenderer.on("models-event", (_e, event, payload) => cb(event, payload)),
  onWizard: (cb) => ipcRenderer.on("wizard-event", (_e, event, payload) => cb(event, payload)),
});
