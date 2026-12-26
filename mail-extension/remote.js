/* The line between a paired phone and the home PC. Loaded by the extension, and by the
   app on a phone, so both ends are always the same code. mail-extension has a copy, as an
   extension can't load a file from outside its folder: change both together.

   Each side writes one row in payroll_config, which anyone can read and write, as this
   app has no login. So everything in them is locked with a key made from the pairing
   code: a stranger can neither read a message nor make one the PC would accept. The
   code itself only ever sits on the two devices. The url and key below are the public
   ones from index.html. */
globalThis.sbRemote = (() => {
  const BASE = "https://grspmjuuqfvjkwlswioj.supabase.co/rest/v1/payroll_config";
  const ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imdyc3BtanV1cWZ2amt3bHN3aW9qIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODc2NjUyNTYsImV4cCI6MjEwMzI0MTI1Nn0.19IwDPKIUcvnM4yaEVYg2-l2d5pmTDqYfG7dGlhzx8s";
  const headers = { apikey: ANON, Authorization: `Bearer ${ANON}`, "Content-Type": "application/json" };
  const call = async (query, opts = {}) => {
    const res = await fetch(BASE + query, { signal: AbortSignal.timeout(10000), ...opts, cache: "no-store", headers: { ...headers, ...opts.headers } });
    if (!res.ok) throw new Error(`database said ${res.status}`);
    return res;
  };

  // No letters or digits that look alike. 20 of these can't be guessed.
  const LETTERS = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
  const newCode = () => {
    let code = "";
    while (code.length < 20) {
      for (const b of crypto.getRandomValues(new Uint8Array(32))) {
        if (b < 8 * LETTERS.length && code.length < 20) code += LETTERS[b % LETTERS.length];
      }
    }
    return code;
  };
  const tidy = (text) => String(text || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

  const bytes = (text) => new TextEncoder().encode(text);
  const keyFor = async (code) =>
    crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", bytes(`sb-remote|${code}`)), "AES-GCM", false, ["encrypt", "decrypt"]);
  const toB64 = (buf) => btoa(Array.from(new Uint8Array(buf), (b) => String.fromCharCode(b)).join(""));
  const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  // The row's name is sealed in, so a message can't be copied from one row to the other.
  const seal = async (code, row, value) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const box = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: bytes(row) }, await keyFor(code), bytes(JSON.stringify(value)));
    return { iv: toB64(iv), box: toB64(box) };
  };
  const unseal = async (code, row, data) => {
    try {
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(data.iv), additionalData: bytes(row) }, await keyFor(code), fromB64(data.box));
      return JSON.parse(new TextDecoder().decode(plain));
    } catch (e) { return null; } // someone else's, or a different code
  };

  const put = async (code, row, value) => {
    await call("?on_conflict=id", {
      method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ id: row, data: await seal(code, row, value) }),
    });
  };
  const read = async (row) => (await (await call(`?id=eq.${row}&select=data,updated_at`)).json())[0] || null;
  // For what is public anyway, so not locked.
  const putOpen = async (row, value) => {
    await call("?on_conflict=id", {
      method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ id: row, data: value }),
    });
  };
  const get = async (code, row) => { const r = await read(row); return r && unseal(code, row, r.data); };
  // Read once, then gone: a sign-in code shouldn't lie around, locked or not.
  const take = async (code, row) => {
    const r = await read(row);
    if (!r) return null;
    await call(`?id=eq.${row}&updated_at=eq.${encodeURIComponent(r.updated_at)}`, { method: "DELETE" });
    return unseal(code, row, r.data);
  };
  const drop = (row) => call(`?id=eq.${row}`, { method: "DELETE" });

  // Watch live's pieces of video, locked like the messages but without a row to belong to.
  const locker = async (code) => {
    const key = await keyFor(code), additionalData = bytes("live-video");
    return {
      lock: async (data) => {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        return { iv: toB64(iv), box: toB64(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, data)) };
      },
      unlock: async (p) => new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(p.iv), additionalData }, key, fromB64(p.box))),
    };
  };
  /* A line held open between the two ends, through the same Supabase project. Nothing is
     stored, and the channel's name comes from the pairing code, so nobody else can find it.
     Single words go over "line"; "video" is Watch live's own, so it can't hold those up. */
  const link = (code, heard, room = "line") => {
    let ws = null, channel = "", joined = false, shut = false, n = 0, tries = 0, lastHeard = Date.now(), retry = null;
    const out = (topic, event, payload) => { if (ws?.readyState === 1) ws.send(JSON.stringify({ topic, event, payload, ref: String(++n), join_ref: "1" })); };
    const open = async () => {
      channel = channel || `realtime:sb-${[...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(`sb-${room}|${code}`)))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
      if (shut) return;
      const mine = ws = new WebSocket(`${BASE.replace("https", "wss").replace("/rest/v1/payroll_config", "")}/realtime/v1/websocket?apikey=${ANON}&vsn=1.0.0`);
      mine.onopen = () => out(channel, "phx_join", { config: { broadcast: { ack: false, self: false }, presence: { enabled: false }, private: false } });
      mine.onmessage = (ev) => {
        if (ws !== mine) return;
        lastHeard = Date.now();
        const m = JSON.parse(ev.data);
        if (m.topic !== channel) return;
        if (m.event === "phx_reply" && m.payload.status === "ok" && !joined) { joined = true; tries = 0; heard("joined"); }
        if (m.event === "broadcast") heard(m.payload.event, m.payload.payload);
        if (m.event === "phx_error" || m.event === "phx_close") mine.close();
      };
      mine.onclose = () => { if (ws === mine) { ws = null; again(); } };
    };
    const again = () => { joined = false; clearTimeout(retry); if (!shut) retry = setTimeout(open, Math.min(500 * 2 ** tries++, 15000)); };
    // Supabase hangs up on a silent line, and this is also what keeps the extension awake.
    const beat = setInterval(() => {
      if (Date.now() - lastHeard > 45000 && ws) { const old = ws; ws = null; old.close(); lastHeard = Date.now(); again(); return; }
      out("phoenix", "heartbeat", {});
    }, 20000);
    open();
    return {
      code, up: () => joined, say: (word, payload = {}) => joined && out(channel, "broadcast", { type: "broadcast", event: word, payload }),
      behind: () => (ws ? ws.bufferedAmount : 0), // bytes still waiting to go out
      check: () => joined ? Date.now() - lastHeard < 45000 : Date.now() - lastHeard < 90000, // false: it died while the PC slept, so start afresh
      close: () => { shut = true; joined = false; clearInterval(beat); clearTimeout(retry); if (ws) ws.close(); },
    };
  };
  return { link, newCode, tidy, put, putOpen, read, get, take, drop, locker, ASK: "remote-ask", STATUS: "remote-status", ALIVE: "remote-alive", WATCH: "remote-watch", MAIL_ASK: "remote-mail-ask", MAIL: "remote-mail" };
})();
