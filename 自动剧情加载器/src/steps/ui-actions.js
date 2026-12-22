// UI 操作指令：按文本交互、按坐标点击、模板图匹配、OCR 文本点击与返回主界面。
// 依赖：file / log / genshin / RecognitionObject / captureGameRegion / click / sleep。

import { clickTargetByText } from "../common/ui-utils.js";
import { normalizeText, similarity, makeReferenceOcrRo } from "../common/utils.js";
import { safePoint, interruptibleSleep } from "../common/control.js";

// 游戏画面按 1920×1080 基准匹配模板图
const SCREEN_WIDTH = 1920;
const SCREEN_HEIGHT = 1080;
// 模板图匹配阈值；OCR 文本点击要求的最低相似度
const TEMPLATE_THRESHOLD = 0.8;
const OCR_TEXT_MIN_SIMILARITY = 0.6;
// 找到目标文本后先等待一段时间再点击，避免 OCR 刚命中就瞬间点击
const CLICK_BEFORE_MS = 600;
// 点击后等待界面响应的时间
const CLICK_SETTLE_MS = 300;

/**
 * 按文本查找目标并交互，命中后等待界面响应。
 * @param {string} data 目标文本；为空时不执行
 * @returns {Promise<void>}
 */
export async function interactWithTarget(data) {
  if (data) {
    await clickTargetByText(data);
    await sleep(CLICK_SETTLE_MS);
  }
}

/**
 * 解析“x,y”坐标并点击；坐标非法时仅记录警告。
 * @param {string} data 以半角或全角逗号分隔的坐标文本
 * @returns {Promise<void>}
 */
export async function clickAtCoordinates(data) {
  const parts = String(data).split(/[,，]/);
  const cx = parseInt(parts[0], 10);
  const cy = parseInt(parts[1], 10);
  if (!isNaN(cx) && !isNaN(cy)) {
    log.info("点击坐标: ({x}, {y})", cx, cy);
    click(cx, cy);
    await sleep(CLICK_SETTLE_MS);
  } else {
    log.warn("点击指令格式错误，应为：点击 x,y，实际：{data}", data);
  }
}

// 解析流程包内的图像模板：优先 assets/（JS 资源约定），兼容旧流程根目录；重复时记录错误提醒去重
export function resolveProcessImagePath(processPath, imagePath) {
  const dir = processPath.replace(/[^\\/]+$/, "");
  const pathExists = (p) => {
    try {
      return file.isExists(p);
    } catch (e) {
      return false;
    }
  };
  const assetsPath = dir + "assets/" + imagePath;
  const legacyPath = dir + imagePath;
  const inAssets = pathExists(assetsPath);
  const inRoot = pathExists(legacyPath);
  if (inAssets && inRoot) {
    log.error("图像匹配模板重复：{path} 同时存在于流程根目录与 assets/，请脚本包作者去重", imagePath);
  }
  return inAssets ? assetsPath : legacyPath;
}

/**
 * 在流程包内读取模板图（优先 assets/，兼容旧流程根目录），在整屏范围内匹配并点击。
 * 截图与模板在 finally 中释放，无论是否命中。
 * @param {string} data 模板图相对文件名
 * @param {string} processPath 流程文件路径，用于定位模板所在目录
 * @returns {Promise<void>}
 */
export async function clickByImageMatch(data, processPath) {
  const imagePath = String(data);
  const fullPath = resolveProcessImagePath(processPath, imagePath);
  log.info("图像匹配: {path}", fullPath);
  try {
    const template = file.ReadImageMatSync(fullPath);
    const screen = captureGameRegion();
    try {
      const ro = RecognitionObject.templateMatch(template, 0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);
      ro.Threshold = TEMPLATE_THRESHOLD;
      const found = screen.find(ro);
      if (!found.isEmpty()) {
        found.click();
        log.info("图像匹配成功，已点击");
        await sleep(CLICK_SETTLE_MS);
      } else {
        log.warn("图像匹配未找到: {path}", fullPath);
      }
    } finally {
      screen.dispose();
      template.dispose();
    }
  } catch (e) {
    log.error("图像匹配失败: {e}", e);
  }
}

/**
 * 在指定区域 OCR，按文本相似度选取最佳匹配并点击。
 * 参数格式为“x,y,w,h,文字 [超时=毫秒]”；超时支持“超时=毫秒”与“超时 毫秒”两种写法。
 * 不传超时则保持单次识别；传入超时后循环轮询，超时仍未找到则记录错误并继续流程。
 * 截图在每次识别后由 finally 释放。
 * @param {string} data 区域坐标、目标文字与可选超时
 * @returns {Promise<void>}
 */
export async function clickByOcrText(data) {
  // 可选尾参「超时=毫秒」/「超时 毫秒」：在超时内循环轮询识别并点击，超时后打印错误日志继续流程；
  // 未指定超时则保持原单次识别行为（向后兼容）。
  let ocrData = String(data);
  let timeoutMs = 0;
  const tmo = /(?:^|\s)超时(?:\s*=\s*|\s+)(\d+)\s*$/u.exec(ocrData);
  if (tmo) {
    timeoutMs = parseInt(tmo[1], 10) || 0;
    ocrData = ocrData.slice(0, ocrData.length - tmo[0].length).trim();
  }
  const ocrParts = ocrData.split(/[,，]/);
  if (ocrParts.length < 5) {
    log.warn("点击文字指令格式错误，应为：点击文字 x,y,w,h,文字 [超时=毫秒]，实际：{data}", data);
    return;
  }
  const ox = parseInt(ocrParts[0], 10);
  const oy = parseInt(ocrParts[1], 10);
  const ow = parseInt(ocrParts[2], 10);
  const oh = parseInt(ocrParts[3], 10);
  const targetText = ocrParts.slice(4).join(",");
  if (isNaN(ox) || isNaN(oy) || isNaN(ow) || isNaN(oh)) {
    log.warn("点击文字坐标无效: {data}", data);
    return;
  }
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0;
  log.info(
    "点击文字: 区域({x},{y},{w},{h}) 目标文字: {text}{timeout}",
    ox, oy, ow, oh, targetText, timeoutMs > 0 ? `，超时=${timeoutMs}ms` : ""
  );
  try {
    let found = false;
    while (!found) {
      // 超时轮询期间也要响应用户切换/放弃剧情
      await safePoint();
      let bestMatch = null;
      let bestSim = 0;
      const screen = captureGameRegion();
      try {
        // 与 1.48 一致：区域坐标按 1920×1080 参考画布换算
        const ro = makeReferenceOcrRo({ X: ox, Y: oy, WIDTH: ow, HEIGHT: oh });
        const regions = screen.findMulti(ro);
        for (let i = 0; i < regions.Count; i++) {
          const txt = normalizeText(regions[i].Text);
          const sim = similarity(txt, normalizeText(targetText));
          if (sim > bestSim) {
            bestSim = sim;
            bestMatch = regions[i];
          }
        }
        if (bestMatch && bestSim >= OCR_TEXT_MIN_SIMILARITY) {
          // 找到目标后保留 600ms 再点击；等待期间仍响应切换/放弃剧情
          await interruptibleSleep(CLICK_BEFORE_MS);
          bestMatch.click();
          log.info("点击文字成功，相似度: {sim}", bestSim.toFixed(2));
          await sleep(CLICK_SETTLE_MS);
          found = true;
        } else if (timeoutMs <= 0) {
          log.warn("点击文字未找到匹配: 目标={text}，最高相似度={sim}", targetText, bestSim.toFixed(2));
          found = true;
        }
      } finally {
        screen.dispose();
      }
      if (!found) {
        if (Date.now() >= deadline) {
          log.error("点击文字超时({timeout}ms)未找到匹配: 目标={text}，最高相似度={sim}", timeoutMs, targetText, bestSim.toFixed(2));
          found = true;
        } else {
          await sleep(CLICK_SETTLE_MS);
        }
      }
    }
  } catch (e) {
    log.error("点击文字失败: {e}", e);
  }
}

/**
 * 返回游戏主界面并等待界面切换完成。
 * @returns {Promise<void>}
 */
export async function returnToMainUI() {
  log.info("执行返回主界面");
  await genshin.returnMainUi();
  await sleep(500);
}
