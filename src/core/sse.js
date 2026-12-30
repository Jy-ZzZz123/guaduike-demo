'use strict';

/**
 * src/core/sse.js
 * 多租户隔离 SSE 中心。
 *
 * 能力：
 *  - 15s 心跳保活（`: ping` 注释帧）。
 *  - `Last-Event-ID` 断线补发（读取 store.state.eventLog 环形缓冲）。
 *  - 按 familyId（租户）隔离广播；`closeMember` 可按成员强制断开。
 *  - `publish` 会把事件写入 eventLog（供补发与审计），再推给同租户所有连接。
 *
 * 事件线格式：`id:` + `event:` + `data:`（JSON）。
 */

const crypto = require('crypto');

function createSseHub(options = {}) {
  const maxEvents = options.maxEvents || 1000;
  const heartbeatMs = options.heartbeatMs || 15000;
  const storeRef = options.store || null;

  let seq = (storeRef?.state.eventLog || []).reduce((last, event) => Math.max(last, event.seq), 0);
  const clients = new Map(); // connId -> conn

  function canReceive(conn, event) {
    if (event.familyId !== conn.familyId) return false;
    if (event.audience === 'family' && !['admin', 'member'].includes(conn.role)) return false;
    if (event.audience === 'elder' && conn.role !== 'elder') return false;
    if (event.type === 'reminder.banner' && event.broadcastId) {
      const family = storeRef?.state.families.find(family => family.id === event.familyId);
      const broadcast = family?.meds?.find(med => med.id === event.data.medId)?.broadcast;
      if (!broadcast || broadcast.id !== event.broadcastId || broadcast.status === 'confirmed') return false;
    }
    if (event.type === 'reminder.banner' && event.data?.noticeId) {
      const family = storeRef?.state.families.find(family => family.id === event.familyId);
      const notice = family?.elderNotices?.find(item => item.id === event.data.noticeId);
      if (notice && notice.status === 'acked') return false;
    }
    return true;
  }

  function nextSeq() {
    seq += 1;
    return seq;
  }

  function writeEvent(conn, event) {
    let out = '';
    if (event.id != null) out += `id: ${event.id}\n`;
    out += `event: ${event.type || 'message'}\n`;
    out += `data: ${JSON.stringify(event)}\n\n`;
    conn.res.write(out);
  }

  /**
   * 建立一条 SSE 连接。
   * @param {import('http').ServerResponse} res
   * @param {{familyId?: string, memberId?: string|null, role?: string|null, lastEventId?: string|number}} ctx
   * @returns {string} connId
   */
  function connect(res, ctx = {}) {
    const connId = crypto.randomBytes(8).toString('hex');
    const conn = {
      res,
      connId,
      familyId: ctx.familyId || null,
      memberId: ctx.memberId || null,
      role: ctx.role || null,
      lastEventId: 0,
      closed: false,
      heartbeat: null,
    };

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 2000\n\n');

    writeEvent(conn, {
      id: String(nextSeq()),
      seq,
      type: 'hello',
      familyId: conn.familyId,
      occurredAt: new Date().toISOString(),
      data: { memberId: conn.memberId, role: conn.role, lastEventId: conn.lastEventId },
    });

    // Last-Event-ID 补发
    const last = Number(ctx.lastEventId || 0);
    if (last > 0 && storeRef && Array.isArray(storeRef.state.eventLog)) {
      for (const evt of storeRef.state.eventLog) {
        if (evt.seq > last && canReceive(conn, evt)) writeEvent(conn, evt);
      }
    }

    conn.heartbeat = setInterval(() => {
      if (!conn.closed) {
        try { conn.res.write(': ping\n\n'); } catch (_e) { disconnect(connId); }
      }
    }, heartbeatMs);
    if (conn.heartbeat.unref) conn.heartbeat.unref();

    clients.set(connId, conn);
    res.on('close', () => disconnect(connId));
    return connId;
  }

  function disconnect(connId) {
    const conn = clients.get(connId);
    if (!conn) return;
    conn.closed = true;
    if (conn.heartbeat) clearInterval(conn.heartbeat);
    clients.delete(connId);
    try { conn.res.end(); } catch (_e) { /* already closed */ }
  }

  /**
   * 向某个租户广播事件，并写入环形缓冲。
   */
  function publish(familyId, type, data, extra = {}) {
    const event = {
      id: String(nextSeq()),
      seq,
      familyId,
      type,
      occurredAt: new Date().toISOString(),
      data,
      ...extra,
    };

    if (storeRef) {
      const log = Array.isArray(storeRef.state.eventLog) ? storeRef.state.eventLog : [];
      log.push(event);
      if (log.length > maxEvents) log.splice(0, log.length - maxEvents);
      storeRef.state.eventLog = log;
    }

    for (const conn of clients.values()) {
      if (conn.closed) continue;
      if (!canReceive(conn, event)) continue;
      try {
        writeEvent(conn, event);
        conn.lastEventId = event.seq;
      } catch (_e) {
        disconnect(conn.connId);
      }
    }
    return event;
  }

  /** 强制关闭某成员在该租户下的所有活跃连接（解绑即断流）。 */
  function closeMember(familyId, memberId) {
    const closed = [];
    for (const conn of clients.values()) {
      if (conn.familyId === familyId && conn.memberId === memberId && !conn.closed) {
        closed.push(conn.connId);
        disconnect(conn.connId);
      }
    }
    return closed;
  }

  function closeAll() {
    for (const connId of [...clients.keys()]) disconnect(connId);
  }

  function count(familyId) {
    let n = 0;
    for (const c of clients.values()) if (c.familyId === familyId && !c.closed) n += 1;
    return n;
  }

  function isRoleOnline(householdId, role) {
    if (!householdId || !role) return false;
    for (const conn of clients.values()) {
      if (conn.closed || conn.res?.writableEnded || conn.res?.destroyed || conn.res?.ended) continue;
      if (conn.familyId !== householdId) continue;
      if (role === 'family') {
        if (conn.role === 'admin' || conn.role === 'member') return true;
      } else if (conn.role === role) {
        return true;
      }
    }
    return false;
  }

  return {
    connect,
    disconnect,
    publish,
    closeMember,
    closeAll,
    count,
    isRoleOnline,
    clients,
    get seq() { return seq; },
  };
}

module.exports = { createSseHub };
