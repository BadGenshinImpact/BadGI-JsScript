import { parseRepeatableArgs, decideRepeat } from "../../utils/dsl.js";
import * as panel from "../../utils/overlay.js";
import { isInMainUI } from "../common/main-ui.js";
import { resolveSiblingPath } from "../common/path-utils.js";
import { safePoint, interruptibleSleep } from "../common/control.js";
import { waitForPauseKey } from "../steps/pause.js";

function imageFound(path) {
  const template = file.ReadImageMatSync(path);
  let screen, ro;
  try {
    ro = RecognitionObject.TemplateMatch(template, 0, 0, 1920, 1080);
    ro.Threshold = 0.8;
    screen = captureGameRegion();
    return !screen.find(ro).isEmpty();
  } finally {
    screen?.dispose();
    ro?.TemplateImageGreyMat?.dispose();
    template.dispose();
  }
}

export async function runRepeated(instruction, context, run) {
  const args = parseRepeatableArgs(instruction.data);
  if (!args.ok) throw new Error(args.error);
  try {
    for (let i = 1; i <= args.maxCount; i++) {
      await safePoint();
      if (args.condition !== "none") panel.sendLoopProgress(instruction, i, args.maxCount);
      await run({ data: args.path }, context.processPath);
      await safePoint();
      if (args.condition === "none") return;
      const matched = args.condition === "mainui" ? isInMainUI()
        : imageFound(resolveSiblingPath(context.processPath, args.image));
      const verdict = decideRepeat(args, i, matched);
      log.info(verdict.reason);
      if (verdict.action === "stop") return;
      if (verdict.action === "pause") return await waitForPauseKey(verdict.reason, instruction, context);
      await interruptibleSleep(200);
    }
  } finally {
    panel.clearLoopProgress();
  }
}
