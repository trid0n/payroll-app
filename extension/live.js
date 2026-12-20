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
   extension's background can't hold a video call itself. It is handed pictures of
   Payroller's tab and sends them to the phone as video. Nothing is kept. */
(() => {
  const W = 1280, H = 800, AGAIN_MS = 500, CONNECT_MS = 30000;
  const canvas = new OffscreenCanvas(W, H), ctx = canvas.getContext("2d");
  let pc = null, writer = null, timer = null;

  const clear = (text) => {
    ctx.fillStyle = "#0E131D"; ctx.fillRect(0, 0, W, H);
    if (!text) return;
    ctx.fillStyle = "#A6B4C7"; ctx.font = "32px sans-serif"; ctx.textAlign = "center";
    ctx.fillText(text, W / 2, H / 2);
  };
  // Sent again while nothing changes, or a still page would stay as blurry as its first picture.
  const push = () => {
    clearTimeout(timer);
    if (!writer) return;
    const frame = new VideoFrame(canvas, { timestamp: Math.round(performance.now() * 1000) });
    writer.write(frame).catch(() => frame.close());
    timer = setTimeout(push, AGAIN_MS);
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
    const old = pc;
    pc = writer = null;
    if (old) old.close();
  };
  const answer = async (sdp) => {
    stop();
    const mine = pc = new RTCPeerConnection({ iceServers: sbRemote.ICE });
    const gone = () => { if (pc === mine) { stop(); chrome.runtime.sendMessage({ type: "live-gone" }).catch(() => {}); } };
    // The phone's channel shuts the moment it stops watching; the connection itself takes a while to notice.
    mine.ondatachannel = (ev) => { ev.channel.onclose = gone; };
    mine.onconnectionstatechange = () => { if (mine.connectionState === "failed" || mine.connectionState === "closed") gone(); };
    setTimeout(() => { if (mine.connectionState !== "connected") gone(); }, CONNECT_MS);
    // Not canvas.captureStream, which sends nothing from a page that is never drawn.
    const track = new MediaStreamTrackGenerator({ kind: "video" });
    track.contentHint = "detail";
    writer = track.writable.getWriter();
    await mine.setRemoteDescription({ type: "offer", sdp });
    mine.addTrack(track);
    await mine.setLocalDescription(await mine.createAnswer());
    await sbRemote.gathered(mine);
    clear("Waiting for Payroller…"); push();
    return mine.localDescription.sdp;
  };

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.tab) return undefined;
    if (msg.type === "live-offer") { answer(msg.sdp).then(reply, () => { stop(); reply(null); }); return true; }
    if (msg.type === "live-frame") show(msg.data).catch(() => {});
    if (msg.type === "live-stop") stop();
    return undefined;
  });
})();
