const $ = (id) => document.getElementById(id);
const send = async (msg) => {
  const s = await chrome.runtime.sendMessage(msg).catch(() => null);
  if (!s) { $("gmail").textContent = "That didn't work. Reload this page and try again."; return; }
  $("on").hidden = !s.on; $("off").hidden = s.on;
  $("gmail").textContent = s.owners.length ? `Gmail can be read for ${s.owners.join(" and ")}.` : "Gmail can't be read. Sign in to Gmail in this Chrome profile, then reload this page.";
};
$("off").onsubmit = (e) => {
  e.preventDefault();
  const code = $("code").value;
  if (code.replace(/[^a-z0-9]/gi, "").length !== 20) { $("gmail").textContent = "That code isn't right. It has 20 letters and numbers."; return; }
  $("code").value = "";
  send({ type: "set", code });
};
$("stop").onclick = () => send({ type: "off" });
send({ type: "get" });
