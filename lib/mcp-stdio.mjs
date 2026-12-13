// Shared MCP stdio framing (Content-Length or newline-delimited JSON).

export const MAX_FRAME_BYTES = 1024 * 1024;

/**
 * Stdio framing (Content-Length or newline-delimited JSON). Only the header slice is decoded per
 * message, and the buffer is capped: an oversized message is dropped (M5).
 */
export function createFrameReader(onMessage, { maxBytes = MAX_FRAME_BYTES, onContentLength = () => {} } = {}) {
  let buf = Buffer.alloc(0);
  let skip = 0; // bytes of an oversized Content-Length body still to discard
  return function onData(chunk) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
    for (;;) {
      if (skip) {
        const n = Math.min(skip, buf.length);
        skip -= n;
        buf = buf.subarray(n);
        if (skip) return;
      }
      if (!buf.length) return;
      const head = buf.subarray(0, Math.min(buf.length, 64)).toString('latin1');
      const clMatch = /^Content-Length:\s*(\d{1,10})\r?\n\r?\n/i.exec(head);
      if (clMatch) {
        onContentLength();
        const headerLen = clMatch[0].length;
        const bodyLen = Number(clMatch[1]);
        if (bodyLen > maxBytes) {
          buf = buf.subarray(headerLen);
          skip = bodyLen;
          continue;
        }
        if (buf.length < headerLen + bodyLen) return;
        const body = buf.subarray(headerLen, headerLen + bodyLen).toString('utf8');
        buf = buf.subarray(headerLen + bodyLen);
        onMessage(body);
        continue;
      }
      const lower = head.toLowerCase();
      const headerPrefix = lower.startsWith('content-length') || 'content-length'.startsWith(lower);
      if (headerPrefix && buf.length < 64) return; // header still arriving
      const nl = buf.indexOf(0x0a);
      if (nl === -1) {
        if (buf.length > maxBytes) buf = Buffer.alloc(0);
        return;
      }
      const line = nl > maxBytes ? '' : buf.subarray(0, nl).toString('utf8').trim();
      buf = buf.subarray(nl + 1);
      if (line) onMessage(line);
    }
  };
}

export function attachStdioTransport(handle, { tag = 'agy-lite-mcp' } = {}) {
  let useContentLength = false;

  const writeMsg = (obj) => {
    const json = JSON.stringify(obj);
    if (useContentLength) {
      const len = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${len}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  };

  const dispatch = (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    Promise.resolve()
      .then(() => handle(msg))
      .then((reply) => { if (reply) writeMsg(reply); })
      .catch((e) => { try { process.stderr.write(`[${tag}] ${e?.message || e}\n`); } catch { /* ignore */ } });
  };

  const reader = createFrameReader(dispatch, { onContentLength: () => { useContentLength = true; } });
  process.stdin.on('data', reader);
  process.stdout.on('error', () => { /* EPIPE: client went away */ });
  process.on('uncaughtException', (e) => { try { process.stderr.write(`[${tag}] ${e?.stack || e}\n`); } catch { /* ignore */ } });
  process.on('unhandledRejection', (e) => { try { process.stderr.write(`[${tag}] ${e?.stack || e}\n`); } catch { /* ignore */ } });
}
