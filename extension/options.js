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
