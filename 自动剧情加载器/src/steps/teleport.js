// 传送指令：调用 genshin.tp 传送到坐标；支持可选 force、并行到达检测与失败兜底。
// 依赖：log / sleep / settings / notification / genshin / file / RecognitionObject /
//       captureGameRegion / dispatcher / 主界面识别 / 等待返回主界面。

import { isInMainUI, paimonMenuRo, exitBtnRo } from "../common/main-ui.js";
import { processWaitMainUI } from "./timers.js";

// ---------------- 传送并行等待（数据里带「并行」时启用） ----------------
// genshin.tp 不支持 JS 传入取消令牌，内部用全局令牌且自带 60s 完成等待；
// 传到位后宿主只认左上角「派蒙菜单」图标，落在话事处等显示「退出」的区域会一直等到 60s 才抛错。
// 并行模式保留原生调用不变，另起只读截图状态机：看到大地图 → 回到主界面/对话并稳定一段
// 时间（稳定窗口同时用于确认原生 API 没有立即报错）后，不再等待原生 Promise，直接继续流程。
// 原生 Promise 仍挂 catch 并登记到 pendingTeleports，脚本结束前统一 await 收尾。
const TELEPORT_PARALLEL = {
  pollIntervalMs: 200,
  mapWaitMaxMs: 20000, // 调 tp 后多久看不到大地图就放弃状态机，回到普通等待
  arriveHoldMs: 4000, // 到达主界面/对话后的默认稳定时长；可用「超时=N」覆盖
  totalMaxMs: 60000, // 与宿主传送超时一致
};

const pendingTeleports = new Set();

// 地图界面 UI 边框模板（缩放滑条按钮 / 地图设置按钮）：不随地区变化，取自宿主 QuickTeleport 资产。
// 惰性加载并缓存；返回 null 表示模板不可用，调用方降级为普通等待。
const mapChromeDetectors = (() => {
  let cached;
  const load = (name, w, h, ratio) => {
    try {
      const mat = file.ReadImageMatWithResizeSync(
        `Data/RecognitionObject/${name}`,
        Math.max(1, Math.round(w * ratio)),
        Math.max(1, Math.round(h * ratio))
      );
      return RecognitionObject.TemplateMatch(mat, 0, 0, genshin.width, genshin.height);
    } catch (e) {
      log.warn("加载地图模板失败: {name} {e}", name, e);
      return null;
    }
  };
  return () => {
    if (cached !== undefined) return cached;
    const ratio = genshin.width / 1920;
    const scaleRo = load("MapScaleButton.png", 25, 24, ratio);
    const settingsRo = load("MapSettingsButton.png", 33, 32, ratio);
    cached = scaleRo || settingsRo ? { scaleRo, settingsRo } : null;
    return cached;
  };
})();

// 对话界面图标（宿主 AutoSkip 的 disabled_ui 同款），用于把「进入剧情」也当作到达态
const talkIconDetector = (() => {
  let cached;
  return () => {
    if (cached !== undefined) return cached;
    try {
      const ratio = genshin.width / 1920;
      const mat = file.ReadImageMatWithResizeSync(
        "Data/RecognitionObject/IconInTalk.png",
        Math.max(1, Math.round(28 * ratio)),
        Math.max(1, Math.round(20 * ratio))
      );
      cached = RecognitionObject.TemplateMatch(
        mat,
        0,
        0,
        Math.max(1, Math.round(500 * ratio)),
        Math.max(1, Math.round(200 * ratio))
      );
    } catch (e) {
      log.warn("加载对话图标模板失败: {e}", e);
      cached = null;
    }
    return cached;
  };
})();

// 一次截图同时判定主界面/对话/地图；只读截图，不产生任何输入。
// 返回 "main" | "talk" | "map" | "other"。
// sawMap=false 时只识别地图：在确认大地图出现之前不看主界面/对话，
// 这样调用 tp 最初几秒即使开图键被吞、一直停在主界面也不会被误判为已到达。
// 当前是否处于大地图界面：只凭地图边框模板判断，模板不可用时返回 false。
// 块头流程按 V 后的界面守卫也会复用此判断，避免误把大地图当主界面。
export function isMapUiOpen() {
  const mapChrome = mapChromeDetectors();
  if (!mapChrome) return false;
  const region = captureGameRegion();
  try {
    if (mapChrome.scaleRo && !region.Find(mapChrome.scaleRo).isEmpty()) return true;
    if (mapChrome.settingsRo && !region.Find(mapChrome.settingsRo).isEmpty()) return true;
    return false;
  } finally {
    region.dispose();
  }
}

function detectTeleportUi(sawMap) {
  const region = captureGameRegion();
  try {
    const mapChrome = mapChromeDetectors();
    const probes = sawMap
      ? [
          ["main", paimonMenuRo],
          ["main", exitBtnRo],
          ["talk", talkIconDetector()],
          ["map", mapChrome && mapChrome.scaleRo],
          ["map", mapChrome && mapChrome.settingsRo],
        ]
      : [
          ["map", mapChrome && mapChrome.scaleRo],
          ["map", mapChrome && mapChrome.settingsRo],
        ];
    for (const [kind, ro] of probes) {
      if (!ro) continue;
      if (!region.Find(ro).isEmpty()) return kind;
    }
    return "other";
  } finally {
    region.dispose();
  }
}

function teleportErrorInfo(e) {
  const msg = e && e.message ? e.message : String(e);
  const type = e && e.name ? e.name : typeof e;
  return { type, msg };
}

// 传送失败兜底：保持原有行为（先脚本层软判断主界面，必要时原生恢复主界面）
async function handleTeleportFailure(e) {
  const { type: tpErrType, msg: tpErrMsg } = teleportErrorInfo(e);
  log.error("传送异常（已兜底，不中断流程）: {type} {msg}", tpErrType, tpErrMsg);
  if (settings.xiaoxitongzhi) notification.error("传送异常（已兜底）: " + tpErrMsg);
  // 先跑脚本层软等待（最多 3 秒，3 次 × 1 秒）：isInMainUI 会把「退出」键也算作主界面（话事处即此情况），识别到就无需原生兜底
  // 这里沿用 2.0 的 processWaitMainUI（interruptibleSleep），用户切换/放弃剧情时会被中断；不改成 1.48 的普通 sleep，避免用户已接管后继续调 returnMainUi
  await processWaitMainUI(3);
  if (!isInMainUI()) {
    // 仍未回到主界面才调原生 returnMainUi（会 Esc 多次并点退出键），避免不必要的 8 次 Esc
    try {
      await genshin.returnMainUi();
      await sleep(500);
    } catch (e2) {
      log.warn("传送失败后恢复主界面也失败: {msg}", e2 && e2.message ? e2.message : e2);
    }
  }
}

/**
 * 脚本结束前收尾：等待并行传送提前放行后仍挂着的原生 tp Promise 全部结束（通常已在等宿主 60s 超时）。
 * @returns {Promise<void>}
 */
export async function settlePendingTeleports() {
  if (pendingTeleports.size === 0) return;
  log.info("等待后台传送任务收尾（共{count}个，最多原生60秒超时）", pendingTeleports.size);
  while (pendingTeleports.size > 0) {
    const pending = Array.from(pendingTeleports);
    await Promise.all(pending);
    for (const p of pending) pendingTeleports.delete(p);
  }
}

// 「并行」模式：原生 tp 照常启动，同时用只读状态机检测到达；到达且稳定后提前继续。
// arriveHoldMs 为本次传送的到达稳定时长（来自指令的可选「超时=N」，缺省用默认值）。
async function runTeleportInParallel(x, y, force, arriveHoldMs) {
  const holdMs = arriveHoldMs > 0 ? arriveHoldMs : TELEPORT_PARALLEL.arriveHoldMs;
  if (!mapChromeDetectors()) {
    log.warn("并行传送：地图模板不可用，降级为普通传送");
    try {
      await genshin.tp(x, y, force);
    } catch (e) {
      await handleTeleportFailure(e);
    }
    return;
  }

  let state = "pending"; // pending | resolved | rejected
  let failReason = null;
  let released = false;
  const tpPromise = genshin.tp(x, y, force);
  const tracked = tpPromise.then(
    () => {
      if (state === "pending") state = "resolved";
    },
    (err) => {
      if (state === "pending") {
        state = "rejected";
        failReason = err;
      }
      if (released) {
        const info = teleportErrorInfo(err);
        log.info("并行传送：提前继续后，原生传送最终返回失败（已忽略）: {type} {msg}", info.type, info.msg);
      }
    }
  );
  // tracked 已挂失败处理，不会产生未处理拒绝；脚本结束前由 settlePendingTeleports 收尾
  pendingTeleports.add(tracked);
  tracked.then(() => pendingTeleports.delete(tracked));

  const startAt = Date.now();
  let sawMap = false;
  let arrivedAt = 0;
  let arrivedKind = null;
  while (Date.now() - startAt < TELEPORT_PARALLEL.totalMaxMs) {
    if (state === "resolved") {
      log.info("并行传送：原生传送正常返回，直接继续");
      return;
    }
    if (state === "rejected") {
      await handleTeleportFailure(failReason);
      return;
    }

    const ui = detectTeleportUi(sawMap);
    if (!sawMap) {
      if (ui === "map") {
        sawMap = true;
        log.info("并行传送：检测到大地图界面");
      } else if (Date.now() - startAt >= TELEPORT_PARALLEL.mapWaitMaxMs) {
        log.warn(
          "并行传送：{ms}ms 内未识别到大地图，放弃快速放行，回到普通等待",
          TELEPORT_PARALLEL.mapWaitMaxMs
        );
        break;
      }
    } else if (ui === "main" || ui === "talk") {
      if (arrivedAt === 0) {
        arrivedAt = Date.now();
        arrivedKind = ui;
        log.info("并行传送：检测到{kind}，稳定确认中", ui === "main" ? "回到主界面" : "进入剧情对话");
      } else if (Date.now() - arrivedAt >= holdMs) {
        // 稳定窗口内原生 API 未报错，按已到位提前放行
        released = true;
        log.info(
          "并行传送：已稳定到达{kind}且原生传送未返回错误，提前继续后续流程",
          arrivedKind === "main" ? "主界面" : "剧情对话"
        );
        return;
      }
    } else {
      // 加载画面或地图重新出现（失败重试）：重置到达确认
      arrivedAt = 0;
      arrivedKind = null;
      if (ui === "map") sawMap = true;
    }

    await sleep(TELEPORT_PARALLEL.pollIntervalMs);
  }

  // 状态机超时/放弃：回到普通等待与兜底
  try {
    await tpPromise;
  } catch (e) {
    await handleTeleportFailure(e);
  }
}

/**
 * 通用传送指令：解析 x,y[,force] 以及可选「并行」「超时=毫秒」标记，调用 genshin.tp。
 * 不传 force 默认传送到附近锚点（内部自带重试）；未出现「并行」时「超时」参数忽略。
 * 支持中英文逗号、空格分隔；示例：`传送 -1127.7383,1602.9355 并行 超时=10000`。
 * @param {string} data 指令参数
 * @returns {Promise<void>}
 */
export async function runTeleportInstruction(data) {
  const raw = String(data == null ? "" : data).trim();
  if (!raw) {
    log.warn("传送指令缺少坐标: {data}", data);
    return;
  }
  const tokens = raw.split(/[,，\s]+/).filter((s) => s !== "");
  let parallel = false;
  let holdTimeoutRaw = null;
  let holdTimeoutMs = NaN;
  const rest = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "并行") {
      parallel = true;
      continue;
    }
    // 超时参数支持「超时=毫秒」与空格写法「超时 毫秒」
    if (t === "超时") {
      const next = tokens[i + 1];
      holdTimeoutRaw = next !== undefined ? `超时 ${next}` : "超时";
      holdTimeoutMs = next !== undefined && /^\d+$/.test(next) ? parseInt(next, 10) : NaN;
      if (next !== undefined) i++;
      continue;
    }
    const tm = /^超时=(.+)$/u.exec(t);
    if (tm) {
      holdTimeoutRaw = t;
      holdTimeoutMs = /^\d+$/.test(tm[1]) ? parseInt(tm[1], 10) : NaN;
      continue;
    }
    rest.push(t);
  }
  const x = parseFloat(rest[0]);
  const y = parseFloat(rest[1]);
  if (isNaN(x) || isNaN(y)) {
    log.warn("传送指令坐标无效: {data}", data);
    return;
  }
  let force = false;
  if (rest[2] !== undefined) {
    if (/^(1|true|yes|force|强制)$/i.test(rest[2])) {
      force = true;
    } else {
      log.warn("传送指令忽略未知参数: {token}", rest[2]);
    }
  }
  if (rest.length > 3) {
    log.warn("传送指令忽略多余参数: {extra}", rest.slice(3).join(" "));
  }
  if (parallel) {
    let holdMs = TELEPORT_PARALLEL.arriveHoldMs;
    if (holdTimeoutRaw !== null) {
      if (Number.isFinite(holdTimeoutMs) && holdTimeoutMs > 0) {
        holdMs = holdTimeoutMs;
      } else {
        log.warn("传送指令超时参数无效，使用默认 {ms}ms: {token}", TELEPORT_PARALLEL.arriveHoldMs, holdTimeoutRaw);
      }
    }
    log.info("传送: ({x},{y}) force={force} parallel=true 稳定={hold}ms", x, y, force, holdMs);
    await runTeleportInParallel(x, y, force, holdMs);
    return;
  }
  log.info("传送: ({x},{y}) force={force} parallel=false", x, y, force);
  try {
    await genshin.tp(x, y, force);
  } catch (e) {
    await handleTeleportFailure(e);
  }
}
