// Sinew Remote relay for Cloudflare Workers (free plan).
//
// Same wire protocol as server.mjs: routes opaque, end-to-end encrypted frames
// between a paired phone and its PC, and serves the mobile PWA (static assets
// from ./public). All routing state lives in ONE Durable Object, so the PC and
// its phones always meet in the same place. The Durable Object uses the
// WebSocket Hibernation API: it sleeps (and costs nothing) between frames, so
// every piece of routing state is kept in the sockets' attachments instead of
// in memory.
//
// Socket attachment shapes:
//   { role: "new" }                                   just connected
//   { role: "pc", pcId, code?, codeExpiresAtMs? }     a Sinew desktop
//   { role: "phone", connId, pcId, deviceId, superseded? }
//   { role: "stale" }                                 replaced, closing
//
// Web Push (pc_push) is not supported here yet: /vapid-public-key answers
// null, which the phone app already reports as "Push is not configured".

import { DurableObject } from "cloudflare:workers";

const OPEN = 1;

function json(body, init = {}) {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...(init.headers || {}),
    },
  });
}

function randomId(prefix) {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const b64 = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${prefix}_${b64}`;
}

function send(ws, frame) {
  if (!ws || ws.readyState !== OPEN) return false;
  try {
    ws.send(JSON.stringify(frame));
    return true;
  } catch {
    return false;
  }
}

function closeQuietly(ws, code = 1000, reason = "") {
  try {
    ws.close(code, reason);
  } catch {
    // best effort
  }
}

function meta(ws) {
  try {
    return ws.deserializeAttachment() || { role: "new" };
  } catch {
    return { role: "new" };
  }
}

export class Relay extends DurableObject {
  async fetch(request) {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected a WebSocket upgrade", { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ role: "new" });
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---- lookups over the live sockets ---------------------------------------

  live() {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === OPEN);
  }

  pcSocket(pcId) {
    if (!pcId) return null;
    return this.live().find((ws) => {
      const m = meta(ws);
      return m.role === "pc" && m.pcId === pcId;
    }) || null;
  }

  phoneSockets(predicate) {
    return this.live().filter((ws) => {
      const m = meta(ws);
      return m.role === "phone" && predicate(m);
    });
  }

  phoneByDevice(deviceId) {
    if (!deviceId) return null;
    return this.phoneSockets((m) => m.deviceId === deviceId && !m.superseded)[0] || null;
  }

  phoneByConn(connId) {
    if (!connId) return null;
    return this.phoneSockets((m) => m.connId === connId)[0] || null;
  }

  // ---- hibernation handlers --------------------------------------------------

  async webSocketMessage(ws, data) {
    let frame;
    try {
      frame = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
    } catch {
      send(ws, { kind: "relay_error", message: "invalid JSON frame" });
      return;
    }
    const kind = String(frame?.kind || "");
    if (kind.startsWith("pc_")) {
      this.handlePcFrame(ws, frame);
    } else if (kind.startsWith("phone_")) {
      this.handlePhoneFrame(ws, frame);
    } else {
      send(ws, { kind: "relay_error", message: `unknown frame: ${kind}` });
    }
  }

  async webSocketClose(ws, code, reason) {
    this.forget(ws);
    closeQuietly(ws, code === 1005 ? 1000 : code, reason);
  }

  async webSocketError(ws) {
    this.forget(ws);
  }

  forget(ws) {
    const m = meta(ws);
    ws.serializeAttachment({ role: "stale" });
    if (m.role === "pc") {
      for (const phone of this.phoneSockets((p) => p.pcId === m.pcId)) {
        send(phone, { kind: "pc_status", reachable: false });
      }
    } else if (m.role === "phone" && !m.superseded && m.deviceId) {
      send(this.pcSocket(m.pcId), { kind: "phone_disconnected", device_id: m.deviceId });
    }
  }

  // ---- PC frames -------------------------------------------------------------

  handlePcFrame(ws, frame) {
    switch (frame.kind) {
      case "pc_hello": {
        const pcId = String(frame.pc_id || "");
        if (!pcId) return;
        const existing = this.pcSocket(pcId);
        if (existing && existing !== ws) {
          existing.serializeAttachment({ role: "stale" });
          closeQuietly(existing, 4000, "replaced");
        }
        ws.serializeAttachment({ role: "pc", pcId });
        send(ws, { kind: "pc_registered", pc_id: pcId });
        for (const phone of this.phoneSockets((p) => p.pcId === pcId && !p.superseded)) {
          send(phone, { kind: "pc_status", reachable: true });
          if (meta(phone).deviceId) {
            send(ws, { kind: "phone_connected", device_id: meta(phone).deviceId });
          }
        }
        break;
      }
      case "pc_pairing_code": {
        const m = meta(ws);
        const pcId = String(frame.pc_id || "");
        const code = String(frame.code || "");
        if (m.role !== "pc" || !pcId || pcId !== m.pcId || !code) return;
        ws.serializeAttachment({
          ...m,
          code,
          codeExpiresAtMs: Number(frame.expires_at_ms || 0),
        });
        break;
      }
      case "pc_pair_response": {
        const phone = this.phoneByConn(String(frame.phone_conn_id || ""));
        if (!phone) return;
        send(phone, {
          kind: "pairing_response",
          accepted: Boolean(frame.accepted),
          pcPublicKey: frame.pc_public_key || null,
          encrypted: frame.encrypted || null,
          error: frame.error || null,
        });
        break;
      }
      case "pc_cipher": {
        send(this.phoneByDevice(String(frame.device_id || "")), {
          kind: "pc_cipher",
          envelope: frame.envelope,
        });
        break;
      }
      case "pc_push": {
        // Web Push is not available on this relay (see the header comment).
        break;
      }
      case "pc_revoke_device": {
        const deviceId = String(frame.device_id || "");
        for (const phone of this.phoneSockets((p) => p.deviceId === deviceId)) {
          send(phone, { kind: "device_revoked" });
          phone.serializeAttachment({ role: "stale" });
          closeQuietly(phone, 4001, "device revoked");
        }
        break;
      }
      default:
        send(ws, { kind: "error", message: `unknown pc frame: ${frame.kind}` });
    }
  }

  // ---- phone frames ----------------------------------------------------------

  handlePhoneFrame(ws, frame) {
    switch (frame.kind) {
      case "phone_pair_request":
        this.routePairingRequest(ws, frame);
        break;
      case "phone_hello":
        this.routePhoneHello(ws, frame);
        break;
      case "phone_cipher":
        this.routePhoneCipher(ws, frame);
        break;
      default:
        send(ws, { kind: "relay_error", message: `unknown phone frame: ${frame.kind}` });
    }
  }

  routePairingRequest(ws, frame) {
    const code = String(frame.code || "").trim();
    const now = Date.now();
    const pc = code
      ? this.live().find((s) => {
          const m = meta(s);
          return m.role === "pc" && m.code === code;
        })
      : null;
    if (!pc || Number(meta(pc).codeExpiresAtMs || 0) <= now) {
      send(ws, {
        kind: "pairing_response",
        accepted: false,
        error: "Pairing code expired or not found.",
      });
      return;
    }
    const pcId = meta(pc).pcId;
    const connId = randomId("phone");
    ws.serializeAttachment({ role: "phone", connId, pcId, deviceId: null });
    send(pc, {
      kind: "pairing_request",
      phone_conn_id: connId,
      code,
      device_name: String(frame.deviceName || "Phone"),
      phone_public_key: String(frame.phonePublicKey || ""),
    });
  }

  routePhoneHello(ws, frame) {
    const pcId = String(frame.pcId || "");
    const deviceId = String(frame.deviceId || "");
    if (deviceId) {
      for (const older of this.phoneSockets((p) => p.deviceId === deviceId)) {
        if (older !== ws) older.serializeAttachment({ ...meta(older), superseded: true });
      }
    }
    ws.serializeAttachment({ role: "phone", connId: randomId("phone"), pcId, deviceId });
    const pc = this.pcSocket(pcId);
    send(ws, { kind: "pc_status", reachable: Boolean(pc) });
    if (pc && deviceId) send(pc, { kind: "phone_connected", device_id: deviceId });
  }

  routePhoneCipher(ws, frame) {
    const deviceId = String(frame.deviceId || "");
    const own = meta(ws);
    const phoneMeta = (deviceId && this.phoneByDevice(deviceId) && meta(this.phoneByDevice(deviceId)))
      || (own.role === "phone" ? own : null);
    const pc = phoneMeta ? this.pcSocket(phoneMeta.pcId) : null;
    if (!pc) {
      send(ws, { kind: "pc_status", reachable: false });
      return;
    }
    send(pc, { kind: "phone_cipher", device_id: deviceId, envelope: frame.envelope });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") return json({ ok: true });
    if (url.pathname === "/vapid-public-key") return json({ publicKey: null });
    if (url.pathname === "/ws") {
      const stub = env.RELAY.get(env.RELAY.idFromName("relay"));
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
