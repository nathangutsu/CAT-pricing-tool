(function () {
  "use strict";

  const MAX_RESULTS = 150;

  const state = {
    mult: null,   // net multiplier 0-1, or null = list only
    quote: [],    // {recordId, qty, mult}
  };

  const $ = (sel) => document.querySelector(sel);
  const $all = (sel) => Array.from(document.querySelectorAll(sel));
  const fmt = (n) => (n == null || isNaN(n)) ? "—" : "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const round2 = (n) => Math.round(n * 100) / 100;
  const round4 = (n) => Math.round(n * 10000) / 10000;
  const validMult = (m) => m != null && !isNaN(m) && m > 0 && m <= 1;

  // ---------- header / meta ----------
  $("#sourceLine").innerHTML =
    `<b>${CAT_META.record_count.toLocaleString()}</b> priceable line items · tariff-inclusive list prices · cross-referenced where possible to <b>${CAT_META.source_pdf}</b> (${CAT_META.pdf_pages} pages) · generated ${CAT_META.generated}`;
  $("#pageCoveragePct").textContent = CAT_META.pdf_page_hint_coverage_pct + "%";

  // ---------- tabs ----------
  function showPanel(id) {
    $all(".tab-btn").forEach(b => b.classList.toggle("active", b.dataset.panel === id));
    $all(".panel").forEach(p => p.classList.toggle("active", p.id === id));
  }
  $all(".tab-btn").forEach(btn => btn.addEventListener("click", () => showPanel(btn.dataset.panel)));

  // ---------- global multiplier / % boxes ----------
  const multInput = $("#multInput"), pctInput = $("#pctInput"), pctHint = $("#pctHint");

  // Parses "55" or a chain like "50-10" / "50/10" / "50-10-5" into a net multiplier.
  // Returns {mult, totalPct, isChain} or null if invalid/empty.
  function parseDiscount(text) {
    const t = String(text).trim();
    if (!t) return null;
    const parts = t.split(/\s*[-\/]\s*/);
    if (!parts.every(p => /^\d*\.?\d+$/.test(p))) return null;
    const nums = parts.map(parseFloat);
    if (!nums.every(n => n >= 0 && n < 100)) return null;
    const mult = round4(nums.reduce((acc, n) => acc * (1 - n / 100), 1));
    if (!validMult(mult)) return null;
    return { mult, totalPct: round4((1 - mult) * 100), isChain: nums.length > 1 };
  }
  const hintText = (d) => d.isChain ? `= ${d.totalPct}% off total · multiplier ${d.mult}` : "";

  multInput.addEventListener("input", () => {
    const m = parseFloat(multInput.value);
    if (validMult(m)) {
      state.mult = m;
      pctInput.value = round4((1 - m) * 100);
    } else {
      state.mult = null;
      pctInput.value = "";
    }
    pctHint.textContent = "";
    applyGlobalMult();
  });
  pctInput.addEventListener("input", () => {
    const d = parseDiscount(pctInput.value);
    if (d) {
      state.mult = d.mult;
      multInput.value = d.mult;
      pctHint.textContent = hintText(d);
    } else {
      state.mult = null;
      multInput.value = "";
      pctHint.textContent = pctInput.value.trim() ? "Enter a % like 55, or a chain like 50-10" : "";
    }
    applyGlobalMult();
  });

  // the top multiplier / % off boxes drive every net price: lookup, all quote lines, calculator
  function applyGlobalMult() {
    runSearch();
    state.quote.forEach(line => { line.mult = state.mult; });
    renderQuote();
    calcMult.value = state.mult != null ? state.mult : "";
    calcPct.value = state.mult != null ? round4((1 - state.mult) * 100) : "";
    calcPctHint.textContent = "";
    updateCalcNet();
  }

  // ---------- pricing helpers ----------
  function netFor(record, mult) {
    return validMult(mult) ? round2(record.list * mult) : null;
  }

  function pageHintHTML(record) {
    if (record.pdfPages && record.pdfPages.length) {
      const label = record.pdfPages.length === 1 ? `Catalog p.${record.pdfPages[0]}` : `Catalog pp.${record.pdfPages.join(",")}`;
      return `<span class="page-hint found">${label}</span>`;
    }
    return `<span class="page-hint missing">Not located in PDF — verify</span>`;
  }

  function flagHTML(record) {
    if (!record.flag) return "";
    const label = { unverified: "⚠ Unverified price", sheet: "⚠ Source data conflict", pdf: "Added from catalog PDF", derived: "Calculated price" }[record.flag.t];
    return `<div><span class="flag-badge ${record.flag.t}" title="${escapeHTML(record.flag.note)}">${label}</span></div>` +
           `<div class="flag-note">${escapeHTML(record.flag.note)}</div>`;
  }

  // ---------- section filter ----------
  const sectionFilter = $("#sectionFilter");
  Array.from(new Set(CAT_DATA.map(r => r.section))).sort().forEach(s => {
    const opt = document.createElement("option");
    opt.value = s; opt.textContent = s;
    sectionFilter.appendChild(opt);
  });
  sectionFilter.addEventListener("change", runSearch);

  // ---------- search ----------
  const searchInput = $("#searchInput");
  searchInput.addEventListener("input", runSearch);

  // ---------- hinge base metal / model (read from the row's own block header) ----------
  const BASE_HEADER = /CH-[BC]B\d\d|(STEEL|BRASS)\s+BASE|STEEL OR BRASS|STAINLESS/i;
  const ADDON_HEADER = /ADD ON|Add to Standard|Misc\. Adds|Quick Connects/i;
  const MODELS = { // [knuckles][weight]: [steel, brass or stainless] - catalog p.29
    5: { standard: ["BB79", "BB91"], heavy: ["BB68", "BB99"] },
    3: { standard: ["CB70", "CB80"], heavy: ["CB75", "CB85"] },
  };
  const BASE_LABEL = { steel: "steel base", brass: "brass base", stainless: "stainless steel base (32D)", "steel-brass": "steel or brass base" };
  const hingeCache = new Map();

  function hingeInfo(record) {
    if (record.section !== "Power Transfer Hinges") return null;
    if (hingeCache.has(record.id)) return hingeCache.get(record.id);
    let info = null;
    for (let i = record.context.length - 1; i >= 0; i--) {
      const line = record.context[i];
      if (BASE_HEADER.test(line)) {
        const base = /STEEL OR BRASS/i.test(line) ? "steel-brass" : /STAINLESS/i.test(line) ? "stainless"
          : /BRASS\s+BASE/i.test(line) ? "brass" : "steel";
        let models = [];
        const ch = line.match(/CH-([BC]B\d\d)/i);
        const kn = line.match(/([35])\s*KNUCKLE.*?(Standard|Heavy)/i);
        if (ch) models = [ch[1].toUpperCase()];
        else if (kn) {
          const pair = MODELS[kn[1]][kn[2].toLowerCase()];
          models = base === "steel" ? [pair[0]] : base === "steel-brass" ? pair : [pair[1]];
        } else if (base === "brass" && record.context.slice(0, i).some(l => /CH-CB75/i.test(l))) {
          models = ["CB85"]; // this block's header carries no model number in the source
        }
        info = { base, models };
        break;
      }
      if (ADDON_HEADER.test(line)) break;
    }
    hingeCache.set(record.id, info);
    return info;
  }
  const hingeLabel = (h) => (h.models.length ? h.models.join(" / ") + " · " : "") + BASE_LABEL[h.base];
  function hingeHTML(record) {
    const h = hingeInfo(record);
    return h ? `<div><span class="hinge-badge ${h.base}">${hingeLabel(h)}</span></div>` : "";
  }
  // drop neighbouring blocks' base headers so they can't be mistaken for this row's
  const shownContext = (record) => hingeInfo(record) ? record.context.filter(l => !BASE_HEADER.test(l)) : record.context;
  const descWithHinge = (record) => { const h = hingeInfo(record); return h ? `${record.desc} [${hingeLabel(h)}]` : record.desc; };

  // finish code -> hinge base metals it can be (catalog p.28). 626 also allows steel (shop usage).
  const FINISH_BASES = {};
  const addFinish = (codes, bases) => codes.split(" ").forEach(c => { FINISH_BASES[c] = bases; });
  addFinish("629 630 32d", ["stainless"]);
  addFinish("632 633 637 638 639 640 641 646 651 652", ["steel", "steel-brass"]);
  addFinish("605 606 609 611 612 613 619 625", ["brass", "steel-brass"]);
  addFinish("600 626 26d 693", ["steel", "brass", "steel-brass"]);

  // the 4' lead is standard on hinges (no charge), so it shouldn't narrow a hinge search
  const STD_LEAD = /(^|\s)4\s*-?\s*(ft\.?|foot|feet|'|’)\s*lead(?=\s|$)/gi;

  const norm = (s) => String(s).toLowerCase().replace(/\brx\b/g, "rex");   // RX and REX are synonyms

  function matches(record, q) {
    if (!q) return true;
    const h = hingeInfo(record);
    if (h) q = q.replace(STD_LEAD, " ").trim() || q;   // keep it if it's the whole query
    const label = h ? h.models.map(m => `${m} ch-${m}`).join(" ") + " " + BASE_LABEL[h.base] : "";
    const hay = norm(record.part + " " + record.desc + " " + shownContext(record).join(" ") + " " + label + " " + record.section);
    const noDash = hay.replace(/-/g, "");
    const compactPart = norm(record.part).replace(/[\s-]/g, "");
    const has = (term) => {
      if (h && Object.prototype.hasOwnProperty.call(FINISH_BASES, term)) return FINISH_BASES[term].includes(h.base);
      if (hay.includes(term)) return true;
      const c = term.replace(/-/g, "");
      if (c && (noDash.includes(c) || compactPart.includes(c))) return true;
      // "lpm-1910-eu": fall back to requiring each dash-separated piece
      const pieces = term.split("-").filter(Boolean);
      return term.includes("-") && pieces.length > 0 && pieces.every(p => has(norm(p)));
    };
    return norm(q).split(/\s+/).every(has);
  }

  // order results by how well the part number matches; ties keep sheet order
  function rankByPart(list, q) {
    const compact = (s) => norm(s).replace(/[\s-]/g, "");
    const keys = new Set([compact(q)]);
    q.split(/\s+/).forEach(term => {
      const pieces = term.split("-").filter(Boolean);
      // "lpm-1910-eu" also tries "lpm1910" and "lpm"
      for (let k = pieces.length; k > 0; k--) keys.add(compact(pieces.slice(0, k).join("")));
    });
    const usable = [...keys].filter(k => k.length > 1);
    const score = (r) => {
      const part = compact(r.part);
      let best = 3;                                        // only mentioned in description/notes
      for (const k of usable) {
        if (part === k) return 0;                          // exact part number
        if (part.startsWith(k)) best = Math.min(best, 1);  // part number starts with it
        else if (part.includes(k)) best = Math.min(best, 2);
      }
      return best;
    };
    return list.map((r, i) => [score(r), i, r]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
  }

  function runSearch() {
    const q = searchInput.value.trim().toLowerCase();
    const sec = sectionFilter.value;
    let list = CAT_DATA;
    if (sec) list = list.filter(r => r.section === sec);
    if (q) list = rankByPart(list.filter(r => matches(r, q)), q);

    const meta = $("#resultsMeta");
    const results = $("#results");

    if (!q && !sec) {
      meta.textContent = `Type a part number, description, or keyword to search ${CAT_DATA.length.toLocaleString()} line items (or pick a section).`;
      results.innerHTML = "";
      return;
    }

    const total = list.length;
    const shown = list.slice(0, MAX_RESULTS);
    meta.textContent = total > MAX_RESULTS
      ? `Showing first ${MAX_RESULTS} of ${total.toLocaleString()} matches — refine your search.`
      : `${total.toLocaleString()} match${total === 1 ? "" : "es"}.`;

    results.innerHTML = shown.map(cardHTML).join("");

    $all(".add-to-quote-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = parseInt(btn.dataset.id, 10);
        const qtyInput = document.querySelector(`.qty-input[data-id="${id}"]`);
        addToQuote(id, Math.max(1, parseInt(qtyInput.value, 10) || 1));
      });
    });
  }

  // ---------- complete lock vs chassis only, shown in the title ----------
  const LOCK_SECTIONS = ["Electrified Mortise Locksets", "Electrified Cylindrical Locks", "New Products"];
  function lockType(record) {
    // lock bodies only: strikes, faceplates and switches sit under the same headers
    if (!LOCK_SECTIONS.includes(record.section) || !/^(ML|MRC|LPM|CL)/i.test(record.part)) return "";
    for (let i = record.context.length - 1; i >= 0; i--) {
      const line = record.context[i];
      if (/MODIFICATION|SWITCH|ITEM #/i.test(line)) return "";
      if (/CHASSIS ONLY/i.test(line)) return "Chassis only";
      if (/COMPLETE.*LOCK/i.test(line)) return "Complete lock";
    }
    return "";
  }
  const titleOf = (record) => { const t = lockType(record); return t ? `${record.part} ${t}` : record.part; };

  function cardHTML(r) {
    const net = netFor(r, state.mult);
    return `
    <div class="card">
      <div class="card-head">
        <span class="part-no">${escapeHTML(titleOf(r))}</span>
        <span class="section-pill">${escapeHTML(r.section)}</span>
      </div>
      <div class="card-body">
        <div class="desc">
          ${escapeHTML(r.desc || "(no description)")}
          <div class="context-line">${shownContext(r).slice(-2).map(escapeHTML).join(" › ")}</div>
          ${hingeHTML(r)}
          ${flagHTML(r)}
        </div>
        <div class="price-grid">
          <div class="price-col">
            <div class="plabel">List</div>
            <div class="pval">${fmt(r.list)}</div>
          </div>
          <div class="price-col net">
            <div class="plabel">${validMult(state.mult) ? "Net (×" + state.mult + ")" : "Net"}</div>
            <div class="pval">${net != null ? fmt(net) : "—"}</div>
          </div>
        </div>
        <div class="add-controls">
          ${pageHintHTML(r)}
          <input type="number" class="qty-input" data-id="${r.id}" value="1" min="1">
          <button class="btn small add-to-quote-btn" data-id="${r.id}">Add to Quote</button>
        </div>
      </div>
    </div>`;
  }

  function escapeHTML(s) {
    return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // ---------- quote ----------
  function addToQuote(recordId, qty) {
    state.quote.push({ recordId, qty, mult: state.mult });
    renderQuote();
    showToast("Added to quote");
    showPanel("panel-quote");
  }

  function renderQuote() {
    const body = $("#quoteBody");
    const empty = $("#quoteEmpty");
    const wrap = $("#quoteTableWrap");

    if (state.quote.length === 0) {
      empty.style.display = "block";
      wrap.style.display = "none";
      updateTotals();
      return;
    }
    empty.style.display = "none";
    wrap.style.display = "block";

    body.innerHTML = state.quote.map((line, idx) => {
      const r = CAT_DATA[line.recordId];
      const net = netFor(r, line.mult);
      const ext = net != null ? round2(net * line.qty) : null;
      const flag = r.flag ? `<div><span class="flag-badge ${r.flag.t}" title="${escapeHTML(r.flag.note)}">${ { unverified: "⚠ Unverified", sheet: "⚠ Source conflict", pdf: "From catalog PDF", derived: "Calculated" }[r.flag.t] }</span></div>` : "";
      return `<tr data-row="${idx}">
        <td>${idx + 1}</td>
        <td><input type="number" class="qb-qty" data-idx="${idx}" value="${line.qty}" min="1"></td>
        <td class="part-no">${escapeHTML(titleOf(r))}</td>
        <td>${escapeHTML(r.desc)}${hingeHTML(r)}${flag}</td>
        <td class="num">${fmt(r.list)}</td>
        <td><input type="number" class="qb-mult" data-idx="${idx}" value="${line.mult != null ? line.mult : ""}" min="0" max="1" step="0.0001" placeholder="list"></td>
        <td class="num qb-net-cell">${net != null ? fmt(net) : "—"}</td>
        <td class="num qb-ext-cell">${ext != null ? fmt(ext) : "—"}</td>
        <td><button class="btn danger small qb-remove" data-idx="${idx}">✕</button></td>
      </tr>`;
    }).join("");

    // in-place updates so typing doesn't lose focus
    $all(".qb-qty").forEach(inp => inp.addEventListener("input", (e) => {
      const idx = parseInt(e.target.dataset.idx, 10);
      state.quote[idx].qty = Math.max(1, parseInt(e.target.value, 10) || 1);
      updateRowCells(idx);
    }));
    $all(".qb-mult").forEach(inp => inp.addEventListener("input", (e) => {
      const idx = parseInt(e.target.dataset.idx, 10);
      const m = parseFloat(e.target.value);
      state.quote[idx].mult = validMult(m) ? m : null;
      updateRowCells(idx);
    }));
    $all(".qb-remove").forEach(btn => btn.addEventListener("click", (e) => {
      state.quote.splice(parseInt(e.target.dataset.idx, 10), 1);
      renderQuote();
    }));

    updateTotals();
  }

  function updateRowCells(idx) {
    const line = state.quote[idx];
    const r = CAT_DATA[line.recordId];
    const net = netFor(r, line.mult);
    const ext = net != null ? round2(net * line.qty) : null;
    const row = document.querySelector(`tr[data-row="${idx}"]`);
    if (row) {
      row.querySelector(".qb-net-cell").textContent = net != null ? fmt(net) : "—";
      row.querySelector(".qb-ext-cell").textContent = ext != null ? fmt(ext) : "—";
    }
    updateTotals();
  }

  function updateTotals() {
    let listTot = 0, netTot = 0;
    state.quote.forEach(line => {
      const r = CAT_DATA[line.recordId];
      const net = netFor(r, line.mult);
      listTot += r.list * line.qty;
      netTot += (net != null ? net : r.list) * line.qty;
    });
    $("#totListVal").textContent = fmt(listTot);
    $("#totNetVal").textContent = fmt(netTot);
  }

  $("#clearQuoteBtn").addEventListener("click", () => {
    if (state.quote.length && !confirm("Clear all quote lines?")) return;
    state.quote = [];
    renderQuote();
  });

  $("#printQuoteBtn").addEventListener("click", () => window.print());

  $("#csvQuoteBtn").addEventListener("click", () => {
    const rows = [["Qty", "Part", "Description", "List", "Multiplier", "Net Unit", "Ext. Net", "Note"]];
    state.quote.forEach(line => {
      const r = CAT_DATA[line.recordId];
      const net = netFor(r, line.mult);
      rows.push([line.qty, titleOf(r), descWithHinge(r), r.list, line.mult != null ? line.mult : "", net != null ? net : "", net != null ? round2(net * line.qty) : "", r.flag ? r.flag.note : ""]);
    });
    const csv = rows.map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(",")).join("\n");
    navigator.clipboard.writeText(csv).then(() => showToast("Quote copied as CSV"));
  });

  function emailData() {
    let listTot = 0, netTot = 0;
    const rows = state.quote.map(line => {
      const r = CAT_DATA[line.recordId];
      const net = netFor(r, line.mult);
      listTot += r.list * line.qty;
      netTot += (net != null ? net : r.list) * line.qty;
      return [String(line.qty), titleOf(r), descWithHinge(r), fmt(r.list), line.mult != null ? String(line.mult) : "—",
        net != null ? fmt(net) : "—", net != null ? fmt(net * line.qty) : "—"];
    });
    return {
      head: ["Qty", "Part", "Description", "List", "Multiplier", "Net Unit", "Ext. Net"],
      numeric: [0, 3, 4, 5, 6],
      rows,
      totals: [["List Total", fmt(listTot)], ["Net Total", fmt(netTot)]],
    };
  }

  // ---------- copy quote to email ----------
  function copyRich(html, text) {
    // the copy event works from file:// too, and carries both a table and a plain-text version
    let wrote = false;
    const onCopy = (e) => {
      e.clipboardData.setData("text/html", html);
      e.clipboardData.setData("text/plain", text);
      e.preventDefault();
      wrote = true;
    };
    document.addEventListener("copy", onCopy);
    const ok = document.execCommand("copy");
    document.removeEventListener("copy", onCopy);
    return ok && wrote;
  }

  $("#emailQuoteBtn").addEventListener("click", () => {
    if (!state.quote.length) { showToast("Nothing to copy — the quote is empty"); return; }
    const { head, rows, totals, numeric } = emailData();
    const cell = "border:1px solid #bbb;padding:5px 8px;vertical-align:top;";
    const align = (i) => numeric.includes(i) ? "text-align:right;white-space:nowrap;" : "text-align:left;";
    const html = `<table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:13px;">
<tr>${head.map((h, i) => `<th style="${cell}${align(i)}background:#eee;">${escapeHTML(h)}</th>`).join("")}</tr>
${rows.map(r => `<tr>${r.map((c, i) => `<td style="${cell}${align(i)}">${escapeHTML(c)}</td>`).join("")}</tr>`).join("\n")}
</table>
<p style="font-family:Arial,sans-serif;font-size:13px;">${totals.map(t => `${escapeHTML(t[0])}: <b>${escapeHTML(t[1])}</b>`).join("<br>")}</p>`;
    const text = rows.map(r => head.map((h, i) => `${h}: ${r[i]}`).join(" | ")).join("\n") +
      "\n\n" + totals.map(t => `${t[0]}: ${t[1]}`).join("\n");
    if (!copyRich(html, text)) { showToast("Copy failed — try Copy as CSV"); return; }
    const flagged = state.quote.filter(l => CAT_DATA[l.recordId].flag && CAT_DATA[l.recordId].flag.t !== "pdf").length;
    showToast(flagged ? `Copied. ${flagged} line(s) have price warnings that are not in the email` : "Quote copied — paste into your email");
  });

  function showToast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.add("show");
    setTimeout(() => t.classList.remove("show"), msg.length > 40 ? 4500 : 1800);
  }

  // ---------- discount calculator ----------
  const calcMult = $("#calcMult"), calcPct = $("#calcPct"), calcList = $("#calcList"), calcNet = $("#calcNet");
  function updateCalcNet() {
    const m = parseFloat(calcMult.value), l = parseFloat(calcList.value);
    calcNet.textContent = (validMult(m) && !isNaN(l)) ? fmt(round2(l * m)) : "—";
  }
  calcMult.addEventListener("input", () => {
    const m = parseFloat(calcMult.value);
    calcPct.value = validMult(m) ? round4((1 - m) * 100) : "";
    updateCalcNet();
  });
  const calcPctHint = $("#calcPctHint");
  calcPct.addEventListener("input", () => {
    const d = parseDiscount(calcPct.value);
    calcMult.value = d ? d.mult : "";
    calcPctHint.textContent = d ? hintText(d) : (calcPct.value.trim() ? "Enter a % like 55, or a chain like 50-10" : "");
    updateCalcNet();
  });
  calcList.addEventListener("input", updateCalcNet);

  renderQuote();
})();
