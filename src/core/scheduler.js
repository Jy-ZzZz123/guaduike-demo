'use strict';

/**
 * src/core/scheduler.js
 * 任务调度器：生产模式 30s 一次，演示加速模式（默认 2s）便于现场验收。
 *
 * 提供三类回调注册口：
 *  - onTick：每个周期都触发（做位置窗口清扫等）。
 *  - onRemind：提醒命中（remindAt <= now）。
 *  - onEscalate：超时升级检测（dueAt 已过且仍未处理）。
 *
 * 调度器本身不读写业务，只负责「定时 + 派发」，业务逻辑由路由层注入。
 */

function createScheduler(options = {}) {
  const productionMs = options.productionMs || 30000;
  const demoMs = options.demoMs || 2000;
  const medScheduleMs = options.medScheduleMs || 20000;
  let intervalMs = options.intervalMs || productionMs;
  let mode = options.mode || 'demo';
  let timer = null;
  let medScheduleTimer = null;

  const callbacks = { onTick: [], onRemind: [], onEscalate: [], onMedSchedule: [] };

  function run(cb, now) {
    try {
      cb(now);
    } catch (_e) {
      // 调度回调错误不打断其它回调
    }
  }

  function tick() {
    const now = Date.now();
    for (const cb of callbacks.onTick) run(cb, now);
    for (const cb of callbacks.onRemind) run(cb, now);
    for (const cb of callbacks.onEscalate) run(cb, now);
  }

  function tickMedSchedule(now = Date.now()) {
    for (const cb of callbacks.onMedSchedule) run(cb, now);
  }

  function start() {
    if (!timer) {
      timer = setInterval(tick, intervalMs);
      if (timer.unref) timer.unref();
    }
    if (!medScheduleTimer) {
      medScheduleTimer = setInterval(() => tickMedSchedule(Date.now()), medScheduleMs);
      if (medScheduleTimer.unref) medScheduleTimer.unref();
    }
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (medScheduleTimer) {
      clearInterval(medScheduleTimer);
      medScheduleTimer = null;
    }
  }

  function setMode(nextMode) {
    mode = nextMode;
    intervalMs = nextMode === 'demo' ? demoMs : productionMs;
    if (timer) {
      clearInterval(timer);
      timer = setInterval(tick, intervalMs);
      if (timer.unref) timer.unref();
    }
  }

  function on(event, cb) {
    if (callbacks[event]) callbacks[event].push(cb);
  }

  return {
    start,
    stop,
    tickNow: tick,
    tickMedSchedule,
    setMode,
    on,
    get intervalMs() { return intervalMs; },
    get medScheduleMs() { return medScheduleMs; },
    get mode() { return mode; },
  };
}

module.exports = { createScheduler };
