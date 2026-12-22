// 指令执行器：按指令类型分发到对应步骤处理函数，供简单格式流程执行器调用。
// 依赖：各步骤模块；log / sleep / dispatcher / SoloTask / keyMouseScript。

import { processMapTracking, processCommissionTracking } from "../steps/map-tracking.js";
import { processKeyMouseScript } from "../steps/keymouse.js";
import { processKeyPress } from "../steps/key-commands.js";
import { processWaitMainUI } from "../steps/timers.js";
import { executeAutoTalk } from "../steps/dialog-processor.js";
import { autoNavigateToIcon } from "../steps/navigator.js";
import { interactWithTarget, clickAtCoordinates, clickByImageMatch, clickByOcrText, returnToMainUI, resolveProcessImagePath } from "../steps/ui-actions.js";
import { switchPartyCharacters, switchPartyByName, switchCharacterBodyType, processSwitchRole } from "../steps/party-actions.js";
import { processAutoTask } from "../steps/auto-task.js";
import { processDialogStep } from "../steps/dialog-step.js";
import { waitForPauseKey } from "../steps/pause.js";
import { setRealtimeTrigger, snapshotTriggers, restoreTriggers } from "../common/realtime-triggers.js";
import { DEFAULT_WAIT_MS } from "../common/constants.js";

import { safePoint, interruptibleSleep } from "../common/control.js";
import { sendCurrentLine } from "../../utils/overlay.js";
import { patrolStep } from "../steps/patrol-step.js";
import { runTeleportInstruction } from "../steps/teleport.js";
import { runRepeated } from "./repeat.js";

const TIME_ADJUST_FILE = "Data/time.json";
const TIME_ADJUST_LEAD_MS = 1000;

/**
 * 解析 `注入` 指令的扩展文件：优先流程文件同目录，找不到再回退脚本根目录。
 * 拒绝 `..`、绝对路径与盘符，避免扩展读取流程包外文件。
 * @param {string} processPath 流程文件路径
 * @param {string} rawPath 指令中的扩展相对路径
 * @returns {string} 实际读取的扩展路径
 */
function resolveInjectionExtension(processPath, rawPath) {
  const rel = String(rawPath || "").trim();
  if (isUnsafeExtensionPath(rel)) throw new Error("注入 不允许的扩展路径: " + rel);
  const normalized = rel.replace(/\\/g, "/").replace(/^\.\//, "");
  const withExt = /\.js$/i.test(normalized) ? normalized : normalized + ".js";
  const dir = String(processPath || "").replace(/\\/g, "/").replace(/[^/]*$/, "");
  const candidates = [];
  if (dir) candidates.push(dir + withExt);
  if (!candidates.includes(withExt)) candidates.push(withExt);
  for (const candidate of candidates) {
    try {
      if (file.isExists(candidate)) return candidate;
    } catch (e) {}
  }
  throw new Error(`注入 未找到扩展文件: ${rel}（已尝试：${candidates.join("、")}）`);
}

/** 判断扩展路径是否越界（路径穿越、绝对路径、Windows 盘符）。 */
function isUnsafeExtensionPath(rel) {
  return /\.\./u.test(rel) || /^[/\\]/u.test(rel) || /^[A-Za-z]:/u.test(rel);
}

/**
 * 解析 `注入` 的扩展路径与可选参数。
 * 以 `.js` 作为路径结束标记，支持路径内含空格；带参数时必须显式写出 `.js`。
 * 未写 `.js` 时按旧版把整段数据当作路径，由 resolveInjectionExtension 自动补后缀。
 * @param {string} processPath 流程文件路径
 * @param {*} data 指令原始数据
 * @returns {{extensionPath: string, args: Array<string>}}
 */
function parseInjectionInstructionInput(processPath, data) {
  const raw = String(data ?? "").trim();
  if (!raw) throw new Error("未指定扩展文件");

  const boundary = /\.js(?=\s|$)/gi;
  let match;
  while ((match = boundary.exec(raw)) !== null) {
    const rawPath = raw.slice(0, match.index + match[0].length);
    const rest = raw.slice(match.index + match[0].length).trim();
    try {
      return {
        extensionPath: resolveInjectionExtension(processPath, rawPath),
        args: rest ? rest.split(/\s+/).filter(Boolean) : [],
      };
    } catch (e) {
      // 该 .js 边界不是有效路径，继续尝试后面的边界
    }
  }

  // 兼容旧版：省略 .js 且无参数的整段路径
  return {
    extensionPath: resolveInjectionExtension(processPath, raw),
    args: [],
  };
}

/**
 * 构造注入扩展上下文：参数、流程目录与资源解析。
 * 图片模板与内置「图像匹配」共用 assets/ 优先、流程根目录回退的约定。
 * @param {Array<string>} args 指令中扩展路径之后的参数
 * @param {string} processPath 流程文件路径
 * @returns {Object} 传给 pluginMethod(ctx) 的上下文
 */
function buildInjectionContext(args, processPath) {
  const dir = String(processPath || "").replace(/\\/g, "/").replace(/[^/]*$/, "");
  const resourceDir = dir;
  const assetDir = resourceDir ? resourceDir.replace(/\/+$/, "") + "/assets/" : "assets/";
  return {
    args,
    processPath: String(processPath || ""),
    resourceDir,
    assetDir,
    resolveImage: (imagePath) => processPath ? resolveProcessImagePath(String(processPath), String(imagePath)) : String(imagePath)
  };
}

/**
 * 执行一条流程指令。
 * @param {{type: string, data: *}} instruction 指令对象
 * @param {{processPath: string, team: string, elementTeam: string,
 *          teamState: {originalTeam: Array|null}}} context 执行上下文；
 *        teamState 需在同一流程执行期间保持同一对象引用
 * @returns {Promise<"OK"|"DONE">} “任务完成”指令返回 DONE，其余返回 OK
 */
export async function executeInstruction(instruction, context) {
  await safePoint();
  sendCurrentLine(instruction);
  const type = instruction.type;
  const data = instruction.data;
  switch (type) {
    case "尝试":
    case "注入": {
      if (!settings.allowScriptExtensions) throw new Error("该流程需要启用可信 JS 扩展");
      if (type === "尝试") {
        await eval(String(data));
        break;
      }
      const { extensionPath, args } = parseInjectionInstructionInput(context && context.processPath, data);
      const source = file.readTextSync(extensionPath);
      log.info("注入扩展: {path}，参数: {args}", extensionPath, args.length ? args.join(" ") : "（无）");
      // 在同一词法作用域内获取插件入口，避免模块严格模式丢失函数声明。
      const plugin = eval(source + "\n;pluginMethod");
      if (typeof plugin !== "function") throw new Error(`注入 扩展未导出 pluginMethod 函数: ${extensionPath}`);
      const injectionContext = buildInjectionContext(args, context && context.processPath);
      if (!await plugin(injectionContext)) await waitForPauseKey("插件未完成", instruction, context);
      break;
    }
    case "巡逻对话":
      await patrolStep(data, context.processPath);
      break;
    case "地图追踪":
      await runRepeated(instruction, context, processMapTracking);
      break;
    case "键鼠脚本":
      await runRepeated(instruction, context, processKeyMouseScript);
      break;
    case "对话":
      // JSON 对象步骤的上下文带 isInMainUI/优先选项，沿用其原语义；
      // 简单格式的上下文没有这些字段，按 NPC 名走 executeAutoTalk
      if (context && typeof context.isInMainUI === "function") {
        await processDialogStep(instruction, context.priorityOptions, context.npcWhiteList, context.isInMainUI);
      } else {
        await executeAutoTalk(data);
      }
      break;
    case "交互":
      await interactWithTarget(data);
      break;
    case "选择选项": {
      // 参数：目标文本 [轮数]；末尾纯数字作为可选轮数，默认 50 轮
      const raw = String(data ?? "").trim();
      let target = raw;
      let rounds = 50;
      const m = raw.match(/^(.*?)\s+(\d+)$/);
      if (m) {
        target = m[1].trim();
        rounds = parseInt(m[2], 10);
      }
      if (!target) {
        log.warn("选择选项缺少目标文本");
        break;
      }
      log.info("选择选项: {target}，最多 {rounds} 轮", target, rounds);
      // 执行期间清空后台自动任务，结束后（含异常/取消）恢复原启用状态与配置
      const triggerSnapshot = snapshotTriggers();
      try {
        dispatcher.ClearAllTriggers();
        await genshin.chooseTalkOption(target, rounds, false);
      } finally {
        restoreTriggers(triggerSnapshot);
      }
      break;
    }
    case "等待返回主界面":
      await processWaitMainUI(data);
      break;
    case "追踪图标": {
      const iconType = data || "Bigmap";
      await autoNavigateToIcon(iconType);
      break;
    }
    case "追踪委托": {
      if (data !== undefined && data !== null) {
        await processCommissionTracking({ data });
      }
      break;
    }
    case "提示": {
      if (data) {
        log.info("提示: {data}", data);
      }
      break;
    }
    case "发送通知": {
      if (data) {
        log.info("发送通知: {data}", data);
        if (settings.xiaoxitongzhi) notification.send(String(data));
        else log.info("未启用消息通知，通知未发送");
      } else {
        log.warn("发送通知内容为空");
      }
      break;
    }
    case "调时间": {
      // 等待任务弹出后再执行键鼠脚本
      await sleep(TIME_ADJUST_LEAD_MS);
      await keyMouseScript.runFile(TIME_ADJUST_FILE);
      break;
    }
    case "按键":
      await processKeyPress({ data });
      break;
    case "等待": {
      const waitMs = Number(data);
      const waitTime = Number.isFinite(waitMs) && waitMs > 0 ? waitMs : DEFAULT_WAIT_MS;
      log.info("等待{data}毫秒", waitTime);
      await interruptibleSleep(waitTime);
      break;
    }
    case "自动拾取":
      // 只切换自动拾取本身，不影响自动剧情/自动吃药
      if (data === "关闭") {
        setRealtimeTrigger("autoPick", false);
      } else {
        setRealtimeTrigger("autoPick", true);
      }
      break;
    case "自动剧情":
      // 只切换自动剧情本身，不影响自动拾取/自动吃药
      if (data === "关闭") {
        setRealtimeTrigger("autoSkip", false);
      } else {
        setRealtimeTrigger("autoSkip", true);
      }
      break;
    case "任务完成":
      return "DONE";
    case "暂停":
      await waitForPauseKey(data, instruction, context);
      break;
    case "战斗":
      await dispatcher.runTask(new SoloTask("AutoFight"));
      break;
    case "切换":
      await switchPartyCharacters(data, context.teamState);
      break;
    case "切换角色":
      if (!await processSwitchRole(instruction)) throw new Error("切换角色失败");
      break;
    case "自动任务":
      if (!await processAutoTask(instruction)) throw new Error("自动任务执行失败");
      break;
    case "点击":
      await clickAtCoordinates(data);
      break;
    case "切换队伍":
      // 简单格式由调用方传入队名；JSON 对象步骤不带队名时回退到脚本设置
      await switchPartyByName(
        data,
        context.team ?? settings.team ?? "",
        context.elementTeam ?? settings.elementTeam ?? ""
      );
      break;
    case "图像匹配":
      await clickByImageMatch(data, context.processPath);
      break;
    case "切换角色体型":
      await switchCharacterBodyType(data);
      break;
    case "点击文字":
      await clickByOcrText(data);
      break;
    case "返回主界面":
      await returnToMainUI();
      break;
    case "传送":
      await runTeleportInstruction(data);
      break;
    default:
      log.warn("未实现的指令类型: {type}", type);
  }
  await safePoint();
  return "OK";
}
