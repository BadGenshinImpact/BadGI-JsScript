import { runPatrol } from './src/patrol.js';

function numberSetting(value, fallback) {
  if (value == null || String(value).trim() === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

async function main() {
  const config = {
    npc: String(settings.npc || '淮安').trim(),
    routeFile: String(settings.routeFile || '暂行之策-安全下楼与巡逻.json').trim(),
    patrolStartIndex: numberSetting(settings.patrolStartIndex, 8),
    approachPointCount: numberSetting(settings.approachPointCount, 8),
    maxRounds: numberSetting(settings.maxRounds, 6),
    timeoutSeconds: numberSetting(settings.timeoutSeconds, 240),
    arrivalDistance: numberSetting(settings.arrivalDistance, 1.2),
    noSkip: !!settings.noSkip,
    noEat: !!settings.noEat
  };
  log.info('巡逻对话启动，目标 NPC：' + config.npc);
  dispatcher.clearAllTriggers();
  try {
    if (!config.noSkip) dispatcher.addTrigger(new RealtimeTimer('AutoSkip'));
    if (!config.noEat) dispatcher.addTrigger(new RealtimeTimer('AutoEat'));
    await runPatrol(config);
  } finally {
    dispatcher.clearAllTriggers();
  }
}

await main();
