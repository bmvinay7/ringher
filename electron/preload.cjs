// RingHer Mac app: preload script. It gives the page `window.ringFitter`
// (see src/ring/host.ts). All file work is done in the main process.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const PREFIX = "--ring-fitter-backend=";
const argument = process.argv.find((value) => value.startsWith(PREFIX));
const listeners = new Set();
let announced = false;

ipcRenderer.on("ring-fitter:command", (_event, command) => {
  for (const listener of listeners) {
    try {
      listener(command);
    } catch (error) {
      console.error(error);
    }
  }
});

contextBridge.exposeInMainWorld("ringFitter", {
  backendUrl: argument ? argument.slice(PREFIX.length) : undefined,
  onCommand(listener) {
    listeners.add(listener);
    // The main process holds commands until the page listens.
    if (!announced) {
      announced = true;
      ipcRenderer.send("ring-fitter:ready");
    }
    return () => {
      listeners.delete(listener);
    };
  },
  saveBytes: (bytes, suggestedName) => ipcRenderer.invoke("ring-fitter:save-bytes", bytes, suggestedName),
  saveRenderFile: (sourcePath, suggestedName) =>
    ipcRenderer.invoke("ring-fitter:save-render-file", sourcePath, suggestedName),
  showInFinder: (target) => ipcRenderer.invoke("ring-fitter:show-in-finder", target),
  // Projects
  listProjects: () => ipcRenderer.invoke("ring-fitter:list-projects"),
  newProjectDialog: () => ipcRenderer.invoke("ring-fitter:new-project-dialog"),
  newProjectFromFiles: (files) =>
    ipcRenderer.invoke(
      "ring-fitter:new-project-from-paths",
      Array.from(files ?? [])
        .map((file) => {
          try {
            return webUtils.getPathForFile(file);
          } catch {
            return "";
          }
        })
        .filter(Boolean),
    ),
  openProject: (id) => ipcRenderer.invoke("ring-fitter:open-project", id),
  renameProject: (id, name) => ipcRenderer.invoke("ring-fitter:rename-project", id, name),
  duplicateProject: (id) => ipcRenderer.invoke("ring-fitter:duplicate-project", id),
  deleteProject: (id) => ipcRenderer.invoke("ring-fitter:delete-project", id),
  showProjectInFinder: (id) => ipcRenderer.invoke("ring-fitter:show-project-in-finder", id),
  goHome: () => ipcRenderer.invoke("ring-fitter:go-home"),
  loadProject: (id) => ipcRenderer.invoke("ring-fitter:load-project", id),
  saveProject: (id, patch) => ipcRenderer.invoke("ring-fitter:save-project", id, patch),
  // Screens library
  listScreens: () => ipcRenderer.invoke("ring-fitter:list-screens"),
  addScreensDialog: () => ipcRenderer.invoke("ring-fitter:add-screens-dialog"),
  addScreensFromFiles: (files) =>
    ipcRenderer.invoke(
      "ring-fitter:add-screens-from-paths",
      Array.from(files ?? [])
        .map((file) => {
          try {
            return webUtils.getPathForFile(file);
          } catch {
            return "";
          }
        })
        .filter(Boolean),
    ),
  renameScreen: (id, name) => ipcRenderer.invoke("ring-fitter:rename-screen", String(id), String(name)),
  removeScreen: (id) => ipcRenderer.invoke("ring-fitter:remove-screen", String(id)),
  getScreenImage: (id) => ipcRenderer.invoke("ring-fitter:get-screen-image", String(id)),
  // Render all
  renderAll: (ids) => ipcRenderer.invoke("ring-fitter:render-all", Array.isArray(ids) ? ids.map(String) : []),
  stopRenderAll: () => ipcRenderer.invoke("ring-fitter:stop-render-all"),
  renderAllStatus: () => ipcRenderer.invoke("ring-fitter:render-all-status"),
  renderFinishes: (id) => ipcRenderer.invoke("ring-fitter:render-finishes", String(id)),
  claimRenderStep: (id) => ipcRenderer.invoke("ring-fitter:claim-render-step", id),
  reportRenderStep: (id, report) => ipcRenderer.invoke("ring-fitter:report-render-step", id, report),
});
