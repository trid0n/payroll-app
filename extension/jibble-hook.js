/* Runs inside Jibble's own page. When the page asks Jibble to prepare an export,
   Jibble answers with the export's id, which is also the file's address. This only
   listens for that answer and passes it to jibble.js; it changes nothing. */
(() => {
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    if (/\/TimesheetReportStartExport\b/.test(String(url))) {
      this.addEventListener("load", () => {
        let answer = null;
        try { answer = typeof this.response === "string" ? JSON.parse(this.response) : this.response; } catch (e) { /* reported as no id */ }
        window.postMessage({ source: "sb-jibble-hook", url: String(url), status: this.status, id: answer?.id, org: answer?.organizationId }, location.origin);
      });
    }
    return open.call(this, method, url, ...rest);
  };
})();
