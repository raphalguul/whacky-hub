'use strict';

function createD1(cfConfig) {
  const accountId = cfConfig.AccountId;
  const databaseId = cfConfig.D1DatabaseId;
  const apiToken = cfConfig.ApiToken;

  const configured = accountId && databaseId && apiToken;

  async function query(sql, params = []) {
    if (!configured) {
      return { ok: false, error: 'D1 not configured' };
    }
    const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sql, params }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.success === false) {
        const detail = body.errors?.map(e => e.message || e.code).join('; ') || res.statusText;
        return { ok: false, error: detail };
      }
      return { ok: true, data: body.result };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  return {
    configured,
    query,
    accountId,
    databaseId,
  };
}

module.exports = { createD1 };