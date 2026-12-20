import { runPatrol } from "./patrol.js";
import { snapshotTriggers, restoreTriggers } from "../common/realtime-triggers.js";
import { resolveSiblingPath } from "../common/path-utils.js";
import * as panel from "../../utils/overlay.js";
import { safePoint } from "../common/control.js";

export async function patrolStep(data, processPath) {
  const path = resolveSiblingPath(processPath, data);
  const config = JSON.parse(file.readTextSync(path));
  const routeDir = resolveSiblingPath(path, "");
  const previous = snapshotTriggers();
  try {
    restoreTriggers({
      autoSkip: { enabled: true }, autoPick: { enabled: false }, autoEat: { enabled: false }
    });
    await runPatrol({ ...config, routeFile: config.route || config.routeFile }, {
      routeDir, imageDir: "Data/RecognitionObject/", prompts: routeDir + "交互识别/",
      async poll(release) {
        panel.pumpAndBeat();
        if (panel.isInteractRequested() || panel.hasInterruptRequest()) {
          release();
          await safePoint();
        }
      }
    });
  } finally {
    restoreTriggers(previous);
  }
}
