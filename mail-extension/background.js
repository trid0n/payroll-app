importScripts("remote.js");

/* For the Chrome profile whose Gmail gets Payroller's sign-in codes, as the main extension
   can't see into another profile. It looks only when a pay run asks, takes only the six
   digits out of a Payroller subject line, and hands them over locked. It sends, opens and
   changes no email. Its pairing code is its own, so it can't start a pay run. */
const SUBJECT = /^Payroller 2 Factor Authentication \(2FA\) (\d{6})$/;
const ASK_MS = 60 * 1000, LOOK_MS = 80 * 1000;
const getCode = async () => (await chrome.storage.local.get("code")).code || null;

// Gmail's own list of unread mail. The number is which signed-in account it is.
const inbox = async (n) => {
  try {
    const res = await fetch(`https://mail.google.com/mail/u/${n}/feed/atom`, { credentials: "include", cache: "no-store", signal: AbortSignal.timeout(8000) });
    const text = res.ok ? await res.text() : "";
    if (!/<feed[\s>]/.test(text)) return null;
    const tag = (xml, name) => (new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml) || [])[1]?.trim() || "";
    return {
      owner: (/ for (\S+@\S+)/.exec(tag(text, "title")) || [])[1] || "",
      mail: text.split("<entry>").slice(1).map((e) => ({ id: tag(e, "id"), from: tag(e, "name"), at: Date.parse(tag(e, "issued")), code: (SUBJECT.exec(tag(e, "title")) || [])[1] })),
    };
  } catch (e) { return null; }
};
const inboxes = async () => {
  const seen = new Set();
  return (await Promise.all([0, 1, 2].map(inbox))).filter((b) => b && !seen.has(b.owner) && seen.add(b.owner));
};

let line = null, looking = null;
const look = async () => {
  const code = await getCode();
  const ask = code && await sbRemote.take(code, sbRemote.MAIL_ASK);
  if (!ask || Math.abs(Date.now() - ask.at) > ASK_MS) return;
  const mine = looking = { id: ask.id };
  line?.say("ok");
  for (const end = Date.now() + LOOK_MS; looking === mine && Date.now() < end;) {
    const boxes = await inboxes();
    if (looking !== mine) return;
    if (!boxes.length) { line?.say("none"); break; } // Gmail is signed out: the phone asks instead
    // One already handed over didn't work, or belongs to an earlier sign-in.
    const { used = [] } = await chrome.storage.session.get("used");
    const [found] = boxes.flatMap((b) => b.mail).filter((m) => m.code && m.from === "Payroller" && m.at >= ask.since && !used.includes(m.id)).sort((a, b) => b.at - a.at);
    if (found) {
      await chrome.storage.session.set({ used: [...used, found.id].slice(-20) });
      await sbRemote.put(code, sbRemote.MAIL, { for: ask.id, code: found.code });
      line?.say("mail");
      break;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  if (looking === mine) looking = null;
};
const holdLine = async () => {
  const code = await getCode();
  if (line && (line.code !== code || !line.check())) { line.close(); line = null; }
  if (line || !code) return;
  const mine = line = sbRemote.link(code, (word) => {
    if (word === "ping") mine.say("pong");
    if (word === "ask") look().catch(() => {});
    if (word === "stop") looking = null;
  });
};
holdLine();
chrome.alarms.get("line").then((a) => a || chrome.alarms.create("line", { periodInMinutes: 0.5 }));
chrome.alarms.onAlarm.addListener(() => { holdLine(); });
// Having these makes Chrome start this along with Windows, with no window of the profile open.
chrome.runtime.onStartup.addListener(() => {});
chrome.runtime.onInstalled.addListener(({ reason }) => { if (reason === "install") chrome.runtime.openOptionsPage(); });
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    if (msg.type === "set") { await chrome.storage.local.set({ code: sbRemote.tidy(msg.code) }); await holdLine(); }
    if (msg.type === "off") { looking = null; await chrome.storage.local.remove("code"); await holdLine(); }
    return { on: !!(await getCode()), owners: (await inboxes()).map((b) => b.owner || "this account") };
  })().then(reply, () => reply(null));
  return true;
});
