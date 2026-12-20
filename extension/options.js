const $ = (id) => document.getElementById(id);
const show = ({ code, error } = {}) => {
  $("on").hidden = !code; $("off").hidden = !!code;
  $("code").textContent = (code || "").replace(/(.{4})(?=.)/g, "$1-");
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
  $("mailcode").textContent = (code || "").replace(/(.{4})(?=.)/g, "$1-");
  if (code) check();
};
$("mailmake").onclick = () => sendMail("pair-mail-new");
$("mailstop").onclick = () => sendMail("pair-mail-off");
$("mailcheck").onclick = check;
sendMail("pair-mail-get");
