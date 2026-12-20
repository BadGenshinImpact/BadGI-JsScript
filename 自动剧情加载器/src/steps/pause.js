import * as panel from "../../utils/overlay.js";
import { safePoint, interruptibleSleep } from "../common/control.js";

export async function waitForPauseKey(reason, instruction = {}, context = {}) {
  const key = panel.normKeyName(settings.pause);
  if (!key) throw new Error("请先配置暂停键");
  const name = (context.processPath || "").replace(/^process[\\/]/, "").replace(/[\\/]process\.json$/i, "");
  const line = instruction.line ? "第 " + instruction.line + " 行" : "步骤 " + ((context.currentIndex ?? 0) + 1);
  const detail = instruction.type === "暂停" && instruction.raw ? "" : reason;
  const message = [name, line, instruction.raw || instruction.type, detail, "按 " + key + " 继续"]
    .filter(Boolean).join("\n").slice(0, 500);
  await interruptibleSleep(1000);
  const before = String(settings.pauseBeforeKey || "").trim();
  if (before) {
    try { keyPress(before); } catch (error) { log.warn("暂停前按键失败 " + error.message); }
  }
  let paused = true;
  const resume = pressed => {
    if (!panel.isInteractPaused() && panel.normKeyName(pressed) === key) paused = false;
  };
  if (!panel.subscribeKey(resume)) throw new Error("暂停键监听注册失败，流程已停止");
  try {
    log.warn(message);
    panel.notifyPause(reason);
    if (settings.xiaoxitongzhi) notification.error(message);
    while (paused) {
      await safePoint();
      await sleep(100);
    }
    await safePoint();
    panel.notifyResume();
  } finally {
    panel.unsubscribeKey(resume);
  }
  await interruptibleSleep(1000);
}
