// 自动寻路：调整视野朝目标前进，分别用于追踪 NPC 对话与追踪地图图标。
// 依赖：log / file / RecognitionObject / captureGameRegion / keyPress / keyDown / keyUp / moveMouseBy / middleButtonClick / sleep / easyOCR / normalizeText。

// `Icon/` 目录没有 Question/Task 的模板，改用 Commission 目录下已有的素材
import { safePoint } from "../common/control.js";
import { easyOCR, normalizeText } from "../common/utils.js";

const ICON_TEMPLATE_PATH_OVERRIDES = {
  Question: ["Data/RecognitionObject/Commission/IconQuestionCommission.png"],
  Task: ["Data/RecognitionObject/Commission/IconTaskCommission.png"],
};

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

// 当前是否处于大地图界面：只凭地图边框模板判断，模板不可用时返回 false
const isMapUiOpen = () => {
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
};

// 按 V 后的豁免期：期间即使追踪图标仍没出现，也不会再次按 V（等 V 的追踪显示/地图关闭动画生效）
const V_PRESS_EXEMPT_MS = 1000;
let vPressExemptUntil = 0;

// 前进一小步（W + 两次空格），供追踪对话与追踪图标复用
async function advanceStep() {
  keyDown("w");
  try {
    await sleep(200);
    keyPress("VK_SPACE");
    await sleep(200);
    keyPress("VK_SPACE");
    await sleep(200);
  } finally {
    keyUp("w");
  }
  await sleep(200);
}

/**
 * 自动导航到 NPC 对话位置：按图标类型选取识别对象，调整视野并前进直到到达。
 * @param {string} [npcName=""] 目标 NPC 名称，用于到达判定
 * @param {string} [iconType=""] 图标类型（Bigmap / Question，其它按任务图标）；未指定时同时尝试 Bigmap 与 Task 模板
 * @returns {Promise<void>}
 * @throws {Error} 前进或视野调整超时时抛出
 */
export async function autoNavigateToTalk(npcName = "", iconType = "") {
  try {
    // 设置目标NPC名称
    const textArray = npcName;

    // 根据图标类型选择不同的识别对象
    // 图标类型大小写不敏感，兼容 "bigmap"/"Bigmap"/"question" 等写法
    const normalizedIconType = String(iconType || "").toLowerCase();
    let boxIconRos;
    if (normalizedIconType === "bigmap") {
      boxIconRos = [RecognitionObject.TemplateMatch(
        file.ReadImageMatSync(
          "Data/RecognitionObject/Commission/IconBigmapCommission.jpg"
        )
      )];
      log.info("使用大地图图标");
    }
    else if (normalizedIconType === "question") {
      boxIconRos = [RecognitionObject.TemplateMatch(
        file.ReadImageMatSync(
          "Data/RecognitionObject/Commission/IconQuestionCommission.png"
        )
      )];
      log.info("使用问号任务图标");
    }
    else if (normalizedIconType === "") {
      // 未指定：README 默认 Bigmap 而旧版实际落在 Task，两种模板都尝试以兼容两类流程
      boxIconRos = [
        RecognitionObject.TemplateMatch(
          file.ReadImageMatSync(
            "Data/RecognitionObject/Commission/IconBigmapCommission.jpg"
          )
        ),
        RecognitionObject.TemplateMatch(
          file.ReadImageMatSync(
            "Data/RecognitionObject/Commission/IconTaskCommission.png"
          )
        ),
      ];
      log.info("未指定图标类型，同时使用大地图与任务图标");
    }
    else {
      // 默认使用任务图标
      boxIconRos = [RecognitionObject.TemplateMatch(
        file.ReadImageMatSync(
          "Data/RecognitionObject/Commission/IconTaskCommission.png"
        )
      )];
      log.info("使用任务图标");
    }

    let advanceNum = 0; //前进次数

    middleButtonClick();
    await sleep(800);

    while (true) {
      // 1. 优先检查是否已到达
      await sleep(500);// 等待0.5秒
      let captureRegion = captureGameRegion();
      let rewardTextArea = null;
      try {
        rewardTextArea = captureRegion.DeriveCrop(1210, 515, 200, 50);
        let rewardResult = rewardTextArea.find(RecognitionObject.ocrThis);
        log.debug("检测到文字: " + rewardResult.text);
        // 检测到特点文字则结束！！！
        if (rewardResult.text == textArray) {
          log.info("已到达指定位置，检测到文字: " + rewardResult.text);
          return;
        } else if (advanceNum > 80) {
          throw new Error("前进时间超时");
        }
      } finally {
        if (rewardTextArea) rewardTextArea.dispose();
        captureRegion.dispose();
      }
      // 2. 未到达领奖点，则调整视野
      for (let i = 0; i < 100; i++) {
        await safePoint();
        const adjustRegion = captureGameRegion();
        try {
          let iconRes = null;
          for (const boxIconRo of boxIconRos) {
            const found = adjustRegion.Find(boxIconRo);
            if (found && !found.isEmpty()) {
              iconRes = found;
              break;
            }
          }
          // 未识别到图标时 Find 返回空 Region(0,0,0,0)，先判空避免用 0 坐标乱调视角
          if (!iconRes) {
            if (i > 50) throw new Error("视野调整超时");
            keyPress("V");
            await sleep(1000);
            continue;
          }
          log.info("检测到委托图标位置 ({x}, {y})", iconRes.x, iconRes.y);
          if (iconRes.x >= 920 && iconRes.x <= 980 && iconRes.y <= 540) {
            advanceNum++;
            log.info(`视野已调正，前进第${advanceNum}次`);
            break;
          } else {
            // 小幅度调整
            if (iconRes.y >= 520) moveMouseBy(0, 920);
            let adjustAmount = iconRes.x < 920 ? -20 : 20;
            let distanceToCenter = Math.abs(iconRes.x - 920); // 计算与920的距离
            let scaleFactor = Math.max(1, Math.floor(distanceToCenter / 50)); // 根据距离缩放，最小为1
            let adjustAmount2 = iconRes.y < 540 ? scaleFactor : 10;
            moveMouseBy(adjustAmount * adjustAmount2, 0);
            await sleep(100);
          }
        } finally {
          adjustRegion.dispose();
        }
        if (i > 50) throw new Error("视野调整超时");
      }
      // 3. 前进一小步
      await advanceStep();
    }
  } catch (error) {
    log.error("自动导航到NPC对话位置时出错: {error}", error.message);
    throw error;
  }
}

/**
 * 追踪地图图标并前进。
 * 参数语法：`追踪图标 [图标类型] [目标文本] [超时=N] [脱出距离=N]`。
 * 图标类型缺省为 Bigmap；目标文本在交互区命中时脱出；超时（毫秒）到点强制退出；
 * 脱离距离（米）在追踪栏剩余距离连续 2 次小于阈值时退出；剩余距离 < 7m 进入精确接近模式。
 * @param {string} [raw=""] 追踪图标指令的完整参数
 * @returns {Promise<void>}
 */
export async function autoNavigateToIcon(raw = "") {
  try {
    const iconLogMap = {
      Question: "问号",
      Task: "感叹号",
      Into: "进入",
      Bigmap: "菱形"
    };
    const knownTypes = Object.keys(iconLogMap);
    let iconType = "Bigmap";
    let targetText = null;
    // 可选参数放在末尾，可同时出现、顺序不限：
    // 超时：超时 N / 超时=N / --timeout=N / -t N（毫秒），到时间无条件脱出追踪；
    // 脱出距离：脱出距离 N / 距离=N / --distance=N / -d N（米），追踪栏剩余距离小于该值时脱出并交回流程。
    let timeoutMs = null;
    let exitDistance = null;
    if (typeof raw === "string" && raw.trim() !== "") {
      let rest = raw.trim();
      const paramMatchers = [
        {
          re: /(?:超时|--?timeout|-t)\s*[=:：]?\s*(\d+)\s*$/i,
          apply: (v) => { timeoutMs = parseInt(v, 10) || null; }
        },
        {
          re: /(?:脱出距离|距离|--?distance|-d)\s*[=:：]?\s*(\d+(?:\.\d+)?)\s*$/i,
          apply: (v) => {
            const n = parseFloat(v);
            if (Number.isFinite(n) && n > 0) exitDistance = n;
          }
        }
      ];
      let matchedParam = true;
      while (matchedParam) {
        matchedParam = false;
        for (const p of paramMatchers) {
          const m = rest.match(p.re);
          if (m) {
            p.apply(m[1]);
            rest = rest.slice(0, m.index).trim();
            matchedParam = true;
            break;
          }
        }
      }
      const words = rest.split(/\s+/);
      if (knownTypes.includes(words[0])) {
        iconType = words[0];
        const r = words.slice(1).join(" ").trim();
        if (r) targetText = r;
      } else {
        targetText = words.join(" ").trim();
      }
    }
    const _log = iconLogMap[iconType] ? iconLogMap[iconType] : iconType;
    let iconLogMsg = `追踪图标：{logMsg}`;
    if (targetText) iconLogMsg += `，目标文本「${targetText}」`;
    if (exitDistance != null) iconLogMsg += `，剩余距离 < ${exitDistance}m 脱出`;
    log.info(iconLogMsg, _log);

    // 目标文本脱出的 OCR 节流：全屏识别较慢，限制最小间隔避免每帧扫描拖慢追踪
    const TEXT_SCAN_INTERVAL_MS = 400;
    let lastTextScanAt = 0;

    //读取所有图标路径（Question/Task 用显式模板映射，Icon/ 下没有这两种模板）
    let iconPaths;
    if (ICON_TEMPLATE_PATH_OVERRIDES[iconType]) {
      iconPaths = ICON_TEMPLATE_PATH_OVERRIDES[iconType];
    } else {
      const allIconPaths = Array.from(file.readPathSync("Data/RecognitionObject/Icon/"));
      iconPaths = allIconPaths.filter(path => {
        const fileName = path.split(/[\\/]/).pop();
        return fileName.includes(iconType);
      });
    }
    //批量创建包含指定iconType图标的RO
    const IconRos = iconPaths.map(iconPath => {
      let ro = RecognitionObject.TemplateMatch(
        //icon只会出现在这个范围，且避免识别到委托描述的Icon
        file.ReadImageMatSync(iconPath), 300, 100, 1300, 800
      );
      ro.Threshold = 0.8
      return ro
    });
    if (IconRos.length === 0) {
      log.error("追踪图标: 没有可用的图标模板: {type}", iconType);
      throw new Error(`追踪图标: 没有可用的图标模板: ${iconType}`);
    }

    let inTalkRO = RecognitionObject.TemplateMatch(
      file.ReadImageMatSync("Data/RecognitionObject/IconInTalk.png"),
      0, 0, 500, 200
    );

    let advanceNum = 0; //前进次数
    let consecutiveFailCount = 0; //未检测到图标次数,
    // 精确接近模式：进入后禁用跳跃（纯步行逼近交互区），避免近处跳过头
    let preciseMode = false;
    // 精确模式下每 5 秒允许一次跳跃（带方向，用于过障碍）的保底计时
    const PRECISE_JUMP_INTERVAL_MS = 5000;
    let lastPreciseJumpAt = 0;
    // 左侧追踪栏剩余距离读数区域（左上36,240 → 右下238,314）
    const DIST_ROI = { X: 36, Y: 240, WIDTH: 202, HEIGHT: 74 };
    // 距离 OCR 节流：最小 500ms 重新识别一次，避免每轮都截图 OCR
    const DISTANCE_SCAN_INTERVAL_MS = 500;
    // 距离脱出防抖：连续 2 次新鲜读数都小于阈值才真正脱出，防止 OCR 偶发误读导致提前退出
    const DISTANCE_EXIT_CONFIRM_COUNT = 2;
    let lastDistanceScanAt = 0;
    let lastDistanceValue = null;
    let exitDistanceLowCount = 0;
    // 读追踪栏剩余距离（如"398m"），返回 { dist: 米数|null, fresh: 本次是否重新识别 }
    const readRemainingDistance = async () => {
      const now = Date.now();
      if (now - lastDistanceScanAt < DISTANCE_SCAN_INTERVAL_MS) {
        return { dist: lastDistanceValue, fresh: false };
      }
      lastDistanceScanAt = now;
      let value = null;
      try {
        const ocr = await easyOCR(DIST_ROI);
        for (let j = 0; j < ocr.count; j++) {
          // 追踪栏实测只显示英文单位（如 398m），这里不处理中文“米”；
          // 若以后界面出现“398米”，末尾 \b 会导致匹配失败，需要改成不依赖 ASCII 边界的写法
          const m = /(\d+(?:\.\d+)?)\s*(?:m|米)\b/i.exec(String(ocr[j].text));
          if (m) {
            value = parseFloat(m[1]);
            break;
          }
        }
      } catch (e) { /* 识别不到距离则维持原状态，不报错 */ }
      lastDistanceValue = value;
      return { dist: value, fresh: true };
    };

    middleButtonClick();
    await sleep(800);

    // 超时起点：正式进入追踪循环时开始计时
    const startedAt = Date.now();
    // 视野调整超时上限（按循环次数计）；80% 时点一次鼠标中键尝试救场，但不重置计数
    const ADJUST_TIMEOUT_ITERS = 50;
    const ADJUST_MIDCLICK_ITERS = Math.floor(ADJUST_TIMEOUT_ITERS * 0.8);
    // 自适应换算：记录上一次横向移动和图标实际位移，估计 1 鼠标单位对应多少屏幕像素
    // 解决视角看地板的同时图标位于屏幕下半区域导致的卡死问题：
    // 图标 y>=520 时会持续下压视角（moveY=920）；当视角已压到物理极限（看地板）后继续下压无效，图标 y 不再变化。
    // 此时若图标 x 又恰好在横向判定带 [920,980] 内，横向调整同样不触发，形成"只下压、无位移"的空转直到超时。
    // 这里通过检测"连续多轮下压后图标 y 几乎不动"判定卡死，改用小步左右视角调整把图标带离下半屏死区，
    // 之后交回原有横向校准逻辑自行对正。
    const DEADLOCK_MIN_SHIFT = 15; // 单轮下压后图标 y 位移低于该像素视为无效果
    const DEADLOCK_TRIGGER_COUNT = 3; // 连续无效果的轮数，达到即判定卡死
    const DEADLOCK_ESCAPE_STEP = 80; // 触发后单次左右小步调整的鼠标位移像素量
    let adjustDeadlockCount = 0; // 连续下压无效果计数
    let prevIconYWhenPitch = null; // 上一轮下压前的图标 y，用于对比下压是否生效
    let deadlockEscapeDir = null; // 逃逸方向：null=未选定，首次触发时按图标 x 位置一次选定后保持同向，直至脱离卡死区
    let prevIconX = null;
    let prevMoveX = 0;
    let pxPerMouseUnit = null;
    while (true) {
      // 未设置超时时保留 2.0 原有的前进次数上限；设置超时后不再设上限，完全由超时控制
      if (timeoutMs == null && advanceNum >= 80) throw new Error("图标追踪前进超时");
      // 超时脱出：配置了超时且已到时间，无条件交回流程
      if (timeoutMs != null && Date.now() - startedAt >= timeoutMs) {
        log.info("追踪图标：已运行 {ms}ms 达到超时 {t}ms，脱出追踪", Date.now() - startedAt, timeoutMs);
        return;
      }
      // 剩余距离脱出：需连续 2 次新鲜读数都小于阈值，避免 OCR 偶发误读导致提前退出
      let dist = null;
      if (exitDistance != null || !preciseMode) {
        const distanceSample = await readRemainingDistance();
        dist = distanceSample.dist;
        if (exitDistance != null && distanceSample.fresh) {
          if (dist !== null && dist < exitDistance) {
            exitDistanceLowCount++;
            if (exitDistanceLowCount >= DISTANCE_EXIT_CONFIRM_COUNT) {
              log.info("追踪图标：剩余距离连续 {n} 次小于 {t}m（最新 {dist}m），脱出追踪并交回流程", exitDistanceLowCount, exitDistance, dist);
              return;
            }
          } else {
            exitDistanceLowCount = 0;
          }
        }
      }
      if (!preciseMode && dist !== null && dist < 7) {
        preciseMode = true;
        lastPreciseJumpAt = Date.now();
        log.info("追踪图标：剩余距离 {dist}m < 7m，进入精确接近模式，禁用跳跃", Math.round(dist));
      }
      // 调整视野
      let midClickedInAdjust = false;
      for (let i = 0; i < 100; i++) {
        await safePoint();
        const captureRegion = captureGameRegion();
        try {
          // 检测进入对话
          let inTalk = captureRegion.Find(inTalkRO);
          if (inTalk.isExist()) {
            log.info("已进入对话，停止前进");
            return;
          }

          // 可选：命中交互区目标文本即脱出（仅当配置 targetText 时启用，且按间隔节流）
          if (targetText && Date.now() - lastTextScanAt >= TEXT_SCAN_INTERVAL_MS) {
            lastTextScanAt = Date.now();
            const ocr = await easyOCR({ X: 964, Y: 193, WIDTH: 627, HEIGHT: 704 });
            // 实际游戏文本可能带书名号/引号等标点（如"前往「作战场地」"），裸 includes 会被标点切断子串而匹配失败；
            // 这里将 OCR 文本与目标文本都去掉非中英文数字后做子串匹配，标点干扰即消除。
            const normTarget = normalizeText(targetText);
            let hit = false;
            for (let j = 0; j < ocr.count; j++) {
              const item = ocr[j];
              if (item && item.text && normTarget && normalizeText(item.text).includes(normTarget)) {
                hit = true;
                break;
              }
            }
            if (hit) {
              log.info("检测到目标文本「{t}」，脱出追踪", targetText);
              return;
            }
          }

          let iconRes;
          for (let boxIconRo of IconRos) {
            iconRes = captureRegion.Find(boxIconRo);
            if (iconRes.isEmpty()) {
              continue;
            } else {
              iconRes.DrawSelf("debug");
              consecutiveFailCount = 0;
              break;
            }
          }
          // IconRos 为空时 iconRes 仍为 undefined，不能直接调用 isEmpty
          if (!iconRes || iconRes.isEmpty()) {
            prevMoveX = 0;
            prevIconX = null;
            const exemptRemain = vPressExemptUntil - Date.now();
            if (exemptRemain > 0) {
              // V 豁免期内只等图标自己出现，不累计失败次数、不再按 V
              await sleep(exemptRemain);
              continue;
            }
            consecutiveFailCount++;
            //连续多次未检测到图标，停止前进；必须在 continue 之前判断，否则永远不可达
            if (consecutiveFailCount > 5) {
              log.info("连续{ct}次未检测到图标，停止前进", consecutiveFailCount);
              return;
            }
            log.info("未检测到图标，重试（{ct}/{max}）", consecutiveFailCount, 5);
            // 白名单兜底：按 V 后是否打开特殊界面、打开什么界面不可控（正常情况不会打开任何东西），
            // 这里只处理能明确识别的「大地图」：先等 500ms 再识别地图边框，若有则按 ESC 关闭；
            // 其它未知界面不做猜测式操作，避免误按 ESC 反而打开派蒙菜单。
            keyPress("V");
            vPressExemptUntil = Math.max(vPressExemptUntil, Date.now() + V_PRESS_EXEMPT_MS);
            await sleep(500);
            if (isMapUiOpen()) {
              log.info("追踪图标：按 V 后打开了大地图，关闭后继续");
              keyPress("VK_ESCAPE");
              await sleep(500);
              // 留出关闭动画时间，避免下一轮把地图上的图标误判成追踪图标
              for (let k = 0; k < 10 && isMapUiOpen(); k++) {
                await sleep(200);
              }
              // 地图关闭后 V 的追踪图标才真正生效，再给一段豁免，避免主循环立刻又按 V 打开地图
              vPressExemptUntil = Math.max(vPressExemptUntil, Date.now() + V_PRESS_EXEMPT_MS);
            } else {
              await sleep(500);
            }
            continue;
          }
          if (iconRes.x >= 920 && iconRes.x <= 980 && iconRes.y <= 540) {
            advanceNum++;
            prevMoveX = 0;
            prevIconX = null;
            break;
          } else {
            // 视野调整达到超时上限的 80% 时，点一次鼠标中键尝试重新定住视角；
            // 不重置 i，超时仍按原来的 50 次上限继续计时。
            if (i >= ADJUST_MIDCLICK_ITERS && !midClickedInAdjust) {
              midClickedInAdjust = true;
              log.info("视野调整已到 80%（{i}/{max}），点击一次鼠标中键继续", i, ADJUST_TIMEOUT_ITERS);
              middleButtonClick();
              await sleep(1000);
              prevMoveX = 0;
              prevIconX = null;
            }
            // 用上一次横向移动后图标的实际位移，校准鼠标位移到屏幕像素的换算关系
            if (prevMoveX !== 0 && prevIconX !== null) {
              const shiftX = iconRes.x - prevIconX;
              const measured = -shiftX / prevMoveX;
              if (Number.isFinite(measured) && measured >= 0.2 && measured <= 10) {
                pxPerMouseUnit = pxPerMouseUnit == null ? measured : (pxPerMouseUnit + measured) / 2;
              }
            }
            const distanceToCenter = Math.abs(iconRes.x - 960);
            let moveX = 0;
            if (iconRes.x < 920 || iconRes.x > 980) {
              if (pxPerMouseUnit != null) {
                // 按实测比例把图标送回中心，避免大角度下按 1:1 估算导致反复过冲
                moveX = Math.round((iconRes.x - 960) / pxPerMouseUnit);
              } else {
                // 尚未校准：沿用原公式完成第一次试探，移动后再用实测比例校正
                const adjustAmount = iconRes.x < 920 ? -20 : 20;
                const scaleFactor = Math.max(1, Math.floor(distanceToCenter / 20));
                const adjustAmount2 = iconRes.y < 540 ? scaleFactor : 10;
                moveX = adjustAmount * adjustAmount2;
              }
            }
            const moveY = iconRes.y >= 520 ? 920 : 0;
            if (moveY !== 0) {
              // 卡死判断：只有持续下压视角（看地板）且图标位于屏幕下半区域的场景才检测
              if (prevIconYWhenPitch != null && Math.abs(iconRes.y - prevIconYWhenPitch) < DEADLOCK_MIN_SHIFT) {
                adjustDeadlockCount++;
              } else if (prevIconYWhenPitch != null) {
                // 下压重新生效（图标 y 明显下移），说明已脱离死区，重置逃逸方向供下次卡死重新选定
                adjustDeadlockCount = 0;
                deadlockEscapeDir = null;
              } else {
                // 首轮或刚执行完逃逸，尚无对比基准，不做判定
                adjustDeadlockCount = 0;
              }
              if (adjustDeadlockCount >= DEADLOCK_TRIGGER_COUNT) {
                // 首次触发时按图标 x 位置一次选定逃逸方向；此后必须保持同向累积位移，
                // 若左右交替会互相抵消，图标将在死区内原地打转永远出不去
                if (deadlockEscapeDir == null) {
                  deadlockEscapeDir = iconRes.x < 960 ? -1 : 1;
                }
                log.info("追踪图标：连续{count}轮下压视角无效果（图标位于屏幕下半区域），小步{dir}调整脱离卡死区", adjustDeadlockCount, deadlockEscapeDir > 0 ? "向右" : "向左");
                moveMouseBy(deadlockEscapeDir * DEADLOCK_ESCAPE_STEP, 0);
                adjustDeadlockCount = 0;
                prevIconYWhenPitch = null;
                await sleep(180);
              }
              prevIconYWhenPitch = iconRes.y;
              moveMouseBy(0, moveY);
            }
            if (moveX !== 0) {
              prevIconX = iconRes.x;
              prevMoveX = moveX;
              moveMouseBy(moveX, 0);
            } else {
              prevMoveX = 0;
              prevIconX = null;
            }
            await sleep(180);
          }
          if (i > ADJUST_TIMEOUT_ITERS) throw new Error("视野调整超时");
        } finally {
          captureRegion.dispose();
        }
      }
      // 3. 前进一小步
      if (preciseMode) {
        // 精确接近：以纯步行逼近；每满 5 秒补一次带方向的跳跃（W+空格）作保底，用于过障碍
        const dueJump = Date.now() - lastPreciseJumpAt >= PRECISE_JUMP_INTERVAL_MS;
        if (dueJump) lastPreciseJumpAt = Date.now();
        keyDown("w");
        try {
          if (dueJump) {
            await sleep(200);
            keyPress("VK_SPACE");
            await sleep(200);
            keyPress("VK_SPACE");
            await sleep(200);
            log.info("追踪图标：精确接近满{ms}ms，补一次带方向跳跃（过障碍保底）", PRECISE_JUMP_INTERVAL_MS);
          } else {
            await sleep(600);
          }
        } finally {
          keyUp("w");
        }
        await sleep(200); // 等待角色移动稳定
      } else {
        await advanceStep();
      }
    }
  } catch (error) {
    log.error("追踪Icon时出错: {error}", error.message);
    // 不向上抛异常：图标追踪失败时流程继续执行下一步，不中断整个委托
  }
}
