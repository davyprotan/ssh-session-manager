// Sends built-in terminal audit events to the Next.js side, which owns the
// database. Fire-and-forget: the returned function never throws and never
// makes a terminal wait, whatever state the server is in.
//
// Events are sent one at a time so they are recorded in the order they
// happened. If the server stalls, the queue is capped and new events are
// dropped. Failure logs name the event only, never its fields.

const http = require('http');

const MAX_PENDING = 200;

function createAuditClient({ appUrl, internalToken, timeoutMs = 3000, maxPending = MAX_PENDING }) {
  const queue = [];
  let sending = false;

  function post(payload) {
    return new Promise((resolve, reject) => {
      const req = http.request(`${appUrl}/api/internal/audit`, {
        method: 'POST',
        headers: {
          'x-internal-token': internalToken,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        },
      }, (res) => {
        res.resume();
        res.on('error', reject);
        res.on('end', () => {
          if (res.statusCode === 200) resolve();
          else reject(new Error(`HTTP ${res.statusCode}`));
        });
      });
      req.on('error', reject);
      req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
      req.end(payload);
    });
  }

  async function drain() {
    if (sending) return;
    sending = true;
    while (queue.length > 0) {
      const { event, payload } = queue.shift();
      try { await post(payload); }
      catch (e) { console.warn(`[audit] ${event} not recorded:`, e?.message || e); }
    }
    sending = false;
  }

  return function audit(event, fields) {
    try {
      if (queue.length >= maxPending) {
        console.warn(`[audit] ${event} not recorded: queue full`);
        return;
      }
      queue.push({ event, payload: JSON.stringify({ ...fields, event }) });
      void drain();
    } catch (e) {
      console.warn(`[audit] ${event} not recorded:`, e?.message || e);
    }
  };
}

module.exports = { createAuditClient };
