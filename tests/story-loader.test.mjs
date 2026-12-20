// node --test tests/*.test.mjs (Node.js 24)
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { Script } from "node:vm";

const base = fileURLToPath(new URL("../自动剧情加载器/", import.meta.url));
const source = "process/演示/process.json";
const resume = "resuming/演示/process.json";
const read = path => readFileSync(join(base, path), "utf8");
const mat = path => ({ path, dispose() {} });
const empty = { isEmpty: () => true, isExist: () => false };
const hit = { x: 955, y: 405, isEmpty: () => false, isExist: () => true };
const list = (...items) => Object.assign(items, { count: items.length });
const noop = () => {};
let files, writes, keys, routes, macros, sleeps, alerts, success, triggers, onKey, ocr, frames, messages, alive;
function reset() {
  files = { [source]: "按键 E", "settings.json": read("settings.json") };
  writes = []; keys = []; routes = []; macros = []; sleeps = []; alerts = []; success = [];
  triggers = {}; onKey = null; ocr = []; frames = []; messages = []; alive = false;
  Object.assign(globalThis, {
    settings: { pause: "F10", process_selector: "演示", xiaoxitongzhi: true },
    log: { info: noop, error: noop, warn: noop, debug: noop },
    notification: { Send: s => success.push(s), error: s => alerts.push(s) },
    getVersion: () => "0.61.0", htmlMask: undefined, getAvatars: () => ["琴", "丽莎"],
    genshin: { width: 1920, returnMainUi: noop },
    file: {
      ReadImageMatSync: mat, readImageMatSync: mat,
      readText: async path => files[path], readTextSync: path => files[path], ReadTextSync: () => "[]",
      ReadPathSync: dir => dir === "process" ? ["process/演示"] : [source],
      IsFolder: path => !path.endsWith(".json"),
      writeTextSync(path, data) { files[path] = data; writes.push(JSON.parse(data)); return true; }
    },
    RecognitionObject: { TemplateMatch: m => m, Ocr: (...args) => args },
    captureGameRegion: () => ({
      Find: () => hit, find: () => hit, dispose: noop,
      findMulti() { const text = ocr.shift(); return text ? list({ text }) : list(); }
    }),
    sleep: async ms => { sleeps.push(ms); if (sleeps.length > 4000) throw Error("等待未退出"); },
    RealtimeTimer: class { constructor(name, config) { Object.assign(this, { name, config }); } },
    dispatcher: { ClearAllTriggers() { triggers = {}; }, AddTrigger(t) { triggers[t.name] = t.config || true; } },
    KeyMouseHook: class { OnKeyDown(cb) { onKey = cb; } dispose() { onKey = null; } },
    pathingScript: { runFile: async path => { routes.push(path); } },
    keyMouseScript: { runFile: async path => { macros.push(path); } },
    keyPress: k => keys.push(k), keyDown: noop, keyUp: noop, middleButtonClick: noop
  });
}
reset();
const { Main, runStory } = await import("../自动剧情加载器/src/app/main.js");
const { parseExtendedSimpleScript: parse, listScriptLines, fromLine } = await import("../自动剧情加载器/src/flow/parser.js");
const { registerStepProcessor } = await import("../自动剧情加载器/src/flow/step-processor-factory.js");
const { snapshotTriggers, restoreTriggers, initRealtimeTriggers } = await import("../自动剧情加载器/src/common/realtime-triggers.js");
const { patrolStep } = await import("../自动剧情加载器/src/steps/patrol-step.js");
const panel = await import("../自动剧情加载器/utils/overlay.js");
const run = content => { files[source] = typeof content === "string" ? content : JSON.stringify(content); return Main(); };
beforeEach(reset);
afterEach(() => panel.disposeOverlay());

for (const sep of ["\n", "\r\n"]) test("任务块与行内注释 " + JSON.stringify(sep), async () => {
  ocr.push("与特纳对话");
  await run(["前往营地： #1", "按键 E", "与特纳对话： //2", "键鼠脚本 过桥.json //通过", "任务完成 #结束", "按键 W"].join(sep));
  assert.deepEqual(macros, ["process/演示/过桥.json"]);
  assert.deepEqual(keys, []);
  assert.equal(success.length, 1);
});
test("链接、行号、元数据和块头", () => {
  const body = "# 注释\n作者：甲\n\n营地：\n提示 https://example.org/a#b // c\n村庄：\n按键 F";
  assert.deepEqual(listScriptLines(body).filter(i => i.selectable).map(i => i.line), [5, 7]);
  assert.equal(parse(body).blocks[0].instructions[0].data, "https://example.org/a#b");
  assert.deepEqual(fromLine(parse(body), 7).blocks.map(b => b.description), ["村庄"]);
  assert.throws(() => fromLine(parse(body), 6));
});
test("JSON 暂停钩子失败不会执行下一条路线", async () => {
  globalThis.KeyMouseHook = class { OnKeyDown() { throw Error("no hook"); } dispose() { keys.push("disposed"); } };
  await run([{ type: "暂停" }, "later.json"]);
  assert.deepEqual([keys, success, routes], [["disposed"], [], []]);
  assert.equal(alerts.length, 1);
});
for (const step of [
  { type: "自动任务", data: { action: "enable", taskType: "Unknown" } },
  { type: "切换角色", data: { position: 0, character: "琴" } },
  { type: "失败测试" }
]) test(step.type + " 返回 false 终止并禁止成功通知", async () => {
  registerStepProcessor("失败测试", async () => false);
  await run([step, "later.json"]);
  assert.deepEqual([success, routes], [[], []]);
  assert.equal(alerts.length, 1);
});
test("实时任务配置透传，关闭拾取保留剧情和吃药", async () => {
  const snapshots = [];
  globalThis.keyPress = () => snapshots.push({ ...triggers });
  await run([{ type: "自动任务", data: { action: "enable", taskType: "AutoPick", config: { forceInteraction: true } } },
    { type: "按键", data: "T" }, { type: "自动拾取", data: "关闭" }, { type: "按键", data: "T" }]);
  assert.deepEqual(snapshots, [{ AutoSkip: true, AutoPick: { forceInteraction: true }, AutoEat: true }, { AutoSkip: true, AutoEat: true }]);
  assert.deepEqual(triggers, {});
});
for (const content of ["等待返回主界面 0\n等待 0", [{ type: "等待返回主界面", data: 0 }, { type: "等待", data: 0 }]]) {
  test(typeof content + " 两种等待零值", async () => {
    globalThis.captureGameRegion = () => ({ Find: () => empty, dispose: noop });
    await run(content);
    assert.equal(sleeps.filter(t => t === 1000).length, 600);
    assert.ok(sleeps.includes(5000));
  });
}
test("旧断点执行异常不重放完整流程", async () => {
  settings.useBreakPoint = true;
  files[resume] = JSON.stringify({ blocks: [{ isDefault: true, instructions: [{ type: "键鼠脚本", data: "bad.json" }] }] });
  keyMouseScript.runFile = p => { macros.push(p); throw Error("异常"); };
  await run("地图追踪 head.json");
  assert.deepEqual([routes, macros, success, writes], [[], ["process/演示/bad.json"], [], []]);
});
test("损坏的断点不自动重头执行", async () => {
  settings.useBreakPoint = true; files[resume] = "{";
  await run("按键 E");
  assert.deepEqual([keys, success], [[], []]);
});
test("保存与恢复原队伍和拾取状态，恢复前不切预设队", async () => {
  pathingScript.runFileChecked = () => false;
  const body = "自动拾取 关闭\n切换 琴\n地图追踪 中断.json\n切换 原来队伍\n任务完成\n按键 X";
  await run(body);
  const saved = JSON.parse(files[resume]);
  assert.deepEqual(saved.teamState.originalTeam, ["琴", "丽莎"]);
  assert.equal(saved.triggers.autoPick.enabled, false);
  settings.useBreakPoint = true; settings.team = "战斗";
  genshin.switchParty = () => assert.fail("续跑不能先切换队伍");
  pathingScript.runFileChecked = () => { routes.push(triggers); return true; };
  await run(body);
  assert.deepEqual(routes, [{ AutoSkip: true, AutoEat: true }]);
  assert.equal(writes.at(-1).teamState.originalTeam, null);
  assert.equal(writes.at(-1).completed, true);
  await run(body);
  assert.ok(!keys.includes("X"));
  assert.equal(routes.length, 1);
});
test("断点写入失败停止推进", async () => {
  file.writeTextSync = () => false;
  await run("按键 Q\n按键 E");
  assert.deepEqual([keys, success], [["Q"], []]);
});
test("OCR 空帧不提交上一块", async () => {
  ocr = ["营地"];
  await run("营地：\n按键 Q\n村庄：\n任务完成");
  assert.equal(keys.filter(k => k === "V").length, 13);
  assert.deepEqual([writes, success], [[], []]);
});
test("A、未匹配、B、A 按源顺序续跑同名块", async () => {
  ocr = ["营地", ...Array(13).fill(null), "村庄", "营地"];
  await run("营地：\n按键 Q\n村庄：\n按键 E\n营地：\n按键 W\n任务完成\n默认：\n按键 D");
  assert.deepEqual(keys.filter(k => k !== "V"), ["Q", "D", "E", "W"]);
  assert.deepEqual(writes[0].blocks.map(b => b.description), ["村庄", "营地", "默认"]);
  assert.equal(success.length, 1);
});
test("同一描述仅重试两次", async () => {
  ocr = Array(5).fill("营地");
  await run("营地：\n按键 E");
  assert.deepEqual(keys, ["E", "E", "E"]);
  assert.equal(success.length, 0);
});
for (const result of [false, "throw"]) test("checked 路线失败不降级 " + result, async () => {
  pathingScript.runFileChecked = p => { routes.push("checked"); if (result === "throw") throw Error(p); return false; };
  await run(["test.json", "later.json"]);
  assert.deepEqual([routes, success], [["checked"], []]);
});
test("旧宿主、空格路径与循环次数零", async () => {
  await run("地图追踪 A B.json\n键鼠脚本 x.json 0 主界面 true\n地图追踪 z.json 0");
  assert.deepEqual([routes, macros], [["process/演示/A B.json"], []]);
});
test("主界面循环在离开时结束，图片循环按指定条件退出", async () => {
  const samples = [hit, empty, empty, empty];
  globalThis.captureGameRegion = () => ({ Find: () => samples.shift(), find: () => hit, dispose: noop });
  await run("地图追踪 A.json 3 主界面 true\n键鼠脚本 M.json 3 exit.png true false");
  assert.deepEqual([routes.length, macros.length, success.length], [2, 1, 1]);
});
test("循环到上限时暂停，通知含剧情、行号、指令和原因", async () => {
  settings.pauseBeforeKey = "ESCAPE";
  globalThis.sleep = async ms => { if (ms === 100) onKey?.("F10"); };
  await run("# test\n地图追踪 A.json 2 主界面 true");
  assert.deepEqual([routes.length, keys, success.length, onKey], [2, ["ESCAPE"], 1, null]);
  assert.match(alerts[0], /演示.*第 2 行.*地图追踪 A.json.*最大循环次数/s);
});
for (const icon of ["Question", "Task"]) test(icon + " 使用实际委托模板并在丢失时停止", async () => {
  const paths = [];
  file.ReadImageMatSync = p => { paths.push(p); return mat(p); };
  globalThis.captureGameRegion = () => ({ Find: () => empty, dispose: noop });
  await run("追踪图标 " + icon + "\n按键 F");
  assert.ok(paths.includes("Data/RecognitionObject/Commission/Icon" + icon + "Commission.png"));
  assert.ok(paths.every(p => existsSync(join(base, p))));
  assert.deepEqual([keys.includes("F"), success], [false, []]);
});
test("未指定委托图标可以通过 Task 模板到达", async () => {
  let moved = false;
  globalThis.keyDown = () => { moved = true; };
  globalThis.captureGameRegion = () => ({
    DeriveCrop: () => ({ find: () => ({ text: moved ? "特纳" : "" }), dispose: noop }),
    Find: m => m.path.endsWith("IconTaskCommission.png") ? hit : empty, dispose: noop
  });
  await run("追踪委托 特纳");
  assert.equal(success.length, 1);
});
test("紧贴指令的注释不会传给按键或路线", async () => {
  await run("按键 E#说明\n地图追踪 路线.json//说明\n任务完成#说明\n按键 Q");
  assert.deepEqual([keys, routes], [["E"], ["process/演示/路线.json"]]);
});
test("没有模板的图标不能推进断点", async () => {
  file.readPathSync = () => [];
  await run("追踪图标 Missing\n按键 Q");
  assert.deepEqual([keys, writes, success, alerts.length], [[], [], [], 1]);
});
test("手动按下后遇到路线失败也会松开移动键", async () => {
  globalThis.keyUp = k => keys.push("up:" + k);
  pathingScript.runFileChecked = () => false;
  await run("按键 按下 W\n地图追踪 路线.json\n按键 松开 W");
  assert.deepEqual(keys, ["up:W"]);
});
test("显式选择第一行优先于断点", async () => {
  settings.useBreakPoint = true;
  files[resume] = JSON.stringify(parse("按键 X"));
  await runStory(source, 1);
  assert.deepEqual(keys, ["E"]);
});
test("默认不运行流程中的 JS 扩展", async () => {
  await run("尝试 keyPress('X')\n按键 Y");
  assert.deepEqual([keys, success], [[], []]);
});
test("开启扩展后插件入口可用", async () => {
  settings.allowScriptExtensions = true;
  files["test.js"] = "async function pluginMethod(){keyPress('X');return true}";
  await run("注入 test.js\n尝试 keyPress('Y')");
  assert.deepEqual(keys, ["X", "Y"]);
});
function showPanel(handler) {
  globalThis.htmlMask = {
    show() { alive = true; return "panel"; }, exists: () => alive, close() { alive = false; },
    receive: async () => '{"url":"/ready"}', setClickThrough: (_, through) => frames.push({ through }),
    send(_, url, json) { const data = JSON.parse(json); frames.push({ url, data }); handler?.(url, data); },
    pollAll: () => JSON.stringify(messages.splice(0))
  };
}
test("刷新预选列表并写入路径", async () => {
  settings.process_selector = "刷新剧情列表";
  await Main();
  assert.equal(writes[0][0].process_paths["演示"], source);
  assert.deepEqual(keys, []);
});
test("强制选择可取消，取消不运行预选剧情", async () => {
  settings.forceHtmlPicker = true;
  showPanel(url => { if (url === "/openPicker") messages.push({ url: "/picker/cancelled" }); });
  await Main();
  assert.deepEqual([keys, success, alive, onKey], [[], [], false, null]);
});
test("面板刷新后可选新剧情，行列表与实际起始行一致", async () => {
  settings.forceHtmlPicker = true;
  const path = "process/新剧情/process.json";
  files[path] = "# 注释\n按键 Q\n按键 F\n按键 F";
  showPanel(url => {
    if (url === "/openPicker") {
      file.ReadPathSync = dir => dir === "process" ? ["process/新剧情"] : [path];
      messages.push({ url: "/picker/refresh" }, { url: "/lines", data: { name: "新剧情" } });
    }
    if (url === "/lines") messages.push({ url: "/switch", data: { name: "新剧情", startLine: 3 } });
  });
  await Main();
  assert.deepEqual(frames.find(f => f.url === "/lines").data.lines.map(l => l.selectable), [false, true, true, true]);
  assert.deepEqual(frames.filter(f => f.url === "/line").map(f => f.data.lineNo), [3, 4]);
  assert.deepEqual(keys, ["F", "F"]);
});
test("暂停中放弃可退出且不写成功断点", async () => {
  showPanel((url, data) => { if (url === "/status" && data.status === "paused") messages.push({ url: "/abandon" }); });
  await run("暂停 等待\n按键 Q");
  assert.deepEqual([keys, writes, success, onKey], [[], [], [], null]);
});
test("长等待时切换剧情", async () => {
  showPanel();
  globalThis.sleep = async ms => { if (ms === 150 && !sleeps.length) {
    sleeps.push(ms); messages.push({ url: "/switch", data: { name: "演示", startLine: 3 } });
  } };
  await run("等待 10000\n按键 Q\n按键 W");
  assert.deepEqual([keys, success.length, writes.length], [["W"], 1, 1]);
});
test("持续运行完成后恢复等待，关闭窗口可退出", async () => {
  settings.process_selector = "持续运行";
  let count = 0;
  showPanel((url, data) => {
    if (url === "/status" && data.status === "waiting") {
      if (++count === 1) messages.push({ url: "/switch", data: { name: "演示" } });
      else alive = false;
    }
  });
  await Main();
  assert.deepEqual([keys, count, alive, onKey], [["E"], 2, false, null]);
});
test("面板不可用时强制选择不会误跑", async () => {
  settings.forceHtmlPicker = true;
  await Main();
  assert.deepEqual([keys, alerts.length], [[], 1]);
});
test("两套原有流程和资源完整", () => {
  let count = 0, resources = 0;
  for (const dir of ["上船", "映夏！归乡？千灵节！第二幕"]) {
    const body = read("process/" + dir + "/process.json");
    for (const block of parse(body).blocks) for (const item of block.instructions) {
      count++;
      if (["地图追踪", "键鼠脚本", "图像匹配"].includes(item.type)) {
        assert.ok(existsSync(join(base, "process", dir, item.data)), item.data);
        resources++;
      }
    }
  }
  assert.deepEqual([count, resources], [96, 13]);
});
test("各安装包的脚本、面板及配置语法", () => {
  for (const folder of [".", "../NpcPatrolDialogue", "../PathRecorder", "../AutoTranscribePathing"]) {
    const dir = join(base, folder);
    const manifest = JSON.parse(read(folder + "/manifest.json"));
    assert.ok(existsSync(join(dir, manifest.main)));
    JSON.parse(read(folder + "/" + manifest.settings_ui));
    for (const path of readdirSync(dir, { recursive: true }).filter(p => p.endsWith(".html"))) {
      for (const match of read(folder + "/" + path).matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) new Script(match[1]);
    }
  }
});

test("K 进入交互后放弃能恢复穿透，N 在搜索输入时无效", async () => {
  showPanel();
  panel.initOverlay(getVersion());
  await panel.showOverlay({});
  panel.initKeyHook();
  messages.push({ url: "/inputFocus", data: { focused: true } });
  panel.pumpAndBeat();
  onKey("N"); onKey("K");
  assert.equal(panel.isInteractRequested(), false);
  assert.ok(!frames.some(f => f.url === "/toggle"));
  messages.push({ url: "/inputFocus", data: { focused: false } });
  panel.pumpAndBeat();
  onKey("N"); onKey("K");
  assert.ok(frames.some(f => f.url === "/toggle"));
  messages.push({ url: "/abandon" });
  await panel.waitWhileInteracting();
  assert.equal(panel.hasAbandonRequest(), true);
  assert.deepEqual(frames.filter(f => "through" in f).map(f => f.through), [false, true]);
});

const quest = "process/暂行之策/";
const configFile = "巡逻淮安.json";
function patrolMock(mode) {
  const config = JSON.parse(read(quest + configFile));
  const route = JSON.parse(read(quest + config.route));
  files[quest + configFile] = JSON.stringify(config);
  files[quest + config.route] = JSON.stringify(route);
  const end = route.positions[config.approachPointCount - 1];
  globalThis.getGameMetrics = () => [1920, 1080, 1];
  genshin.getPositionFromMap = () => ({ X: end.x, Y: end.y });
  genshin.getCameraOrientation = () => 0;
  globalThis.moveMouseBy = noop;
  pathingScript.run = json => { routes.push(JSON.parse(json)); return mode !== "failed"; };
  let selected = mode !== "double", talk = false, attempts = 0;
  globalThis.verticalScroll = direction => { keys.push(direction); selected = true; };
  globalThis.keyPress = key => {
    keys.push(key);
    if (++attempts >= (mode === "retry" ? 2 : 1)) talk = true;
  };
  globalThis.sleep = async ms => { if (ms === 300) talk = false; };
  globalThis.captureGameRegion = () => ({
    dispose: noop,
    find(m) {
      if (m.path.endsWith("paimon_menu.png")) return talk ? empty : hit;
      if (m.path.endsWith("IconInTalk.png")) return talk ? hit : empty;
      if (m.path.endsWith("/F.png") && mode !== "noF") {
        return { ...hit, x: 1100, y: selected ? 500 : 450, height: 20 };
      }
      return empty;
    },
    findMulti(m) {
      if (m.path) return list({ y: 450, height: 20 }, { y: 500, height: 20 });
      return list({ text: m[1] === 492 ? "掌柜淮安" : "老板娘" });
    }
  });
  initRealtimeTriggers();
  const prev = snapshotTriggers();
  prev.autoPick.config = { forceInteraction: true };
  restoreTriggers(prev);
  return prev;
}
test("巡逻独立包和加载器使用同一模块，资源完整", () => {
  assert.equal(read("src/steps/patrol.js"), read("../NpcPatrolDialogue/src/patrol.js"));
  const items = parse(read(quest + "process.json")).blocks[0].instructions;
  assert.deepEqual(items.map(i => i.type), ["地图追踪", "对话", "地图追踪", "巡逻对话", "任务完成"]);
  for (const item of items.filter(i => i.data?.endsWith(".json"))) JSON.parse(read(quest + item.data));
  for (const f of ["F.png", "聊天气泡.png"]) assert.ok(existsSync(join(base, quest, "交互识别", f)));
});
for (const [mode, expected] of [["single", ["F"]], ["double", [-1, "F"]], ["retry", ["F", "F"]], ["failed", []], ["noF", []]]) {
  test("巡逻对话 " + mode + " 并还原实时任务", async () => {
    const prev = patrolMock(mode);
    const run = () => patrolStep(configFile, quest + "process.json");
    if (mode === "failed") await assert.rejects(run, /入口回放失败/);
    else if (mode === "noF") {
      let time = 0;
      const original = Date.now;
      Date.now = () => (time += 500);
      try { await assert.rejects(run, /连续卡住/); }
      finally { Date.now = original; }
    } else await run();
    assert.equal(routes.length, 1);
    assert.equal(routes[0].positions.length, 8);
    assert.deepEqual(keys, expected);
    assert.deepEqual(snapshotTriggers(), prev);
  });
}
