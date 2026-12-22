// 简单格式流程执行器：按任务描述 OCR 匹配对应步骤块并执行，维护断点与重试计数。
// 依赖：file / log / genshin / keyPress / sleep；解析与指令执行来自 flow 内模块。

import { normalizeText, easyOCR, similarity } from "../common/utils.js";
import { executeInstruction } from "./instruction-executor.js";

// 任务描述 OCR 区域（游戏画面左上角任务栏）
const TASK_DESC_OCR_REGION = { X: 75, Y: 240, WIDTH: 280, HEIGHT: 43 };
// 描述相似度达到该值才视为匹配成功
const DESC_MATCH_THRESHOLD = 0.9;
// 每轮最多检测次数，未匹配时按 V 再试
const DESC_DETECT_ATTEMPTS = 13;
// 同一次描述连续未变化时的最大重试次数
const MAX_RETRY = 2;
// 主循环安全上限，防止异常情况下无限运行
const SAFETY_LIMIT = 200;
// 各阶段的等待间隔
const DESC_RETRY_INTERVAL_MS = 1000;
const INSTRUCTION_INTERVAL_MS = 200;
const BLOCK_INTERVAL_MS = 500;

import { snapshotTriggers } from "../common/realtime-triggers.js";
import { safePoint, interruptibleSleep } from "../common/control.js";
import { isInMainUI } from "../common/main-ui.js";
import { isMapUiOpen } from "../steps/teleport.js";

// V 键兜底测试开关：true 走激进策略（并行持续检测主界面并 ESC 恢复，直到匹配到块头），
// false 走保守策略（按 V 后 600ms 检测大地图，打开则关闭）。
// 激进策略不确定是否会引发衍生问题，暂不暴露到设置页，先写死为 false；
// 需要测试时手动改成 true 即可。今后若需回退，可考虑把该开关放到流程文件里。
const vGuardTestMode = false;
// 按 V 后的豁免期：期间即使块头仍没识别到，也不会再次按 V（等 V 的追踪显示/地图关闭动画生效）
const V_PRESS_EXEMPT_MS = 1000;
let vPressExemptUntil = 0;

// 识别不到块头时按 V 触发追踪的兜底守卫：
// - 默认（vGuardTestMode 关闭）：按 V 后 600ms 检测大地图，若被打开则 ESC 关闭并加 1s 豁免期；
// - 测试模式（vGuardTestMode 开启）：仅按 V，不做大地图检测；并行检测主界面并 ESC 恢复
//   由调用方在第一次识别前通过 startVGuard 启动，全程覆盖直到匹配到块头。
// 说明：只适配「按 V 打开大地图」这个经常出现的情况，其它未知界面不做猜测式操作，
// 避免误按 ESC 反而打开派蒙菜单。
export async function pressVWithGuard() {
  if (Date.now() < vPressExemptUntil) {
    return;
  }
  keyPress("V");
  if (vGuardTestMode) {
    return;
  }
  await sleep(600);
  if (isMapUiOpen()) {
    log.info("按 V 后打开了大地图，自动关闭并进入 1s 豁免期");
    keyPress("VK_ESCAPE");
    vPressExemptUntil = Math.max(vPressExemptUntil, Date.now() + V_PRESS_EXEMPT_MS);
  }
}

// 测试模式专用：并行持续检测主界面，不在主界面则 ESC 关闭，直到调用返回的 stop 函数停止；
// 非测试模式返回 null，调用方无需判断开关。
export function startVGuard() {
  if (!vGuardTestMode) return null;
  let stop = false;
  (async () => {
    while (!stop) {
      if (!isInMainUI()) {
        keyPress("VK_ESCAPE");
        vPressExemptUntil = Math.max(vPressExemptUntil, Date.now() + V_PRESS_EXEMPT_MS);
        await sleep(400);
      } else {
        await sleep(300);
      }
    }
  })();
  return () => { stop = true; };
}

export function shouldCommitBlock(previous, recognized, completed) {
  return Boolean(completed && previous && recognized && recognized !== previous);
}

/**
 * 执行扩展简单格式脚本。
 * 无任务描述块时直接按默认块的指令顺序逐条执行；有任务描述块时，
 * 通过 OCR 识别当前任务描述选择块执行，并在描述变化时裁剪断点文件。
 * @param {{meta: Object, blocks: Array}} simpleScript 已解析的简单格式脚本
 * @param {string} processPath 流程文件路径，供指令定位相对资源
 * @param {string} resumeRelativePath 断点文件相对 resuming/ 的路径
 * @param {string} team 战斗队伍配置名
 * @param {string} elementTeam 元素采集队伍配置名
 * @returns {Promise<boolean>} 正常结束或收到“任务完成”返回 true；重试耗尽等失败出口返回 false
 */
export async function executeSimpleScriptFlow(simpleScript, processPath, resumeRelativePath, team, elementTeam) {
  const META = simpleScript.meta || {};
  const BLOCKS = Array.isArray(simpleScript.blocks) ? simpleScript.blocks : [];
  const defaultBlock = BLOCKS.find(b => b.isDefault) || null;
  // 指令执行上下文；teamState 在同一流程内共享，用于记录与恢复原始队伍
  const executionContext = {
    processPath,
    team,
    elementTeam,
    teamState: { originalTeam: simpleScript.teamState?.originalTeam ?? null },
  };

  if (META.author) log.info("作者: {author}", META.author);
  if (META.description) log.info("描述: {desc}", META.description);

  // 按描述查找时保留同名块的出现顺序。断点始终按原文件顺序写回。
  const groupMap = new Map();
  for (const block of BLOCKS) {
    if (block.isDefault) continue;
    if (!groupMap.has(block.descriptionNorm)) groupMap.set(block.descriptionNorm, []);
    groupMap.get(block.descriptionNorm).push(block);
  }
  const remaining = BLOCKS.slice();
  function save(done = false) {
    const checkpoint = {
      meta: META, blocks: done ? [] : remaining, completed: done,
      triggers: snapshotTriggers(), teamState: executionContext.teamState
    };
    if (file.writeTextSync("resuming/" + resumeRelativePath, JSON.stringify(checkpoint, null, 2)) === false) {
      throw new Error("保存剧情断点失败");
    }
  }

  const execCounter = new Map();

  // 在任务栏区域 OCR，取相似度最高的描述作为当前任务；低于阈值返回 null
  const detectCurrentDesc = async () => {
    const ocr = await easyOCR(TASK_DESC_OCR_REGION);
    let best = { sim: 0, descNorm: null };
    for (let i = 0; i < ocr.count; i++) {
      log.info("正在匹配任务区文本: {text}", ocr[i].text);
      const txt = normalizeText(ocr[i].text);
      for (const [descNorm] of groupMap) {
        if (!descNorm) continue;
        const sim = similarity(txt, descNorm);
        if (sim > best.sim) best = { sim, descNorm };
      }
    }
    if (ocr.count === 0) {
      log.info("未匹配到任务描述文本");
    }
    return best.sim >= DESC_MATCH_THRESHOLD ? best.descNorm : null;
  };

  if (!groupMap.size) {
    if (!defaultBlock) return !!simpleScript.completed;
    while (defaultBlock.instructions.length) {
      const result = await executeInstruction(defaultBlock.instructions[0], executionContext);
      defaultBlock.instructions.shift();
      const done = result === "DONE" || !defaultBlock.instructions.length;
      save(done);
      if (done) return true;
      await interruptibleSleep(INSTRUCTION_INTERVAL_MS);
    }
    return true;
  }

  let previous = null;
  let retryCount = 0;
  let misses = 0;
  for (let round = 0; round < SAFETY_LIMIT; round++) {
    await safePoint();
    await genshin.returnMainUi();
    let recognized = null;
    // 任务描述识别不到时按 V 触发追踪；按 V 后若误开大地图，自动 ESC 关闭并短暂豁免，避免反复打开
    const stopVGuard = startVGuard();
    for (let i = 0; i < DESC_DETECT_ATTEMPTS; i++) {
      await safePoint();
      recognized = await detectCurrentDesc();
      if (recognized) break;
      await pressVWithGuard();
      await interruptibleSleep(DESC_RETRY_INTERVAL_MS);
    }
    if (stopVGuard) stopVGuard();

    let block = defaultBlock;
    if (!recognized) {
      // OCR 空帧允许执行默认分支，但不能确认上一个任务已完成或重置重试计数。
      if (!block || ++misses > MAX_RETRY + 1) {
        log.error("无法识别任务描述，保留上次断点");
        return false;
      }
    } else {
      misses = 0;
      if (shouldCommitBlock(previous?.descriptionNorm, recognized, !!previous)) {
        const index = remaining.indexOf(previous);
        if (index >= 0) remaining.splice(index, 1);
        save();
      }
      if (previous?.descriptionNorm === recognized) {
        if (++retryCount > MAX_RETRY) {
          log.error("同一任务描述已重试2次，结束流程");
          return false;
        }
        block = previous;
      } else {
        retryCount = 0;
        const candidates = groupMap.get(recognized);
        const index = execCounter.get(recognized) || 0;
        block = candidates[Math.min(index, candidates.length - 1)];
        execCounter.set(recognized, index + 1);
      }
    }

    log.info("执行任务块 {desc}", block.description);
    for (const instr of block.instructions) {
      if (await executeInstruction(instr, executionContext) === "DONE") {
        save(true);
        return true;
      }
      await interruptibleSleep(INSTRUCTION_INTERVAL_MS);
    }
    if (recognized) previous = block;
    await interruptibleSleep(BLOCK_INTERVAL_MS);
  }
  log.error("流程循环达到安全上限，结束流程");
  return false;
}
