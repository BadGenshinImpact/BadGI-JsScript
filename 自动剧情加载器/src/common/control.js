import * as panel from "../../utils/overlay.js";

// 只在可以安全交还输入的边界响应切换。宿主执行中的路线由宿主先收尾。
export async function safePoint() {
  panel.pumpAndBeat();
  await panel.waitWhileInteracting();
  if (panel.hasInterruptRequest()) throw new Error("用户已切换或放弃剧情");
}

export async function interruptibleSleep(ms) {
  while (ms > 0) {
    await safePoint();
    const slice = panel.alive() ? Math.min(ms, 150) : ms;
    await sleep(slice);
    ms -= slice;
  }
  await safePoint();
}
