// Starts the final render backend alone: node server/render-server.mjs
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createRenderBackend, isLocalOrigin } from "./render-backend.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.RINGHER_BACKEND_PORT ?? 3003);
const backend = createRenderBackend({
  allowOrigin: isLocalOrigin,
  pipelineDir: path.join(root, "pipeline"),
  rendersRoot: process.env.RINGHER_RENDERS ?? path.join(root, "renders"),
});
backend.listen(port).then(
  (actual) => console.log(`RingHer render backend: http://127.0.0.1:${actual}`),
  (error) => {
    console.error(`Render backend could not start on port ${port}: ${error.message}`);
    process.exit(1);
  },
);
