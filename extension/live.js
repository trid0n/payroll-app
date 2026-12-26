/* An unseen page with two jobs, as Chrome allows an extension only one. background.js opens
   it when either is needed.

   First, it holds the timesheet app during a run, so no tab has to be open for it. It is
   the same live page a tab would load. Chrome can't send messages into it directly, so
   they are passed on from here to bridge.js inside it. */
(() => {
  const APP = "https://payroll-app-trid0n1.vercel.app/";
  let app = null;
  const close = () => { if (app) app.remove(); app = null; };
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.tab || sender.url?.startsWith(APP)) return;
    if (msg.type === "app-open") { close(); app = document.createElement("iframe"); app.src = APP; document.body.append(app); reply(true); }
    if (msg.type === "app-close") { close(); reply(true); }
    if (msg.type === "app-msg") { app?.contentWindow.postMessage({ source: "sb-hidden", msg: msg.msg }, new URL(APP).origin); reply(!!app); }
  });
})();

/* Second, the sending end of Watch live, only while a phone is watching, as the
   extension's background can't draw or make video itself. It is handed pictures of
   Payroller's tab and sends them on as video, locked with the pairing code, over a line
   through Supabase. Nothing is kept. Not a video call straight to the phone, as this was at
   first: mobile networks don't let one through without a paid relay in the middle. */
(() => {
  const W = 1920, H = 1080, GAP_MS = 38, AGAIN_MS = 250, GONE_MS = 15000;
  const PIECE = 90000; // bytes. Supabase takes 256KB a message, and locking adds a third
  const CODECS = [{ codec: "avc1.640028", avc: { format: "annexb" } }, { codec: "avc1.42e028", avc: { format: "annexb" } }, { codec: "vp8" }]; // the phone goes by the place in this list
  const canvas = new OffscreenCanvas(W, H), ctx = canvas.getContext("2d");
  let on = null, timer = null;

  const clear = (text) => {
    ctx.fillStyle = "#0E131D"; ctx.fillRect(0, 0, W, H);
    if (!text) return;
    ctx.fillStyle = "#A6B4C7"; ctx.font = "44px sans-serif"; ctx.textAlign = "center";
    ctx.fillText(text, W / 2, H / 2);
  };
  // Sent again while nothing changes, or a still page would stay as blurry as its first picture.
  const push = () => {
    clearTimeout(timer);
    if (!on) return;
    const now = performance.now(), early = GAP_MS - (now - on.sentAt);
    timer = setTimeout(push, early > 0 ? early : AGAIN_MS);
    // A slow connection gets fewer pictures, not ever later ones.
    if (early > 0 || !on.line.up() || on.enc.encodeQueueSize > 1 || on.line.behind() > 300000) return;
    on.sentAt = now;
    const frame = new VideoFrame(canvas, { timestamp: Math.round(now * 1000) });
    on.enc.encode(frame, { keyFrame: on.key });
    on.key = false;
    frame.close();
  };
  const show = async (data) => {
    if (!data) { clear("Hidden on sign-in pages"); return push(); }
    const pic = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${data}`)).blob());
    const k = Math.min(W / pic.width, H / pic.height), w = pic.width * k, h = pic.height * k;
    clear(); ctx.drawImage(pic, (W - w) / 2, (H - h) / 2, w, h); pic.close();
    push();
  };

  const stop = () => {
    clearTimeout(timer);
    const old = on;
    on = null;
    if (!old) return;
    clearInterval(old.check);
    old.line.close();
    if (old.enc.state !== "closed") old.enc.close();
  };
  const start = async (code) => {
    stop();
    const box = await sbRemote.locker(code);
    const size = { width: W, height: H, bitrate: 5000000, framerate: 25, latencyMode: "realtime" };
    let which = 0;
    while (which < CODECS.length && !(await VideoEncoder.isConfigSupported({ ...CODECS[which], ...size }).catch(() => ({}))).supported) which++;
    if (which === CODECS.length) return false;
    const mine = { key: true, sentAt: 0, heardAt: Date.now() };
    const gone = () => { if (on === mine) { stop(); chrome.runtime.sendMessage({ type: "live-gone" }).catch(() => {}); } };
    let n = 0, queue = Promise.resolve();
    const send = async (no, key, data) => {
      const of = Math.ceil(data.length / PIECE);
      for (let part = 0; part < of; part++) {
        const piece = data.subarray(part * PIECE, (part + 1) * PIECE), out = new Uint8Array(8 + piece.length);
        new DataView(out.buffer).setUint32(0, no);
        out.set([key ? 1 : 0, part, of, which], 4); out.set(piece, 8);
        const locked = await box.lock(out);
        if (on === mine) mine.line.say("v", locked);
      }
    };
    mine.enc = new VideoEncoder({
      output: (chunk) => {
        const data = new Uint8Array(chunk.byteLength), no = n++;
        chunk.copyTo(data);
        queue = queue.then(() => send(no, chunk.type === "key", data)).catch(() => {});
      },
      error: gone,
    });
    mine.enc.configure({ ...CODECS[which], ...size });
    mine.line = sbRemote.link(code, (word, p) => {
      if (on !== mine || word !== "here") return;
      mine.heardAt = Date.now();
      if (p?.key) mine.key = true;
      push();
    }, "video");
    // The phone says it is there every 3 seconds, so silence means it has stopped watching.
    mine.check = setInterval(() => { if (Date.now() - mine.heardAt > GONE_MS) gone(); }, 3000);
    on = mine;
    clear("Waiting for Payroller…"); push();
    return true;
  };

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.tab) return undefined;
    if (msg.type === "live-start") { start(msg.code).then(reply, () => { stop(); reply(false); }); return true; }
    if (msg.type === "live-frame") show(msg.data).catch(() => {});
    if (msg.type === "live-stop") stop();
    return undefined;
  });
})();
