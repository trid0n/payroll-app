/* Runs on Payroller's sign-in site, auth.bookipi.com, and only does something in the tab of
   a run. When the page wants the 6-digit code, it asks background.js, which gets it from the
   email or the phone, and puts in what came back; the page checks it by itself once all six are there.

   The password page here has a bot check, so a person does that one. All this does there is ask for
   the page to be shown bigger, so Log in can be hit from a phone over remote desktop (Liam). It never
   reads the password, and presses no button on any page. */
(async () => {
  const PAGES = { "/mfa/email": "the 6-digit code it emailed you", "/mfa/auth": "the 6-digit code from your authenticator app" };
  const ask = (msg) => chrome.runtime.sendMessage(msg);
  const note = (text) => ask({ type: "run-note", text });
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (test, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await pause(150)) { const v = test(); if (v) return v; }
    return null;
  };
  const wanted = () => PAGES[location.pathname.replace(/\/$/, "")];
  const boxes = () => wanted() ? [...document.querySelectorAll('input[aria-label^="Verification code digit"]')] : [];
  const ready = () => boxes().length === 6 && boxes().every((b) => !b.disabled);

  const run = await ask({ type: "run-mine" });
  if (!run) return;
  /* In front and bigger while Log in is on screen, back to normal once it has gone. 540 by 390 is the least room
     the form needs before its password box is cut off. */
  const zoomed = async () => {
    for (let was = 0; ; await pause(300)) {
      const button = [...document.querySelectorAll('[data-testid="login-button"]')].find((b) => b.offsetWidth);
      const size = button ? innerWidth * innerHeight * devicePixelRatio ** 2 : 0; // of the window itself, so zooming doesn't change it
      if (!size === !was && Math.abs(size - was) <= was * 0.1) continue;
      const first = !was;
      was = size;
      if (run.remote) await ask({ type: "run-zoom", first, fit: button ? Math.min(innerWidth / 540, innerHeight / 390) : 0 });
      if (!button) { if (wanted()) inNow("Password accepted. Getting the code…"); continue; }
      if (!run.remote) { note("Payroller needs its password. Sign in to it, and this carries on by itself."); continue; }
      note("Payroller needs its password. Sign in on the PC, through remote desktop if you're away. If it wants a code after that, you can send it from here.");
      await pause(300);
      button.scrollIntoView({ block: "center", inline: "center" });
    }
  };
  // Told at once that a person has done their part, or the phone goes on asking until Payroller has loaded.
  const inNow = (text) => ask({ type: "run-in", text });
  zoomed().catch(() => {});
  window.addEventListener("pagehide", () => { inNow("Waiting for Payroller to open…").catch(() => {}); });
  let answer = null;
  chrome.runtime.onMessage.addListener((m) => { if (m.type === "answer" && m.id === answer?.id) answer.done(String(m.value)); });

  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  for (let tries = 0; await until(ready, 30 * 60 * 1000);) {
    if (++tries > 3) return note("Three codes didn't work. Sign in to Payroller on the PC, and it carries on.");
    const id = `code-${Date.now()}`;
    const code = await new Promise((done) => {
      answer = { id, done };
      ask({ type: "run-ask", question: { id, kind: "code", mail: location.pathname.startsWith("/mfa/email"), text: tries === 1 ? `Payroller wants ${wanted()}.` : `That code didn't work. Payroller wants ${wanted()}.` } });
      until(() => !boxes().length, 30 * 60 * 1000).then(() => done(null)); // typed in at the PC instead
    });
    answer = null;
    if (!code) { await ask({ type: "run-answered" }); continue; }
    if (!ready()) return note("That code ran out. Sign in to Payroller on the PC, and it carries on.");
    // The first box takes all six and spreads them out, as it does for a phone's own autofill.
    setValue.call(boxes()[0], code);
    boxes()[0].dispatchEvent(new Event("input", { bubbles: true }));
    await until(() => !ready(), 2000);
    // Accepted, the page moves on. Refused, the boxes open again, or stay shut if it wants a new code.
    const end = await until(() => !boxes().length ? "in" : ready() ? "wrong" : /new code/i.test(document.querySelector('[data-testid="resend-code-button"]')?.textContent || "") ? "dead" : null, 20000);
    if (end === "in") return;
    if (end !== "wrong") return note("Payroller didn't take that code. Sign in to Payroller on the PC, and it carries on.");
  }
})();
