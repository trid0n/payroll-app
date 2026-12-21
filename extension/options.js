const $ = (id) => document.getElementById(id);
// In blocks of four, which is how it is read out and typed.
const draw = (id, code) => $(id).replaceChildren(...((code || "").match(/.{1,4}/g) || []).map((part) => Object.assign(document.createElement("span"), { textContent: part })));
for (const b of document.querySelectorAll("[data-copy]")) b.onclick = async () => {
  const code = [...$(b.dataset.copy).children].map((s) => s.textContent).join("-");
  let ok = true;
  try { await navigator.clipboard.writeText(code); } catch (e) { ok = false; }
  b.textContent = ok ? "Copied" : "Couldn't copy it"; b.classList.toggle("done", ok);
  clearTimeout(b.timer);
  b.timer = setTimeout(() => { b.textContent = "Copy code"; b.classList.remove("done"); }, 1800);
};
const show = ({ code, error } = {}) => {
  $("on").hidden = !code; $("off").hidden = !!code;
  draw("code", code);
  $("msg").textContent = error || "";
};
const send = async (type) => show(await chrome.runtime.sendMessage({ type }) || { error: "That didn't work. Try again." });
$("make").onclick = $("again").onclick = () => send("pair-new");
$("stop").onclick = () => send("pair-off");
send("pair-get");

// The same, for the extension that fetches sign-in codes.
const check = async () => {
  $("mailthere").textContent = "Checking the other profile…";
  const r = await chrome.runtime.sendMessage({ type: "pair-mail-check" });
  $("mailthere").textContent = r?.there ? "Connected." : "The other profile isn't answering yet.";
};
const sendMail = async (type) => {
  const { code } = await chrome.runtime.sendMessage({ type }) || {};
  $("mailon").hidden = !code; $("mailoff").hidden = !!code;
  draw("mailcode", code);
  if (code) check();
};
$("mailmake").onclick = () => sendMail("pair-mail-new");
$("mailstop").onclick = () => sendMail("pair-mail-off");
$("mailcheck").onclick = check;
sendMail("pair-mail-get");
