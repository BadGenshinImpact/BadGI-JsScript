import * as panel from "../../utils/overlay.js";
import { releaseKeys } from "../steps/key-commands.js";
import { switchPartyIfNeeded } from "../steps/switch-party.js";
import { initRealtimeTriggers, disableAllRealtimeTriggers, restoreTriggers } from "../common/realtime-triggers.js";
import { loadAndParseProcessFile, listScriptLines, fromLine } from "../flow/parser.js";
import { executeSimpleScriptFlow } from "../flow/simple-script-runner.js";
import { executeUnifiedTalkProcess } from "../flow/json-flow-runner.js";
import { settlePendingTeleports } from "../steps/teleport.js";

const PICK = "在面板中选择";
const REFRESH = "刷新剧情列表";
const PERSIST = "持续运行";

function updateSelector(processes) {
  const schema = JSON.parse(file.readTextSync("settings.json"));
  const selector = schema.find(item => item.name === "process_selector");
  selector.options = [PICK, REFRESH, PERSIST, ...processes.map(item => item.name)];
  selector.process_paths = Object.fromEntries(processes.map(item => [item.name, item.path]));
  if (file.writeTextSync("settings.json", JSON.stringify(schema, null, 2)) === false) {
    throw new Error("无法更新剧情列表");
  }
  log.info("已刷新剧情列表，请重新打开脚本配置");
}

function findProcess(name) {
  const item = panel.getProcesses().find(entry => entry.name === name);
  if (!item) throw new Error("未找到剧情，请刷新列表后重选 " + name);
  return item;
}

function readCheckpoint(relativePath) {
  const path = "resuming/" + relativePath;
  const canCheck = typeof file.isFile !== "undefined";
  if (canCheck && !file.isFile(path)) return null;
  let text;
  try {
    text = file.readTextSync(path);
  } catch (error) {
    if (canCheck) throw error;
    log.warn("旧版宿主未读到断点 " + error.message);
    return null;
  }
  if (!text) return null;
  const saved = JSON.parse(text);
  if (!Array.isArray(saved?.blocks) || saved.blocks.some(b => !Array.isArray(b?.instructions))) {
    throw new Error("断点格式无效，请检查 " + path);
  }
  return saved;
}

export async function runStory(path, startLine = 0) {
  const parsed = await loadAndParseProcessFile(path);
  if (!parsed) return false;
  const relative = path.replace(/^process[\\/]/, "");
  const team = settings.team || "";
  if (startLine && !parsed.__simpleScript) throw new Error("仅文本流程支持按行执行");
  const saved = parsed.__simpleScript && !startLine && settings.useBreakPoint ? readCheckpoint(relative) : null;
  if (saved?.completed) {
    log.info("此断点已执行完毕，取消断点续跑可重新开始");
    return true;
  }
  const script = startLine ? fromLine(parsed.script, startLine) : saved || parsed.script;
  // 续跑时保留游戏中的临时队伍。执行阶段的异常直接上报，绝不回到文件开头。
  if (!saved) await switchPartyIfNeeded(team);
  if (saved?.triggers) restoreTriggers(saved.triggers);
  else initRealtimeTriggers();
  try {
    if (parsed.__simpleScript) {
      return await executeSimpleScriptFlow(script, path, relative, team, settings.elementTeam || "");
    }
    return await executeUnifiedTalkProcess(parsed, path);
  } finally {
    // 并行传送提前继续后，原生 tp Promise 可能仍在等待宿主 60s 超时；流程返回前统一收尾
    await settlePendingTeleports();
  }
}

async function waitForSelection() {
  while (panel.alive()) {
    panel.pumpAndBeat();
    await panel.waitWhileInteracting();
    if (panel.consumePickerCancelled() || panel.consumeAbandonRequest()) return null;
    if (panel.hasSwitchRequest()) return panel.consumeSwitchRequest();
    await sleep(100);
  }
  return null;
}

function reportFailure(message) {
  log.error(message);
  if (settings.xiaoxitongzhi) notification.error(message);
}

export async function Main() {
  try {
    const processes = panel.getProcesses();
    const selected = settings.process_selector || PICK;
    if (selected === REFRESH && !settings.forceHtmlPicker) return updateSelector(processes);
    if (!settings.pause?.trim()) throw new Error("请在脚本配置中设置暂停键");
    const persistent = selected === PERSIST;
    const choose = settings.forceHtmlPicker || selected === PICK;
    let name = persistent || choose ? null : selected;
    panel.setLineListProvider(title => listScriptLines(file.readTextSync(findProcess(title).path)));
    const visible = panel.initOverlay(typeof getVersion === "undefined" ? "0" : getVersion())
      && await panel.showOverlay({ current: name || "", processes, status: name ? "running" : "waiting" });
    if (!visible && !name) throw new Error("无法打开面板，请刷新剧情列表后在配置中预选剧情，或更新 BetterGI");
    if (visible) {
      panel.setPersistentMode(persistent);
      const hooked = panel.initKeyHook();
      if (persistent && !hooked) throw new Error("持续运行需要 K 键监听");
      if (choose && !panel.openPicker(selected === PICK ? "" : selected)) throw new Error("无法打开剧情选择页");
    }

    while (true) {
      if (!name) {
        panel.notifyWaiting();
        name = await waitForSelection();
        if (!name) return;
      }
      const line = panel.consumeStartLine();
      panel.resetElapsed();
      panel.sendProgress({ status: "running", process: name, line: "", lineNo: 0 });
      try {
        log.info("开始剧情 {name}", name);
        const succeeded = await runStory(findProcess(name).path, line);
        panel.pumpAndBeat();
        if (!panel.hasInterruptRequest()) {
          if (succeeded) {
            panel.notifyDone();
            if (settings.xiaoxitongzhi) notification.Send(name + " 执行完成");
          } else reportFailure(name + " 执行未完成");
        }
      } catch (error) {
        if (!panel.hasInterruptRequest()) reportFailure(name + " 执行失败 " + error.message);
      } finally {
        releaseKeys();
        disableAllRealtimeTriggers();
      }
      const abandoned = panel.consumeAbandonRequest();
      name = panel.consumeSwitchRequest();
      if (abandoned) {
        name = null;
        panel.consumeStartLine();
      }
      if (!name && !persistent) return;
      if (!name) panel.sendProgress({ status: "waiting", process: "", line: "", lineNo: 0 });
    }
  } catch (error) {
    reportFailure("启动失败 " + error.message);
  } finally {
    panel.disposeOverlay();
  }
}
