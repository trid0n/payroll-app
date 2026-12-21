/* Looks up two official pages once a day and leaves what they say in payroll_config, row
   "official", for the timesheet app to take in: Victoria's public holidays, and the
   casual pay rates in Fair Work's guide to the SCHADS award. It is all public, so unlike
   the phone's messages it isn't locked. The app decides what to do with it. A page that
   doesn't read as expected is reported and the last good answer kept, never guessed at. */
globalThis.sbOfficial = (() => {
  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const pad = (n) => String(n).padStart(2, "0");
  const plain = (s) => s.replace(/<[^>]+>/g, "").replace(/&nbsp;|&#160;/g, " ").replace(/&#0?39;|&rsquo;|&#8217;/g, "'").replace(/&amp;/g, "&").replace(/[ \t\r]+/g, " ").trim();

  /* ---- holidays ---- */
  const holidayUrl = (year) => `https://business.vic.gov.au/business-information/public-holidays/victorian-public-holidays-${year}`;
  const readHolidays = (html, year) => {
    const dates = [], pending = [];
    let rows = 0;
    for (const [, row] of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1].replace(/<sup[\s\S]*?<\/sup>/gi, "").replace(/<br[^>]*>|<\/p>/gi, "\n"));
      if (cells.length < 2) continue;
      const name = plain(cells[0]).replace(/\d+$/, "").trim(), when = plain(cells[1]);
      if (!name) continue;
      rows++;
      const found = [...when.matchAll(new RegExp(`(${DAYS.join("|")})\\s+(\\d{1,2})\\s+(${MONTHS.join("|")})`, "gi"))];
      if (!found.length) pending.push(name);
      found.forEach(([, dow, d, m], i) => {
        const month = MONTHS.indexOf(m.toLowerCase());
        // The page names the weekday too, so a misread date or year shows itself.
        if (new Date(Date.UTC(year, month, +d)).getUTCDay() !== DAYS.indexOf(dow.toLowerCase())) throw new Error(`${name} doesn't fall on a ${dow} in ${year}`);
        dates.push({ date: `${year}-${pad(month + 1)}-${pad(+d)}`, name: i ? `${name} (additional)` : name, quote: [name, when], mark: found[i][0] });
      });
    }
    if (rows < 11 || dates.length < 10 || !dates.some((h) => h.date === `${year}-12-25`)) throw new Error(`the ${year} holiday table didn't read properly`);
    // The page's own heading and column names, for the app to show where a date came from.
    const title = plain(/<h2[^>]*>((?:(?!<\/h2>)[\s\S])*public holidays in victoria[\s\S]*?)<\/h2>/i.exec(html)?.[1] || "") || `Victorian public holidays ${year}`;
    const heads = [...html.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].slice(0, 2).map((h) => plain(h[1]));
    return { title, heads, dates: dates.sort((a, b) => a.date.localeCompare(b.date)), pending };
  };

  /* ---- pay guide: a Word file, which is a zip with the text in word/document.xml ---- */
  const guideUrl = (month) => `https://calculate.fairwork.gov.au/payguides/pact/MA000100/${month.replace("-", "")}01`;
  const unzip = async (buf, name) => {
    const v = new DataView(buf), u16 = (p) => v.getUint16(p, true), u32 = (p) => v.getUint32(p, true);
    let end = buf.byteLength - 22;
    while (end >= 0 && u32(end) !== 0x06054b50) end--;
    if (end < 0) throw new Error("the pay guide isn't a Word file");
    for (let i = 0, p = u32(end + 16); i < u16(end + 10); i++) {
      const nameLen = u16(p + 28);
      if (new TextDecoder().decode(new Uint8Array(buf, p + 46, nameLen)) === name) {
        const at = u32(p + 42), data = new Uint8Array(buf, at + 30 + u16(at + 26) + u16(at + 28), u32(p + 20));
        if (u16(p + 10) === 0) return new TextDecoder().decode(data);
        return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
      }
      p += 46 + nameLen + u16(p + 30) + u16(p + 32);
    }
    throw new Error("the pay guide has no text in it");
  };
  const toLines = (xml) => xml
    .replace(/<w:tc[ >][\s\S]*?<\/w:tc>/g, (cell) => `${plain(cell.replace(/<\/w:p>|<w:tab\/>|<w:br\/>/g, " "))}\t`)
    .replace(/<\/w:p>|<\/w:tr>/g, "\n").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").split("\n").map((l) => l.trim()).filter(Boolean);
  const isoOf = (text) => {
    const m = /(\d{1,2}) ([a-z]+) (\d{4})/i.exec(text), month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
    return month < 0 ? null : `${m[3]}-${pad(month + 1)}-${pad(+m[1])}`;
  };
  const FIELDS = {
    "hourly pay rate": "hourly", "afternoon shift": "afternoon", "night shift": "night", saturday: "saturday", sunday: "sunday", "public holiday": "publicHoliday",
    "overtime - monday to saturday - first 2 hours": "otTier1", "overtime - monday to saturday - after 2 hours": "otTier2",
  };
  const readGuide = (xml) => {
    const lines = toLines(xml), levels = {};
    const from = isoOf(/starting on or after (.*)/i.exec(lines.join("\n"))?.[1] || "");
    const start = lines.findIndex((l) => /^social and community services employee - casual$/i.test(l));
    if (!from || start < 0) throw new Error("the pay guide is laid out differently now");
    // The tables word for word as well, for the app to show where a figure came from. Only the
    // columns it uses: the rest are about remote work, and `cut` says some were left out.
    const tables = [];
    let heads = [], name = "", table = null;
    for (const line of lines.slice(start + 1)) {
      if (/ employee - /i.test(line) && !line.includes("\t")) break; // the next kind of employee
      const cells = line.split("\t");
      if (/^table \d+ of \d+$/i.test(line)) name = line;
      if (/^classification$/i.test(cells[0])) {
        heads = cells.map((c) => FIELDS[c.toLowerCase()]);
        const keep = cells.map((_, i) => i).filter((i) => !i || heads[i]);
        table = { title: lines[start], name, keep, heads: keep.map((i) => cells[i]), fields: keep.map((i) => heads[i] || null), cut: keep.length < cells.length, rows: {} };
        if (keep.length > 1) tables.push(table);
      }
      const m = /^level (\d+) - pay point (\d+)$/i.exec(cells[0]);
      if (m && table) table.rows[`${m[1]}.${m[2]}`] = table.keep.map((i) => cells[i] || "");
      if (m) heads.forEach((f, i) => { if (f) (levels[`${m[1]}.${m[2]}`] ||= {})[f] = Number((cells[i] || "").replace(/[$,]/g, "")); });
    }
    const all = Object.values(levels);
    if (all.length < 8 || !all.every((r) => Object.values(FIELDS).every((f) => r[f] > 10 && r[f] < 500) && r.hourly < r.saturday && r.saturday < r.sunday && r.sunday < r.publicHoliday)) throw new Error("the pay guide's rates didn't read properly");
    const money = (re) => Number(re.exec(lines.join("\n"))?.[1]) || null;
    const km = [...lines.join("\n").matchAll(/^Vehicle allowance(?: - (from [^\t]*))?\t\$([\d.]+) per km/gim)].map((m) => ({ from: isoOf(m[1] || "") || from, rate: Number(m[2]), quote: m[0].split("\t") }));
    const quote = (start) => lines.find((l) => l.toLowerCase().startsWith(`${start}\t`))?.split("\t") || null;
    return { from, levels, tables: tables.map(({ keep, ...t }) => t),
      quotes: { break1: quote("broken shift allowance - 1 unpaid break"), break2: quote("broken shift allowance - 2 unpaid breaks"), sleepover: quote("sleepover allowance") }, km: km.sort((a, b) => a.from.localeCompare(b.from)),
      break1: money(/^Broken shift allowance - 1 unpaid break\t\$([\d.]+)/im), break2: money(/^Broken shift allowance - 2 unpaid breaks\t\$([\d.]+)/im),
      sleepover: money(/^Sleepover allowance\t\$([\d.]+)/im) };
  };

  /* ---- the daily look ---- */
  const page = async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(30000), credentials: "omit" });
    if (!res.ok) throw new Error(`${new URL(url).host} said ${res.status}`);
    return res;
  };
  const monthsFrom = (first, count) => {
    const [y, m] = first.split("-").map(Number);
    return Array.from({ length: count }, (_, i) => { const n = y * 12 + m - 1 + i; return `${Math.floor(n / 12)}-${pad(n % 12 + 1)}`; });
  };
  // Rates start on the 1st of a month, and each has its own address. One that isn't out yet
  // comes back empty. So: the newest already known, in case it was corrected, and all after it.
  const guides = async (known, now) => {
    const ahead = now.getFullYear() * 12 + now.getMonth() + 4;
    const first = known.length ? known[known.length - 1].from.slice(0, 7) : `${now.getFullYear() - 1}-${pad(now.getMonth() + 1)}`;
    const [y, m] = first.split("-").map(Number);
    const out = new Map(known.map((g) => [g.from, g]));
    for (const month of monthsFrom(first, Math.max(1, ahead - (y * 12 + m - 1)))) {
      const buf = await (await page(guideUrl(month))).arrayBuffer();
      if (buf.byteLength < 1000) continue;
      const g = readGuide(await unzip(buf, "word/document.xml"));
      out.set(g.from, g);
    }
    if (!out.size) throw new Error("no pay guide was found");
    return [...out.values()].sort((a, b) => a.from.localeCompare(b.from)).slice(-3);
  };
  const look = async (old, now = new Date()) => {
    const next = { holidays: {}, rates: old?.rates || [], problems: [], checkedAt: Date.now() };
    for (const year of [now.getFullYear(), now.getFullYear() + 1]) {
      try { next.holidays[year] = readHolidays(await (await page(holidayUrl(year))).text(), year); }
      catch (e) { if (old?.holidays?.[year]) next.holidays[year] = old.holidays[year]; next.problems.push(`Public holidays ${year}: ${e.message}`); }
    }
    try { next.rates = await guides(next.rates, now); } catch (e) { next.problems.push(`Pay rates: ${e.message}`); }
    return next;
  };
  return { look, readHolidays, readGuide, unzip };
})();
