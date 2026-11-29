import { composeToolcraftApp } from "@/toolcraft/runtime/react";

import { RingCanvas } from "../ring/ring-canvas";
import { ScreenLibraryControl } from "../ring/screen-library";
import { ringExportRenderer, ringPanelActionHandler } from "../ring/ring-export";
import { readPhotoAsset } from "../ring/ring-state";
import { getToolcraftSceneElementRect } from "@/toolcraft/runtime";
import { appSchema, screenLibraryControlType } from "./app-schema";

export const appComposition = composeToolcraftApp(appSchema, {
  actions: { onPanelAction: ringPanelActionHandler },
  controls: { renderers: { [screenLibraryControlType]: ScreenLibraryControl } },
  scene: {
    canvasContent: <RingCanvas />,
    rasterFrameRenderer: ringExportRenderer,
    sceneBoundsProvider: ({ state }) => {
      const photo = readPhotoAsset(state);
      return photo ? [getToolcraftSceneElementRect(photo)] : [];
    },
  },
});
