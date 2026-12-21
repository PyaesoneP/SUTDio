// The only bridge the shell exposes, and each page gets only its own half. Retry and the setup
// wizard are for the shell's own file:// pages; the model manager is for the app's page
// (http://127.0.0.1:port/). main.js checks every call's sender as well, so a page that slips
// past this split still gets nothing done.
const { contextBridge, ipcRenderer } = require("electron");

const shellPage = location.protocol === "file:" && /\/(wait|error|wizard)\.html$/.test(location.pathname);
// main.js passes the server's port, so a page on any other local port gets nothing
const portArg = process.argv.find((a) => a.startsWith("--sutdio-port="));
const appPort = portArg ? portArg.slice("--sutdio-port=".length) : null;
const appPage = location.protocol === "http:" && location.hostname === "127.0.0.1" && location.pathname === "/"
  && appPort !== null && location.port === appPort;

if (shellPage) {
  contextBridge.exposeInMainWorld("sutdio", {
    retry: () => ipcRenderer.send("retry"),
    openSetup: () => ipcRenderer.send("open-setup"),
    wizard: (action, arg) => ipcRenderer.invoke("wizard", action, arg),
    onWizard: (cb) => ipcRenderer.on("wizard-event", (_e, event, payload) => cb(event, payload)),
  });
} else if (appPage) {
  contextBridge.exposeInMainWorld("sutdio", {
    onShowModels: (cb) => ipcRenderer.on("show-models", () => cb()),
    onModelsChanged: (cb) => ipcRenderer.on("models-changed", () => cb()),
    models: (action, arg) => ipcRenderer.invoke("models", action, arg),
    onModels: (cb) => ipcRenderer.on("models-event", (_e, event, payload) => cb(event, payload)),
  });
}
