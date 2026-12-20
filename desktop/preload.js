// The only bridge the shell exposes, used by the shell's own pages: Retry on the wait and
// error pages, the setup wizard and the model manager. It loads on the served UI too
// (http://127.0.0.1:port), which may only ask for the model manager's window and hear that the
// models changed: main.js ignores every other call that does not come from a file:// page.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sutdio", {
  retry: () => ipcRenderer.send("retry"),
  openSetup: () => ipcRenderer.send("open-setup"),
  wizard: (action, arg) => ipcRenderer.invoke("wizard", action, arg),
  openModels: () => ipcRenderer.send("open-models"),
  onModelsChanged: (cb) => ipcRenderer.on("models-changed", () => cb()),
  models: (action, arg) => ipcRenderer.invoke("models", action, arg),
  onModels: (cb) => ipcRenderer.on("models-event", (_e, event, payload) => cb(event, payload)),
  onWizard: (cb) => ipcRenderer.on("wizard-event", (_e, event, payload) => cb(event, payload)),
});
