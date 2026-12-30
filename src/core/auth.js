'use strict';

/**
 * src/core/auth.js
 * 多租户 Token 鉴权 + 成员软删除 + 毫秒级吊销。
 *
 * 模型：
 *  - 每个老人 / 每个家属成员各持一枚长链 Token（演示种子见 store.js）。
 *  - `resolveToken(token)` 把 Token 映射为 { familyId, kind, memberId, role, status }。
 *  - 成员被移除 = `status -> 'removed'`（软删除），历史记录保留；Token 即刻失效。
 *  - 吊销时广播 `member.revoked` 并强制断开该成员所有活跃 SSE 连接。
 */

const nowIso = () => new Date().toISOString();
const DEMO_TOKEN_ALIASES = Object.freeze({
  'demo-family-001': 'demo-member-admin',
});

function createAuth(store, sseHub) {
  function findFamily(familyId) {
    return store.state.families.find((f) => f.id === familyId) || null;
  }

  /** Token -> 上下文。失效/不存在返回 null。 */
  function resolveToken(rawToken) {
    if (!rawToken) return null;
    const token = store.state.demoMode !== false && DEMO_TOKEN_ALIASES[rawToken]
      ? DEMO_TOKEN_ALIASES[rawToken]
      : rawToken;
    for (const f of store.state.families) {
      if (f.elder && f.elder.token === token) {
        return {
          familyId: f.id,
          kind: 'elder',
          memberId: null,
          elderId: f.elder.id,
          name: f.elder.name,
          role: 'elder',
          status: 'active',
        };
      }
      for (const m of f.members || []) {
        if (m.token === token) {
          return {
            familyId: f.id,
            kind: 'member',
            memberId: m.id,
            name: m.name,
            role: m.role,
            status: m.status,
          };
        }
      }
    }
    return null;
  }

  /**
   * 从请求提取并解析 Token。
   * 优先 `Authorization: Bearer <token>`，其次兼容老人页 `?t=` / `?token=`。
   * @param {import('http').IncomingMessage} req
   * @param {URLSearchParams} searchParams
   */
  function authenticate(req, searchParams) {
    let token = null;
    const header = req.headers && req.headers['authorization'];
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      token = header.slice(7).trim();
    }
    if (!token && searchParams) {
      token = searchParams.get('t') || searchParams.get('token');
    }
    return resolveToken(token);
  }

  /** 移除成员（软删除 + 吊销 Token + 断 SSE），历史署名保留。 */
  function revokeMember(familyId, memberId, operatorCtx) {
    const family = findFamily(familyId);
    if (!family) return { ok: false, code: 'FAMILY_NOT_FOUND' };
    const member = (family.members || []).find((m) => m.id === memberId);
    if (!member) return { ok: false, code: 'MEMBER_NOT_FOUND' };
    if (member.status === 'removed') return { ok: false, code: 'ALREADY_REMOVED' };

    const operatorName = operatorCtx && operatorCtx.name ? operatorCtx.name : (operatorCtx && operatorCtx.memberId) || 'unknown';
    const revokedAt = nowIso();
    member.status = 'removed';
    member.removedAt = revokedAt;
    member.removedBy = operatorName;

    store.state.audit.push({
      at: revokedAt,
      actor: operatorName,
      action: 'member.revoke',
      target: memberId,
      familyId,
    });

    if (sseHub) {
      sseHub.publish(familyId, 'member.revoked', {
        memberId,
        name: member.name,
        revokedAt,
        by: operatorName,
      });
      sseHub.closeMember(familyId, memberId);
    }

    store.persist();
    return { ok: true, member };
  }

  /** 撤销移除（软删除恢复）。 */
  function restoreMember(familyId, memberId, operatorCtx) {
    const family = findFamily(familyId);
    if (!family) return { ok: false, code: 'FAMILY_NOT_FOUND' };
    const member = (family.members || []).find((m) => m.id === memberId);
    if (!member) return { ok: false, code: 'MEMBER_NOT_FOUND' };
    if (member.status !== 'removed') return { ok: false, code: 'NOT_REMOVED' };

    const operatorName = operatorCtx && operatorCtx.name ? operatorCtx.name : 'unknown';
    member.status = 'active';
    member.restoredAt = nowIso();
    member.restoredBy = operatorName;
    store.state.audit.push({
      at: nowIso(),
      actor: operatorName,
      action: 'member.restore',
      target: memberId,
      familyId,
    });
    store.persist();
    return { ok: true, member };
  }

  return { findFamily, resolveToken, authenticate, revokeMember, restoreMember };
}

module.exports = { createAuth };
