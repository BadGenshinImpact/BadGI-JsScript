import { test } from "node:test";
import assert from "node:assert/strict";
import { processTrackData } from "../AutoTranscribePathing/lib/optimization.js";
import { getPlayerPosition } from "../AutoTranscribePathing/lib/getPosition.js";
import { rdp } from "../PathRecorder/calculate.js";

const noop = () => {};
globalThis.log = { info: noop, debug: noop, warn: noop, error: noop };
const states = { FLY: "fly", SWIM: "swim", CLIMB: "climb" };
const points = values => values.map((x, i) => ({ id: i + 1, x, y: 1, state: "normal", timestamp: i * 500, type: "path" }));

test("二维简化保留原路折返及同坐标的不同节点", () => {
  assert.deepEqual(rdp(points([0, 10, 1, 10, 0]), 1).map(p => p.id), [1, 2, 3, 4, 5]);
});
test("保留目标点、动作与传送点", async () => {
  const data = { positions: points([0, 1, 2, 3, 4, 5]) };
  data.positions[1].type = "target";
  data.positions[2].action = "interact";
  data.positions[3].type = "teleport";
  await processTrackData(data, states, states);
  assert.deepEqual(data.positions.map(p => p.x), [0, 1, 2, 3, 5]);
  assert.equal(data.positions[2].action, "interact");
});
test("细密模式跳过简化，仍生成收翼动作并清除录制状态", async () => {
  const data = { positions: points([0, 0.2, 0.4, 0.6, 0.8]) };
  data.positions[1].state = data.positions[2].state = "fly";
  await processTrackData(data, states, states, true);
  assert.equal(data.positions.length, 5);
  assert.equal(data.positions[2].action, "stop_flying");
  assert.ok(data.positions.every(p => p.state === undefined && p.timestamp === undefined));
});
test("细密模式沿用地图类型并关闭定位缓存", async () => {
  globalThis.settings = { keepDensePath: true };
  const args = [];
  globalThis.genshin = { getPositionFromMap(...a) { args.push(a); return { X: 1, Y: 2 }; } };
  await getPlayerPosition({ x: 1, y: 2 }, "TheChasm");
  settings.keepDensePath = false;
  await getPlayerPosition({ x: 1, y: 2 }, "TheChasm");
  assert.deepEqual(args, [["TheChasm", 0], ["TheChasm", 1, 2]]);
});
test("录制器启动、从缓存导出并释放 HUD 和热键", async () => {
  const out = {};
  const events = [];
  globalThis.settings = { keepDensePath: true };
  globalThis.file = {
    readTextSync: p => p.endsWith("meta.json") ? JSON.stringify({
      questName: "测试", questLocation: "璃月", currentStepIndex: 2,
      steps: [{ type: "move", data: "track-1.json" }, { type: "ocr", data: "对话 淮安" }]
    }) : JSON.stringify({ info: {}, positions: points([0, 1]) }),
    writeTextSync: (path, data) => { out[path] = data; return true; }
  };
  globalThis.sleep = async () => {};
  globalThis.htmlMask = {
    show: () => "hud", setClickThrough: noop, exists: () => true, send: noop,
    receive: async () => JSON.stringify({ url: "/action", data: { type: "export" } }),
    close: () => events.push("close")
  };
  globalThis.KeyMouseHook = class { OnKeyDown() {} Dispose() { events.push("dispose"); } };
  globalThis.RealtimeTimer = class {};
  globalThis.dispatcher = { addTrigger: noop, clearAllTriggers: () => events.push("clear") };
  globalThis.notification = { send: noop };
  await import("../PathRecorder/main.js");
  assert.equal(out["process/璃月/测试/process.json"], "作者：User\n地图追踪 测试-1.json\n对话 淮安");
  assert.equal(JSON.parse(out["process/璃月/测试/测试-1.json"]).positions.length, 2);
  assert.deepEqual(JSON.parse(out["process/_cache/meta.json"]), { cleared: true });
  assert.deepEqual(events, ["dispose", "close", "clear"]);
});
