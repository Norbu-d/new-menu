/* Owner dashboard. No framework, no build step. Text only via textContent (dish names, notes and
 * cancellation reasons are typed by other people). Access token in memory; refresh cookie does the rest. */
(function () {
  "use strict";
  var S = { token: null, view: "today", shop: null };
  var $ = function (s) { return document.querySelector(s); };
  var all = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var app = $("#app");
  var SVGNS = "http://www.w3.org/2000/svg";

  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (k === "on") Object.keys(v).forEach(function (ev) { el.addEventListener(ev, v[ev]); });
      else if (k === "text") el.textContent = v;
      else if (k === "cls") el.className = v;
      else if (k === "value") el.value = v;
      else if (k === "checked") el.checked = !!v;
      else if (k === "style") String(v).split(";").forEach(function (d) { var i = d.indexOf(":"); if (i > 0) el.style.setProperty(d.slice(0, i).trim(), d.slice(i + 1).trim()); }); // CSSOM: allowed by the strict CSP
      else if (v !== false && v != null) el.setAttribute(k, v);
    });
    for (var i = 2; i < arguments.length; i++) { var c = arguments[i]; if (c != null) el.appendChild(typeof c === "string" ? document.createTextNode(c) : c); }
    return el;
  }
  function icon(name) { var s = document.createElementNS(SVGNS, "svg"), u = document.createElementNS(SVGNS, "use"); u.setAttribute("href", "#i-" + name); s.appendChild(u); s.setAttribute("aria-hidden", "true"); return s; }
  // A text box that wraps and grows, so everything typed stays in view. It still holds one line of text: Enter finishes it, like the plain box it replaces.
  function fit(els) { // all writes, then all reads, so a long menu is laid out only twice
    els.forEach(function (t) { t.style.height = "auto"; });
    var hs = els.map(function (t) { return t.scrollHeight + t.offsetHeight - t.clientHeight; });
    els.forEach(function (t, i) { t.style.height = hs[i] + "px"; });
  }
  // Runs when a box first shows and when its width changes (turning the phone, opening "Add a dish").
  var growWatch = window.ResizeObserver ? new ResizeObserver(function (es) {
    var due = [];
    es.forEach(function (e) { var t = e.target, w = t.offsetWidth; if (!t.isConnected) return growWatch.unobserve(t); if (w && w !== t.fitW) { t.fitW = w; due.push(t); } });
    if (due.length) fit(due);
  }) : null;
  // Keeps the whole box above the phone's keyboard and the bottom bar, as far as it fits on the screen.
  function keepSeen(t) {
    var v = window.visualViewport, top = v ? v.offsetTop : 0, end = top + (v ? v.height : window.innerHeight);
    var bar = $("#tabbar").getBoundingClientRect(), b = t.getBoundingClientRect();
    if (bar.height) end = Math.min(end, bar.top);
    var by = Math.min(b.bottom + 12 - end, b.top - top - 12);
    if (by > 0) window.scrollBy(0, by);
  }
  if (window.visualViewport) window.visualViewport.addEventListener("resize", function () { var t = document.activeElement; if (t && t.classList.contains("grow-box")) keepSeen(t); }); // the keyboard opened
  function growBox(attrs) {
    var t = h("textarea", attrs); t.rows = 1; t.classList.add("grow-box"); t.setAttribute("enterkeyhint", "done");
    t.addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); t.blur(); } });
    t.addEventListener("input", function () {
      if (/[\r\n]/.test(t.value)) { var at = t.selectionStart; t.value = t.value.replace(/[\r\n]/g, " "); t.setSelectionRange(at, at); } // pasted line breaks
      fit([t]); keepSeen(t);
    });
    t.addEventListener("focus", function () { keepSeen(t); });
    if (growWatch) growWatch.observe(t); else setTimeout(function () { fit([t]); });
    return t;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function toast(m) { var t = $("#toast"); t.textContent = m; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { t.hidden = true; }, 3500); }
  // In-app confirm (the browser's confirm() box says "localhost says" and cannot be styled).
  function ask(title, text, yes, onYes) {
    var d = h("dialog", { cls: "dlg" });
    function shut() { d.close(); d.remove(); }
    d.appendChild(h("h3", { text: title }));
    if (text) d.appendChild(h("p", { cls: "muted", text: text }));
    d.appendChild(h("div", { cls: "dlg-acts" },
      h("button", { type: "button", cls: "btn alt", text: "Keep it", on: { click: shut } }),
      h("button", { type: "button", cls: "btn", text: yes, on: { click: function () { shut(); onYes(); } } })));
    d.addEventListener("cancel", function () { d.remove(); });
    document.body.appendChild(d); d.showModal();
  }
  function nu(v) { var n = Number(v); return "Nu " + n.toLocaleString("en-IN", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }); }
  function time(iso) { return new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Thimphu", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }); }
  function shortDate(d) { return new Date(d + "T00:00:00+06:00").toLocaleDateString("en-GB", { timeZone: "Asia/Thimphu", day: "numeric", month: "short" }); }
  function monthName(m) { return new Date(m + "-01T00:00:00+06:00").toLocaleDateString("en-GB", { timeZone: "Asia/Thimphu", month: "long", year: "numeric" }); }
  function longDate(d) { return new Date(d + "T00:00:00+06:00").toLocaleDateString("en-GB", { timeZone: "Asia/Thimphu", weekday: "long", day: "numeric", month: "long" }); }
  function errMsg(r, d) { return (r.body && r.body.error && r.body.error.message) || d; }
  function table(head, rows, empty, cls) {
    if (!rows.length) return h("p", { cls: "muted", text: empty || "Nothing here yet." });
    var t = h("table"), tr = h("tr");
    head.forEach(function (c) { tr.appendChild(h("th", { cls: /^#|Nu|qty|rate|Orders|Value|Qty|Count|Accepted|Served|Cancelled/i.test(c) ? "n" : "", text: c })); });
    t.appendChild(h("thead", null, tr));
    var tb = h("tbody");
    rows.forEach(function (r) { var row = h("tr"); r.forEach(function (c) { row.appendChild(c && c.nodeType ? h("td", null, c) : h("td", { cls: typeof c === "number" || /^(Nu |-?\d+(\.\d+)?%?$)/.test(String(c)) ? "n" : "", text: c == null ? "" : String(c) })); }); tb.appendChild(row); });
    t.appendChild(tb);
    return h("div", { cls: "tw" + (cls ? " " + cls : "") }, t);
  }
  function card() { var c = h("section", { cls: "card" }); for (var i = 0; i < arguments.length; i++) if (arguments[i] != null) c.appendChild(typeof arguments[i] === "string" ? document.createTextNode(arguments[i]) : arguments[i]); return c; }
  function cardHead(title, sub, right) { return h("div", { cls: "card-h" }, h("div", null, h("h2", { text: title }), sub ? h("p", { cls: "muted", text: sub, style: "margin:2px 0 0" }) : null), right || null); }
  // ". mBoB Nu 1,200, DK Bank Nu 450": which bank statement to check for how much.
  function appSplit(apps) {
    if (!apps || !apps.length || (apps.length === 1 && !apps[0].app)) return "";
    return ". " + apps.map(function (a) { return a.label + " " + nu(a.total); }).join(", ");
  }
  function stat(ic, tone, label, value, foot, valCls) {
    return h("div", { cls: "stat" }, h("span", { cls: "chip " + tone }, icon(ic)), h("span", { cls: "lbl", text: label }), h("span", { cls: "val " + (valCls || ""), text: value }), foot ? h("span", { cls: "foot", text: foot }) : null);
  }

  // ---------- API ----------
  function req(method, url, body, raw) {
    var headers = {}; if (body !== undefined) headers["content-type"] = "application/json";
    if (S.token) headers.authorization = "Bearer " + S.token;
    return fetch(url, { method: method, headers: headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: "same-origin" }).then(function (r) {
      if (raw) return r;
      return r.text().then(function (t) { var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {} return { ok: r.ok, status: r.status, body: j }; });
    });
  }
  function refresh() { var t = S.token; S.token = null; return req("POST", "/auth/refresh").then(function (r) { if (r.ok && r.body.role === "owner") { S.token = r.body.access_token; return true; } S.token = t; return false; }); }
  function api(method, url, body, raw) {
    return req(method, url, body, raw).then(function (r) {
      if (r.status === 403 && r.body && r.body.error && r.body.error.code === "UPGRADE_REQUIRED") { upgradePanel(r.body.error.message); throw new Error("upgrade"); }
      if (r.status === 403 && r.body && r.body.error && r.body.error.code === "SHOP_SUSPENDED") { login(r.body.error.message); throw new Error("auth"); }
      if (r.status !== 401) return r;
      return refresh().then(function (ok) { if (!ok) { login("Your session ended. Please sign in again."); throw new Error("auth"); } return req(method, url, body, raw); });
    });
  }
  // A page's own data. On a slow connection the owner may have opened another page before it arrives:
  // then it is dropped, so it never draws over the page they are on now.
  function load(v, url) {
    return api("GET", url).then(function (r) { return S.view === v ? r : new Promise(function () {}); });
  }
  function openBlob(url) {
    var w = window.open("", "_blank");
    api("GET", url, undefined, true).then(function (r) { if (!r.ok) throw new Error(); return r.blob(); })
      .then(function (b) { var u = URL.createObjectURL(b); if (w) w.location = u; else location.href = u; })
      .catch(function () { if (w) w.close(); toast("Could not open it. Try again."); });
  }

  // ---------- login ----------
  function login(msg) {
    S.token = null; $("#shell").hidden = true; $("#login").hidden = false;
    $("#l-err").textContent = msg || ""; $("#l-pw").value = "";
    setTimeout(function () { $("#l-email").focus(); }, 0);
  }
  function doLogin() {
    var err = $("#l-err"), btn = $("#l-go"); btn.disabled = true; err.textContent = "";
    req("POST", "/auth/owner/login", { email: $("#l-email").value, password: $("#l-pw").value }).then(function (r) {
      btn.disabled = false;
      if (!r.ok) { err.textContent = errMsg(r, "Sign-in failed. Check the email and password."); return; }
      S.token = r.body.access_token; start();
    }).catch(function () { btn.disabled = false; err.textContent = "No connection. Check the internet and try again."; });
  }
  $("#l-go").addEventListener("click", doLogin);
  $("#l-pw").addEventListener("keydown", function (e) { if (e.key === "Enter") doLogin(); });

  var PLAN = { menu_only: "Menu only plan", sink: "Orders by message plan", full: "Full plan" };
  function start() {
    $("#login").hidden = true; $("#shell").hidden = false;
    api("GET", "/owner/shop").then(function (r) {
      if (!r.ok) return;
      S.shop = r.body.shop; $("#shop").textContent = S.shop.name; $("#plan").textContent = PLAN[S.shop.tier] || "Owner";
      $("#avatar").textContent = (S.shop.name || "?").trim().charAt(0).toUpperCase();
      $("#date-pill").textContent = new Date().toLocaleDateString("en-GB", { timeZone: "Asia/Thimphu", weekday: "short", day: "numeric", month: "short" });
      // Only the Full plan has an order board. The owner's own sign-in opens it, without the staff PIN.
      all("[data-staff]").forEach(function (a) { a.hidden = S.shop.tier !== "full"; });
      var sc = $("#side-card"); clear(sc);
      if (S.shop.tier !== "full") sc.appendChild(h("div", { cls: "plan-card" }, h("b", { text: "See where the money goes" }), h("p", { text: "The Full plan records every order, checks cash against food served and flags late cancellations." }),
        h("button", { type: "button", cls: "btn", text: "What Full adds", on: { click: function () { show("revenue"); } } })));
    }).catch(function () {});
    show(S.view);
  }

  // ---------- views ----------
  var META = {
    today: ["Today", "Money received against food served, for one business day."],
    revenue: ["Revenue", "Food served, GST due and your best-selling dishes."],
    fraud: ["Cancellations", "Orders cancelled after the kitchen had accepted them."],
    orders: ["Orders", "Every order, newest first."],
    menu: ["Menu", "Dishes, prices and what is available right now."],
    tables: ["Tables & QR", "One code per table. Print, laminate and stick down."],
    devices: ["Devices", "Tablets your staff unlock with the shop PIN."],
    settings: ["Settings", "Tax, invoices and when your business day ends."]
  };
  var views = {};
  function show(v) {
    S.view = v; $("#more").hidden = true;
    all("[data-v]").forEach(function (b) { var on = b.dataset.v === v; b.classList.toggle("on", on); if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    $("#more-btn").classList.toggle("on", ["fraud", "tables", "devices", "settings"].indexOf(v) >= 0);
    $("#title").textContent = META[v][0]; $("#sub").textContent = META[v][1]; document.title = META[v][0] + ", owner dashboard";
    // The page's shape at once, then its figures.
    clear(app); app.appendChild(h("div", { cls: "skel", role: "status", "aria-label": "Loading" }, h("i"), h("i"), h("i")));
    // One short fade per page open; saves that re-render the page do not replay it.
    app.classList.remove("enter"); clearTimeout(show.t);
    views[v]().then(function () {
      void app.offsetWidth; app.classList.add("enter");
      show.t = setTimeout(function () { app.classList.remove("enter"); }, 300);
    }).catch(function (e) { if (S.view === v && e.message !== "auth" && e.message !== "upgrade") { clear(app); app.appendChild(card(h("h2", { text: "This page did not load" }), h("p", { cls: "muted", text: "Check the internet connection, then open the page again." }))); } });
  }
  function rangeBar(onChange, from, to) {
    var f = h("input", { type: "date", value: from }), t = h("input", { type: "date", value: to });
    return h("div", { cls: "range" }, h("label", { cls: "field" }, "From", f), h("label", { cls: "field" }, "To", t),
      h("button", { type: "button", cls: "btn alt", text: "Show these dates", on: { click: function () { onChange(f.value, t.value); } } }));
  }

  // Lite plans store no orders, so these views have nothing to show. Say so plainly: the gap IS the pitch.
  function upgradePanel(msg) {
    clear(app);
    app.appendChild(h("section", { cls: "card upsell" }, h("h2", { text: "Available on the Full plan" }),
      h("p", { text: msg }),
      h("ul", null, ["Every order recorded with who accepted, served or cancelled it, and when",
        "One number each day: cash and bank received against what was served",
        "Cancellations after acceptance, by staff member, tablet and hour",
        "GST tax invoices with gapless serial numbers",
        "A live order board for the kitchen"].map(function (t) { return h("li", { text: t }); })),
      h("p", { cls: "muted", text: "Ask us to switch your plan. Your menu and QR codes stay exactly as they are.", style: "margin:16px 0 0" })));
  }

  // Today: the one variance number.
  views.today = function (date) {
    // No date = the server's "today", using the shop's own business-day cutoff.
    return load("today", "/owner/reconcile" + (date ? "?date=" + date : "")).then(function (r) {
      var d = r.body; date = d.date; clear(app);
      var picker = h("input", { type: "date", value: date, "aria-label": "Business day", on: { change: function () { views.today(picker.value); } } });
      var hero = h("section", { cls: "hero" });
      var left = h("div");
      if (d.status === "incomplete") {
        hero.classList.add("is-open");
        left.appendChild(h("span", { cls: "tag", text: "Waiting for figures" }));
        left.appendChild(h("div", { cls: "lbl", text: longDate(date) }));
        left.appendChild(h("div", { cls: "fig", text: "Not checked yet" }));
        left.appendChild(h("p", { text: (d.received.cash_declared == null ? "The counter has not counted the cash yet. " : "") + (d.received.bank_credited == null ? "Enter what your bank apps received, below." : "") }));
      } else {
        var v = Number(d.variance);
        hero.classList.add(v === 0 ? "is-ok" : v < 0 ? "is-bad" : "is-warn");
        left.appendChild(h("span", { cls: "tag", text: v === 0 ? "Balanced" : v < 0 ? "Money missing" : "More received than served" }));
        left.appendChild(h("div", { cls: "lbl", text: "Received minus served, " + longDate(date) }));
        left.appendChild(h("div", { cls: "fig", text: (v > 0 ? "+" : "") + nu(d.variance) }));
        left.appendChild(h("p", { text: v === 0 ? "Every ngultrum of food served was received." : v < 0 ? "Check Cancellations and any tables still open." : "Check for a mistyped bank or cash figure." }));
      }
      hero.appendChild(h("div", { cls: "hero-row" }, left, picker));
      app.appendChild(hero);
      app.appendChild(h("div", { cls: "grid" },
        stat("plate", "indigo", "Food served", nu(d.served_revenue), d.billed.bills + (d.billed.bills === 1 ? " bill, " : " bills, ") + nu(d.billed.total) + (d.counter_sales.bills ? ". At the counter: " + nu(d.counter_sales.total) : "") + (Number(d.unbilled_served.value) ? ". On open tables: " + nu(d.unbilled_served.value) : "") + (Number(d.credit_notes) ? ". Credit notes −" + nu(d.credit_notes) : "")),
        stat("cash", "green", "Cash counted", d.received.cash_declared == null ? "Not counted" : nu(d.received.cash_declared), "Cash bills came to " + nu(d.expected.cash) + (d.received.cash_declared_by ? ". Counted by " + d.received.cash_declared_by + ", " + time(d.received.cash_declared_at) : ""), d.received.cash_declared == null ? "warn" : ""),
        stat("bank", "sky", "Online payments", d.received.bank_credited == null ? "Not entered" : nu(d.received.bank_credited), "Online and other bills came to " + nu(d.expected.bank) + appSplit(d.billed.online_apps), d.received.bank_credited == null ? "warn" : "")));
      var bank = h("input", { type: "number", step: "0.01", min: "0", inputmode: "decimal", value: d.received.bank_credited || "", placeholder: "e.g. 12500" });
      var cash = h("input", { type: "number", step: "0.01", min: "0", inputmode: "decimal", value: d.received.cash_declared || "", placeholder: "Only to correct the count" });
      var note = h("input", { type: "text", maxlength: "300", value: d.note || "", placeholder: "Optional" });
      app.appendChild(card(cardHead("Enter the day's figures", "Add up what every bank app received for " + longDate(date) + "."),
        h("div", { cls: "row" }, h("label", { cls: "grow" }, "Online received, all banks (Nu)", bank), h("label", { cls: "grow" }, "Cash counted (Nu)", cash), h("label", { cls: "grow" }, "Note", note),
          h("button", { type: "button", cls: "btn", text: "Save figures", on: { click: function () {
            var body = { note: note.value || null };
            if (bank.value !== "") body.bank_credited = bank.value;
            if (cash.value !== "" && cash.value !== d.received.cash_declared) body.cash_declared = cash.value;
            api("PUT", "/owner/reconcile/" + date, body).then(function (x) { if (x.ok) { toast("Figures saved."); views.today(date); } else toast(errMsg(x, "The figures were not saved.")); });
          } } }))));
    });
  };

  // One bar per day in the range, so a quiet day shows as a gap instead of vanishing.
  function fillDays(from, to, rows) {
    var byDate = {}; rows.forEach(function (x) { byDate[x.date] = x; });
    var out = [], d = new Date(from + "T00:00:00Z"), end = new Date(to + "T00:00:00Z");
    for (var n = 0; d <= end && n < 400; n++, d.setUTCDate(d.getUTCDate() + 1)) {
      var k = d.toISOString().slice(0, 10);
      out.push(byDate[k] || { date: k, orders: 0, served_value: 0 });
    }
    return out;
  }
  function barChart(rows, valueOf, labelOf) {
    var max = Math.max.apply(null, rows.map(valueOf).concat([1]));
    var bars = h("div", { cls: "bars", role: "img", "aria-label": "Food served per day" }), xs = h("div", { cls: "bars-x" });
    var every = Math.ceil(rows.length / (window.innerWidth < 600 ? 5 : 10));
    rows.forEach(function (r, i) {
      var v = valueOf(r);
      bars.appendChild(h("div", { cls: "b" + (v ? "" : " zero"), title: labelOf(r) + ": " + nu(v), style: "--i:" + i + (v ? ";height:" + Math.max(3, Math.round(v / max * 100)) + "%" : "") }));
      xs.appendChild(h("span", { text: i % every === 0 ? labelOf(r) : "" }));
    });
    return h("div", null, bars, xs);
  }

  views.revenue = function (from, to) {
    return load("revenue", "/owner/dashboard" + (from && to ? "?from=" + from + "&to=" + to : "")).then(function (r) {
      var d = r.body; clear(app);
      app.appendChild(rangeBar(views.revenue, d.range.from, d.range.to));
      app.appendChild(h("div", { cls: "grid" },
        stat("plate", "indigo", "Food served", nu(d.served.value), d.served.orders + " orders" + (d.counter_sales.sales ? ". At the counter: " + d.counter_sales.sales + (d.counter_sales.sales === 1 ? " sale, " : " sales, ") + nu(d.counter_sales.value) : "")),
        stat("tax", "amber", "GST due", nu(d.billing.gst_due), "Billed " + nu(d.billing.gst_billed) + ", credited " + nu(d.billing.gst_credited)),
        stat("fraud", d.cancellations.after_accept ? "rose" : "green", "Cancelled after accepting", String(d.cancellations.after_accept), d.cancellations.before_accept + " cancelled before accepting, which is normal", d.cancellations.after_accept ? "bad" : "ok")));
      if (d.revenue_by_day.length) app.appendChild(card(cardHead("Food served per day", shortDate(d.range.from) + " to " + shortDate(d.range.to)), barChart(fillDays(d.range.from, d.range.to, d.revenue_by_day), function (x) { return Number(x.served_value); }, function (x) { return shortDate(x.date); })));
      var two = h("div", { cls: "grid" });
      two.appendChild(card(cardHead("Best sellers"), table(["Dish", "Qty", "Value"], d.top_items.map(function (x) { return [x.name, x.qty, nu(x.value)]; }), "No dishes served in these dates.")));
      two.appendChild(card(cardHead("By month"), table(["Month", "Orders", "Value"], d.revenue_by_month.map(function (x) { return [monthName(x.month), x.orders, nu(x.served_value)]; }), "No months in these dates.")));
      app.appendChild(two);
      app.appendChild(card(cardHead("By day"), table(["Date", "Orders", "Value"], d.revenue_by_day.slice().reverse().map(function (x) { return [shortDate(x.date), x.orders, nu(x.served_value)]; }), "No orders in these dates.")));
    });
  };

  views.fraud = function (from, to) {
    return load("fraud", "/owner/fraud" + (from && to ? "?from=" + from + "&to=" + to : "")).then(function (r) {
      var d = r.body; clear(app);
      app.appendChild(rangeBar(views.fraud, d.range.from, d.range.to));
      var rate = d.after_accept_rate * 100, high = d.after_accept_rate > 0.05;
      app.appendChild(h("div", { cls: "grid" },
        h("div", { cls: "stat" }, h("span", { cls: "chip " + (high ? "rose" : "green") }, icon("fraud")), h("span", { cls: "lbl", text: "Cancelled after accepting" }),
          h("span", { cls: "val " + (high ? "bad" : "ok"), text: rate.toFixed(1) + "%" }), h("div", { cls: "meter" + (high ? " bad" : "") }, h("i", { style: "width:" + Math.min(100, rate * 5) + "%" })),
          h("span", { cls: "foot", text: "Of accepted orders. Above 5% is worth a conversation." })),
        stat("today", "amber", "Near closing time", String(d.near_close.cancellations_after_accept), "Late cancellations in the last " + d.near_close.window_minutes + " minutes before the final bill. " + d.near_close.voids + " voided tables.")));
      app.appendChild(card(cardHead("Why this matters", "Food made, money taken, order cancelled: that is how skimming hides. Cancelling before accepting is normal and is counted separately.")));
      app.appendChild(card(cardHead("By staff and tablet"), table(["Staff", "Tablet", "Accepted", "Served", "Cancelled before", "Cancelled after", "Dishes taken off after", "After rate"],
        d.per_staff.map(function (s) { return [s.name || "Unknown", s.device || "Owner browser", s.accepted, s.served, s.cancel_pre, s.cancel_post, s.items_removed_post || 0, (s.after_accept_rate * 100).toFixed(1) + "%"]; }), "No orders in these dates.")));
      var max = Math.max.apply(null, d.by_hour.map(function (x) { return x.after_accept + x.before_accept; }).concat([1]));
      app.appendChild(card(cardHead("Cancellations by hour", "Red: after accepting. Grey: before accepting."), table(["Hour", "After accepting", "Before accepting"],
        d.by_hour.filter(function (x) { return x.after_accept || x.before_accept; }).map(function (x) {
          return [String(x.hour).padStart(2, "0") + ":00", h("div", { cls: "bar", style: "width:" + Math.round(x.after_accept / max * 100) + "%", title: String(x.after_accept) }), h("div", { cls: "bar pre", style: "width:" + Math.round(x.before_accept / max * 100) + "%", title: String(x.before_accept) })];
        }), "No cancellations in these dates.")));
      app.appendChild(card(cardHead("Every cancellation after accepting", "Whole orders, and dishes taken off an order."), table(["When", "Order", "What", "Table", "Value", "Staff", "Tablet", "Reason"],
        d.cancellations_after_accept.map(function (c) { return [time(c.at), c.short_code + (c.from_status === "served" ? " (was served)" : ""), c.kind === "items" ? c.item : "Whole order", c.table, nu(c.value), c.staff || "Unknown", c.device || "Owner browser", c.reason || ""]; }), "None in these dates.")));
      if (d.phone_cancelled.length) app.appendChild(card(cardHead("Phone orders cancelled before cooking", "Nobody came, or the caller changed their mind. Nothing was cooked."), table(["When", "Name", "Ordered for", "What", "Reason"],
        d.phone_cancelled.map(function (c) { return [time(c.at), c.name, time(c.due_at), c.what, c.reason || ""]; }), "")));
    });
  };

  var STATUS_TEXT = { pending: "New", preparing: "Preparing", served: "Served", cancelled: "Cancelled" };
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    var a = new Uint8Array(16); crypto.getRandomValues(a); a[6] = a[6] & 15 | 64; a[8] = a[8] & 63 | 128;
    var x = Array.prototype.map.call(a, function (b) { return (b + 256).toString(16).slice(1); }).join("");
    return x.slice(0, 8) + "-" + x.slice(8, 12) + "-" + x.slice(12, 16) + "-" + x.slice(16, 20) + "-" + x.slice(20);
  }
  function itemText(i) { return i.qty ? i.qty + "× " + i.name + (i.removed_qty ? " (" + i.removed_qty + " taken off)" : "") : i.removed_qty + "× " + i.name + " (taken off)"; }
  // One order, and what the owner may still change: take off a dish or cancel the order while the
  // bill is open (also after it was served), or refund a paid bill with a credit note.
  var BILL_TEXT = { open: "The bill is still open.", paid: "The bill is paid.", void: "The table was voided." };
  function manage(o, reload) {
    var d = h("dialog", { cls: "dlg mng" }), area = h("div", { cls: "mng-acts" });
    function shut() { d.close(); d.remove(); }
    var open = o.session.status === "open", live = o.status !== "cancelled";
    d.appendChild(h("h3", { text: "Order " + o.short_code + ", table " + o.table }));
    d.appendChild(h("p", { cls: "muted", text: time(o.created_at) + ". " + (STATUS_TEXT[o.status] || o.status) + ". " + (BILL_TEXT[o.session.status] || "") }));
    var ul = h("ul", { cls: "mng-items" });
    o.items.forEach(function (i) {
      ul.appendChild(h("li", null, h("span", { cls: i.qty ? "" : "gone", text: itemText(i) }),
        open && live && i.qty > 0 ? h("button", { type: "button", cls: "btn alt sm", text: "Take off", on: { click: function () { removeStep(i); } } }) : null));
    });
    d.appendChild(ul);
    if (o.removals.length) {
      d.appendChild(h("p", { cls: "muted", text: "Taken off: " + o.removals.map(function (r) {
        return r.qty + "× " + r.item + ", " + (r.stage === "pending" ? "before accepting" : r.stage === "served" ? "after serving" : "while cooking") + ": " + r.reason;
      }).join(". ") }));
    }
    d.appendChild(area);
    // Ask why, then do it. Every change here is logged with the reason.
    function confirmStep(title, note, yes, extra, run, done) {
      clear(area); d.classList.add("stepping");
      area.appendChild(h("p", { cls: "mng-q", text: title }));
      if (note) area.appendChild(h("p", { cls: "muted", text: note }));
      if (extra) area.appendChild(extra);
      var inp = h("input", { type: "text", maxlength: "200", placeholder: "For example: cold when served" }), err = h("p", { cls: "err" });
      area.appendChild(h("label", { cls: "field" }, "Reason", inp));
      area.appendChild(err);
      var go = h("button", { type: "button", cls: "btn", text: yes, on: { click: function () {
        var r = inp.value.trim();
        if (r.length < 3) { err.textContent = "Write a few words about why."; inp.focus(); return; }
        go.disabled = true;
        run(r).then(function (res) {
          if (!res.ok) { go.disabled = false; err.textContent = errMsg(res, "That did not work. Nothing was changed."); return; }
          shut(); toast(done); reload();
        }).catch(function (e) { go.disabled = false; if (e.message !== "auth") err.textContent = "No connection. Nothing was changed."; });
      } } });
      area.appendChild(h("div", { cls: "dlg-acts" }, h("button", { type: "button", cls: "btn alt", text: "Back", on: { click: base } }), go));
      inp.focus();
    }
    function removeStep(i) {
      var qty = h("select", { "aria-label": "How many" });
      for (var n = 1; n <= i.qty; n++) qty.appendChild(h("option", { value: String(n), text: n === i.qty && n > 1 ? "All " + n : String(n) }));
      confirmStep("Take " + i.name + " off order " + o.short_code + "?", "The bill drops by the dishes you take off. This shows on the Cancellations page.", "Yes, take it off",
        i.qty > 1 ? h("label", { cls: "field" }, "How many", qty) : null,
        function (r) { return api("POST", "/staff/orders/" + o.id + "/lines/" + i.id + "/remove", { action_id: uuid(), qty: Number(qty.value || 1), reason: r }); },
        "Taken off the bill.");
    }
    function base() {
      clear(area); d.classList.remove("stepping");
      var row = h("div", { cls: "dlg-acts" });
      if (open && live) {
        row.appendChild(h("button", { type: "button", cls: "btn danger", text: "Cancel this order", on: { click: function () {
          confirmStep("Cancel order " + o.short_code + "?", o.status === "served" ? "The food was already served. Cancelling takes the whole order off the bill and shows on the Cancellations page." : "The kitchen stops this order and it comes off the bill.",
            "Cancel order", null,
            function (r) { return api("POST", "/staff/orders/" + o.id + "/transition", { action_id: uuid(), from: o.status, to: "cancelled", reason: r }); },
            "Order cancelled.");
        } } }));
      }
      if (o.session.status === "paid" && !o.session.credited) {
        row.appendChild(h("button", { type: "button", cls: "btn danger", text: "Refund the bill", on: { click: function () {
          confirmStep("Refund the whole bill for table " + o.table + "?", "This issues a credit note for the full bill, every order on it, and takes it out of your sales and GST. Give the money back the way it was paid.",
            "Issue credit note", null,
            function (r) { return api("POST", "/owner/sessions/" + o.session.id + "/credit-note", { reason: r }); },
            "Credit note issued. Open it from this order to print it.");
        } } }));
      }
      if (o.session.credited) {
        row.appendChild(h("button", { type: "button", cls: "btn alt", text: "Open credit note", on: { click: function () { openBlob("/owner/sessions/" + o.session.id + "/credit-note.pdf"); } } }));
      }
      row.appendChild(h("button", { type: "button", cls: "btn alt", text: "Close", on: { click: shut } }));
      area.appendChild(row);
      if (o.session.status === "paid" && live && !o.session.credited) area.appendChild(h("p", { cls: "muted", text: "A paid bill cannot change. To give money back, refund the bill." }));
    }
    base();
    d.addEventListener("cancel", function () { d.remove(); });
    document.body.appendChild(d); d.showModal();
  }

  views.orders = function () {
    clear(app);
    var status = h("select", { "aria-label": "Show orders" }, h("option", { value: "", text: "All orders" }), h("option", { value: "pending", text: "New" }), h("option", { value: "preparing", text: "Preparing" }), h("option", { value: "served", text: "Served" }), h("option", { value: "cancelled", text: "Cancelled" }));
    var body = h("tbody"), more = h("button", { type: "button", cls: "btn alt", text: "Show older orders" }), cursor = null, empty = h("p", { cls: "muted", text: "No orders yet.", hidden: "" });
    function page(reset) {
      if (reset) { clear(body); cursor = null; }
      return load("orders", "/owner/orders?limit=50" + (status.value ? "&status=" + status.value : "") + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "")).then(function (r) {
        r.body.orders.forEach(function (o) {
          var cancel = o.events.filter(function (e) { return e.to_status === "cancelled"; })[0];
          body.appendChild(h("tr", null, h("td", { text: time(o.created_at) }), h("td", null, h("b", { text: o.short_code })), h("td", { text: o.table }),
            h("td", null, h("span", { cls: "pill " + o.status, text: STATUS_TEXT[o.status] || o.status })), h("td", { cls: "wide", text: o.items.map(itemText).join(", ") + (cancel && cancel.reason ? ". Reason: " + cancel.reason : "") }),
            h("td", { cls: "n", text: nu(o.value) }),
            h("td", null, h("button", { type: "button", cls: "btn alt sm", text: "Open", "aria-label": "Open order " + o.short_code, on: { click: function () { manage(o, function () { page(true); }); } } }))));
        });
        cursor = r.body.next_cursor; more.hidden = !cursor; empty.hidden = body.childNodes.length > 0;
      });
    }
    status.addEventListener("change", function () { page(true); });
    more.addEventListener("click", function () { page(false); });
    var t = h("div", { cls: "tw stack" }, h("table", null, h("thead", null, h("tr", null, h("th", { text: "When" }), h("th", { text: "Order" }), h("th", { text: "Table" }), h("th", { text: "Status" }), h("th", { text: "Items" }), h("th", { cls: "n", text: "Value" }), h("th", null, h("span", { cls: "sr", text: "Change" })))), body));
    app.appendChild(card(cardHead("All orders", null, status), t, empty, h("div", { style: "margin-top:14px" }, more)));
    return page(true);
  };

  // ---------- photos ----------
  // Shrink on the phone first: a 6 MB camera photo becomes a few hundred KB, so the upload is quick
  // on mobile data. The server re-encodes it anyway. If the browser cannot read the file (some HEIC
  // photos), it is sent as it is and the server says if it cannot use it.
  function shrink(file, max) {
    if (!window.createImageBitmap || !/^image\//.test(file.type || "")) return Promise.resolve(file);
    return createImageBitmap(file, { imageOrientation: "from-image" }).then(function (bm) {
      var k = Math.min(1, max / Math.max(bm.width, bm.height));
      var c = document.createElement("canvas"); c.width = Math.round(bm.width * k); c.height = Math.round(bm.height * k);
      c.getContext("2d").drawImage(bm, 0, 0, c.width, c.height); if (bm.close) bm.close();
      var type = file.type === "image/png" ? "image/png" : "image/jpeg"; // keep a logo's transparent background
      return new Promise(function (res) { c.toBlob(function (b) { res(b || file); }, type, 0.88); });
    }).catch(function () { return file; });
  }
  function sendPhoto(url, file, max) {
    if (file.size > 12 * 1024 * 1024 && !window.createImageBitmap) return Promise.resolve({ ok: false, body: { error: { message: "That photo is too large. Choose one under 12 MB." } } });
    return shrink(file, max).then(function (blob) {
      function go() { return fetch(url, { method: "PUT", headers: { "content-type": blob.type || "image/jpeg", authorization: "Bearer " + S.token }, body: blob, credentials: "same-origin" }); }
      return go().then(function (r) {
        if (r.status !== 401) return r;
        return refresh().then(function (ok) { if (!ok) { login("Your session ended. Please sign in again."); throw new Error("auth"); } return go(); });
      }).then(function (r) { return r.text().then(function (t) { var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {} return { ok: r.ok, status: r.status, body: j }; }); });
    });
  }
  function pickPhoto(onFile) {
    var i = h("input", { type: "file", accept: "image/*", hidden: "" });
    i.addEventListener("change", function () { if (i.files && i.files[0]) onFile(i.files[0]); i.remove(); });
    document.body.appendChild(i); i.click();
  }
  function photoUrl(id) { return id && S.shop ? "/m/" + S.shop.slug + "/img/" + id : null; }
  // Upload with a visible "Uploading..." state on the button that started it.
  function uploadTo(btn, url, max, done) {
    pickPhoto(function (file) {
      var was = btn.textContent; btn.disabled = true; btn.classList.add("busy"); if (btn.dataset.label !== "img") btn.textContent = "Uploading…";
      sendPhoto(url, file, max).then(function (x) {
        btn.disabled = false; btn.classList.remove("busy"); if (btn.dataset.label !== "img") btn.textContent = was;
        if (!x.ok) return toast(errMsg(x, "The photo was not saved. Try again."));
        done(x);
      }).catch(function (e) { btn.disabled = false; btn.classList.remove("busy"); if (btn.dataset.label !== "img") btn.textContent = was; if (e.message !== "auth") toast("No connection. The photo was not saved."); });
    });
  }

  // Optional count for things that run out: bottles, cans, packets. Orders and counter sales lower it.
  function stockDialog(it) {
    var d = h("dialog", { cls: "dlg" }), counted = it.stock_count != null, err = h("p", { cls: "err", role: "alert" });
    function shut() { d.close(); d.remove(); }
    d.appendChild(h("h3", { text: "Stock of " + it.name }));
    d.appendChild(h("p", { cls: "muted", text: counted ? it.stock_count + " left when this page loaded. Every order lowers it, a cancelled order puts it back, and at 0 the item is marked sold out." : "Type how many you have. Every order then lowers the count, and at 0 the item is marked sold out. Best for bottles, cans and packets." }));
    var add = h("input", { type: "number", min: "1", step: "1", inputmode: "numeric", placeholder: "e.g. 24" }), set = h("input", { type: "number", min: "0", step: "1", inputmode: "numeric", placeholder: counted ? String(it.stock_count) : "e.g. 24" });
    function send(body, msg) {
      err.textContent = "";
      api("PUT", "/owner/menu/" + it.id + "/stock", body).then(function (x) { if (!x.ok) { err.textContent = errMsg(x, "The count was not saved."); return; } shut(); toast(msg(x.body.item)); views.menu(); })
        .catch(function (e) { if (e.message === "auth" || e.message === "upgrade") return shut(); err.textContent = "No connection. Open the menu again to check the count."; });
    }
    function whole(inp, min) { var n = Number(inp.value); if (inp.value === "" || n % 1 || n < min) { err.textContent = "Type a whole number" + (min ? " of 1 or more." : "."); inp.focus(); return null; } return n; }
    function now(i) { return i.stock_count + " " + i.name + " in stock."; }
    if (counted) d.appendChild(h("div", { cls: "row stock-row" }, h("label", { cls: "grow" }, "Add a delivery", add), h("button", { type: "button", cls: "btn", text: "Add", on: { click: function () { var n = whole(add, 1); if (n != null) send({ add: n }, now); } } })));
    d.appendChild(h("div", { cls: "row stock-row" }, h("label", { cls: "grow" }, counted ? "Or set it to what you counted" : "How many you have", set), h("button", { type: "button", cls: "btn" + (counted ? " alt" : ""), text: counted ? "Set" : "Start counting", on: { click: function () { var n = whole(set, 0); if (n != null) send({ set: n }, now); } } })));
    d.appendChild(err);
    var log = h("div"); d.appendChild(log);
    d.appendChild(h("div", { cls: "dlg-acts" }, counted ? h("button", { type: "button", cls: "btn danger", text: "Stop counting", on: { click: function () { send({ set: null }, function (i) { return i.name + " is no longer counted."; }); } } }) : null, h("button", { type: "button", cls: "btn alt", text: "Close", on: { click: shut } })));
    d.addEventListener("cancel", function () { d.remove(); });
    document.body.appendChild(d); d.showModal(); (counted ? add : set).focus();
    api("GET", "/owner/menu/" + it.id + "/stock").then(function (x) {
      if (!x.ok || !x.body.changes.length) return;
      function n(v) { return v == null ? "not counted" : String(v); }
      log.appendChild(h("p", { cls: "muted", text: "Changes by hand" }));
      var ul = h("ul", { cls: "stock-log" }); x.body.changes.slice(0, 5).forEach(function (c) { ul.appendChild(h("li", { text: time(c.at) + ": " + n(c.from) + " to " + n(c.to) + ", " + c.by })); }); log.appendChild(ul);
    }).catch(function () {});
  }

  views.menu = function () {
    return load("menu", "/owner/menu").then(function (r) {
      clear(app);
      var name = h("input", { placeholder: "e.g. Ema Datshi" }), price = h("input", { type: "number", step: "0.01", inputmode: "decimal", placeholder: "180" }), cat = h("input", { placeholder: "e.g. Mains", list: "cats" });
      var cats = h("datalist", { id: "cats" }); Array.from(new Set(r.body.items.map(function (i) { return i.category; }))).forEach(function (c) { cats.appendChild(h("option", { value: c })); });
      var veg = h("input", { type: "checkbox" }), exempt = h("input", { type: "checkbox" });
      var desc = growBox({ placeholder: "e.g. Cheese and green chilli, served with red rice", maxlength: "200" });
      // A photo can be chosen before the dish exists; it is uploaded right after the dish is added.
      var newPhoto = null, addBtn;
      var npBtn = h("button", { type: "button", cls: "ph-btn", "data-label": "img", title: "Add a photo", "aria-label": "Add a photo of the new dish", text: "+ Photo" });
      var npX = h("button", { type: "button", cls: "ph-x", hidden: "", "aria-label": "Don't use this photo", title: "Don't use this photo", text: "×" });
      function showNewPhoto(f) {
        newPhoto = f; clear(npBtn); npBtn.classList.toggle("has", !!f); npX.hidden = !f;
        if (f) { var u = URL.createObjectURL(f); npBtn.appendChild(h("img", { src: u, alt: "" })); } else npBtn.textContent = "+ Photo";
      }
      npBtn.addEventListener("click", function () { pickPhoto(showNewPhoto); });
      npX.addEventListener("click", function () { showNewPhoto(null); });
      var none = !r.body.items.length, form = h("details", { cls: "card adder" });
      form.open = none || views.menu.adding; views.menu.adding = false;
      app.appendChild(form);
      form.appendChild(h("summary", null, h("span", { cls: "plus", "aria-hidden": "true", text: "+" }), h("span", null, h("b", { text: "Add a dish" }), h("small", { cls: "muted", text: "It appears on every table's menu as soon as you add it." }))));
      form.appendChild(h("div", null, cats,
        h("div", { cls: "row" }, h("label", { cls: "grow" }, "Name", name), h("label", null, "Price (Nu)", price), h("label", { cls: "grow" }, "Category", cat), h("label", null, "Vegetarian", veg), h("label", null, "GST exempt", exempt),
          h("label", { cls: "full" }, "Short description (optional)", desc),
          h("div", { cls: "np" }, h("span", { cls: "np-l" }, "Photo (optional)"), h("span", { cls: "ph-cell" }, npBtn, npX)),
          addBtn = h("button", { type: "button", cls: "btn", text: "Add dish", on: { click: function () {
            addBtn.disabled = true; addBtn.textContent = "Adding…"; views.menu.adding = true; // the next dish can follow
            api("POST", "/owner/menu", { name: name.value, price: price.value, category: cat.value, is_veg: veg.checked, is_exempt: exempt.checked, description: desc.value }).then(function (x) {
              if (!x.ok) { addBtn.disabled = false; addBtn.textContent = "Add dish"; return toast(errMsg(x, "The dish was not added.")); }
              if (!newPhoto) { toast("Dish added."); return views.menu(); }
              addBtn.textContent = "Uploading photo…";
              return sendPhoto("/owner/menu/" + x.body.item.id + "/photo", newPhoto, 1600).then(function (y) {
                toast(y.ok ? "Dish added with its photo." : "Dish added, but the photo was not saved. Tap + Photo on the dish to try again.");
                views.menu();
              }, function (e) { if (e.message !== "auth") { toast("Dish added, but the photo was not saved. Tap + Photo on the dish to try again."); views.menu(); } });
            }, function (e) { addBtn.disabled = false; addBtn.textContent = "Add dish"; if (e.message !== "auth" && e.message !== "upgrade") toast("No connection. The dish was not added."); });
          } } }))));
      var rows = r.body.items.map(function (it) {
        var p = h("input", { type: "number", step: "0.01", inputmode: "decimal", value: it.price, cls: "price-in", "aria-label": "Price of " + it.name });
        var av = h("input", { type: "checkbox", checked: it.available, "aria-label": it.name + " available" });
        var dz = h("input", { value: it.name_dzongkha || "", placeholder: "Dzongkha name", lang: "dz", cls: "dz-in", "aria-label": "Dzongkha name of " + it.name });
        function save(patch, msg) { api("PATCH", "/owner/menu/" + it.id, patch).then(function (x) { toast(x.ok ? msg : errMsg(x, "The change was not saved.")); }); }
        var ds = growBox({ value: it.description || "", placeholder: "Add a short description", maxlength: "200", cls: "ds-in", "aria-label": "Description of " + it.name });
        var dsWas = ds.value; // not "change": browsers skip it after growBox tidies a paste
        ds.addEventListener("blur", function () { if (ds.value === dsWas) return; dsWas = ds.value; save({ description: ds.value }, "Description saved."); });
        var own = photoUrl(it.photo_id);
        var pb = h("button", { type: "button", cls: "ph-btn" + (own ? " has" : ""), "data-label": "img", title: own ? "Change the photo" : "Add a photo", "aria-label": (own ? "Change the photo of " : "Add a photo of ") + it.name },
          own ? h("img", { src: own, alt: "", width: "64", height: "48", loading: "lazy" }) : h("span", { text: "+ Photo" }));
        pb.addEventListener("click", function () { uploadTo(pb, "/owner/menu/" + it.id + "/photo", 1600, function () { toast("Photo saved. Guests see it now."); views.menu(); }); });
        var phCell = h("span", { cls: "ph-cell" }, pb, own ? h("button", { type: "button", cls: "ph-x", "aria-label": "Remove the photo of " + it.name, title: "Remove photo", text: "×", on: { click: function () {
          ask("Remove the photo of " + it.name + "?", "The menu shows the standard picture or a coloured tile instead.", "Remove photo", function () { api("DELETE", "/owner/menu/" + it.id + "/photo").then(function (x) { toast(x.ok ? "Photo removed." : errMsg(x, "The photo was not removed.")); views.menu(); }); });
        } } }) : null);
        p.addEventListener("change", function () { save({ price: p.value }, "Price saved. New orders use it."); });
        av.addEventListener("change", function () {
          api("PATCH", "/owner/menu/" + it.id, { available: av.checked }).then(function (x) {
            if (!x.ok) av.checked = !av.checked;
            toast(!x.ok ? errMsg(x, "The change was not saved.") : av.checked ? it.name + " is back on." : it.name + " is marked sold out.");
          }).catch(function (e) { av.checked = !av.checked; if (e.message !== "auth") toast("No connection. The change was not saved."); });
        });
        dz.addEventListener("change", function () { save({ name_dzongkha: dz.value || null }, "Dzongkha name saved."); });
        var stock = S.shop && S.shop.tier !== "full" ? null : h("button", { type: "button", cls: "btn alt sm stock" + (it.stock_count === 0 ? " none" : ""), "aria-label": "Stock of " + it.name, text: it.stock_count == null ? "Count stock" : it.stock_count + " in stock", on: { click: function () { stockDialog(it); } } });
        return [h("span", { cls: "dish" }, h("b", { text: it.name }), h("small", { text: it.category + (it.is_veg ? ", veg" : "") }), ds, stock), phCell, p, dz, av, h("button", { type: "button", cls: "btn danger", text: "Remove", on: { click: function () {
          ask("Remove " + it.name + "?", "It disappears from the menu now. Past orders and bills keep it.", "Remove dish", function () { api("DELETE", "/owner/menu/" + it.id).then(function () { toast(it.name + " removed."); views.menu(); }); });
        } } })];
      });
      var find = h("input", { type: "search", placeholder: "Find a dish", "aria-label": "Find a dish", cls: "find-dish", value: views.menu.find || "" });
      var noHit = h("p", { cls: "muted", hidden: "", text: "No dish matches. Try another word." });
      var list = card(cardHead("Your menu", r.body.items.length + (r.body.items.length === 1 ? " dish. " : " dishes. ") + "Price changes apply to new orders only. Past bills never change.", none ? null : find), table(["Dish", "Photo", "Price (Nu)", "Dzongkha", "Available", ""], rows, "No dishes yet. Add the first one above.", "stack menu-t"), noHit);
      app.appendChild(list);
      var trs = list.querySelectorAll("tbody tr");
      function sift() {
        var t = find.value.trim().toLowerCase(), hits = 0; views.menu.find = find.value;
        r.body.items.forEach(function (it, i) { var ok = !t || (it.name + " " + it.category).toLowerCase().indexOf(t) >= 0; trs[i].hidden = !ok; if (ok) hits++; });
        noHit.hidden = none || hits > 0;
      }
      find.addEventListener("input", sift); sift();
    });
  };

  views.tables = function () {
    return load("tables", "/owner/tables").then(function (r) {
      clear(app);
      var label = h("input", { placeholder: "e.g. T9", maxlength: "20" });
      app.appendChild(card(cardHead("Add a table"), h("div", { cls: "row" }, h("label", { cls: "grow" }, "Table name", label), h("button", { type: "button", cls: "btn", text: "Add table", on: { click: function () {
        api("POST", "/owner/tables", { label: label.value }).then(function (x) { if (x.ok) { toast("Table added."); views.tables(); } else toast(errMsg(x, "The table was not added.")); });
      } } }), h("button", { type: "button", cls: "btn alt", text: "Print all QR codes", on: { click: function () { openBlob("/owner/tables/qr-sheet"); } } }))));
      if (!r.body.tables.length) { app.appendChild(card(h("p", { cls: "muted", text: "No tables yet. Add one above to get its QR code." }))); return; }
      var grid = h("div", { cls: "qr-grid" });
      r.body.tables.forEach(function (t) {
        var img = h("img", { alt: "QR code for table " + t.label, width: "150", height: "150" });
        api("GET", "/owner/tables/" + t.id + "/qr.svg", undefined, true).then(function (x) { return x.blob(); }).then(function (b) { img.src = URL.createObjectURL(b); });
        grid.appendChild(h("div", { cls: "qr-card" + (t.active ? "" : " off") }, img, h("b", { text: t.label }), h("span", { cls: "muted", text: (t.active ? "Printed code version " : "Hidden. Version ") + t.token_version }),
          h("button", { type: "button", cls: "btn danger", text: "Make a new code", on: { click: function () {
            ask("Make a new code for table " + t.label + "?", "The old printed code stops working immediately. Print the new one and replace it on the table.", "Make new code", function () { api("POST", "/owner/tables/" + t.id + "/regenerate").then(function () { toast("New code made. Print it and replace the old one."); views.tables(); }); });
          } } })));
      });
      app.appendChild(grid);
    });
  };

  views.devices = function () {
    return load("devices", "/auth/devices").then(function (r) {
      clear(app);
      app.appendChild(card(cardHead("Registered tablets", "Staff PINs only work on these. Remove a tablet if it is lost or someone leaves: it is locked out at once. To add one, open /staff on the tablet and sign in there."),
        table(["Tablet", "Registered", "Last used", "Status", ""], r.body.devices.map(function (d) {
          var locked = d.locked_until && Date.parse(d.locked_until) > Date.now();
          return [h("b", { text: d.label }), time(d.created_at), d.last_seen_at ? time(d.last_seen_at) : "Not yet",
            h("span", { cls: "pill " + (d.revoked_at ? "cancelled" : locked ? "preparing" : "served"), text: d.revoked_at ? "Removed " + time(d.revoked_at) : locked ? "Locked after wrong PINs" : "Active" }),
            d.revoked_at ? "" : h("button", { type: "button", cls: "btn danger", text: "Remove", on: { click: function () {
              ask("Remove " + d.label + "?", "Anyone using this tablet is signed out now, and the staff PIN stops working on it.", "Remove tablet", function () { api("POST", "/auth/devices/" + d.id + "/revoke").then(function () { toast(d.label + " removed."); views.devices(); }); });
            } } })];
        }), "No tablets yet. Open /staff on a tablet and sign in to add it.", "stack")));
    });
  };

  views.settings = function () {
    return load("settings", "/owner/shop").then(function (r) {
      var s = r.body.shop; clear(app);
      var f = {
        name: h("input", { value: s.name }), tin: h("input", { value: s.tin || "", placeholder: "Needed for GST invoices" }), gst_registered: h("input", { type: "checkbox", checked: s.gst_registered }),
        prices_include_gst: h("input", { type: "checkbox", checked: s.prices_include_gst }), gst_rate: h("input", { type: "number", step: "0.01", value: s.gst_rate }),
        service_charge_rate: h("input", { type: "number", step: "0.01", value: s.service_charge_rate }), invoice_prefix: h("input", { value: s.invoice_prefix, maxlength: "8" }),
        cutoff: h("input", { type: "time", value: String(Math.floor(s.business_day_cutoff / 60)).padStart(2, "0") + ":" + String(s.business_day_cutoff % 60).padStart(2, "0") })
      };
      var err = h("p", { cls: "err", role: "alert" });
      app.appendChild(card(cardHead("Shop details"), h("div", { cls: "row" }, h("label", { cls: "grow" }, "Shop name", f.name), h("label", { cls: "grow" }, "TIN", f.tin), h("label", null, "Invoice prefix", f.invoice_prefix))));
      // Logo and cover photo: what guests see at the top of the menu.
      var b = r.body.branding || {};
      function brandBox(kind, label, hint, max) {
        var cur = b[kind];
        var pv = h("div", { cls: "brand-pv " + kind + (cur ? "" : " empty") }, cur ? h("img", { src: cur, alt: label }) : h("span", { text: "No " + label.toLowerCase() + " yet" }));
        var up = h("button", { type: "button", cls: "btn alt", text: cur ? "Change" : "Upload " + label.toLowerCase() });
        up.addEventListener("click", function () { uploadTo(up, "/owner/shop/" + kind, max, function () { toast(label + " saved. Guests see it now."); views.settings(); }); });
        var rm = cur ? h("button", { type: "button", cls: "btn danger", text: "Remove", on: { click: function () {
          ask("Remove the " + label.toLowerCase() + "?", null, "Remove", function () { api("DELETE", "/owner/shop/" + kind).then(function (x) { toast(x.ok ? label + " removed." : errMsg(x, "It was not removed.")); views.settings(); }); });
        } } }) : null;
        return h("div", { cls: "brand-box" }, h("b", { text: label }), h("p", { cls: "muted", text: hint }), pv, h("div", { cls: "brand-acts" }, up, rm));
      }
      app.appendChild(card(cardHead("Logo and cover photo", "Shown at the top of your menu on every guest's phone."),
        h("div", { cls: "brand-row" },
          brandBox("logo", "Logo", "Square works best. A PNG with a clear background looks neatest.", 800),
          brandBox("cover", "Cover photo", "A wide photo of your food or your place. It fills the welcome banner.", 2000))));
      if (s.tier === "full" && window.OwnerPickup) window.OwnerPickup({ h: h, api: api, card: card, cardHead: cardHead, toast: toast, ask: ask, errMsg: errMsg, openBlob: openBlob }, app); // D-33: draws nothing without pickup
      if (s.tier === "full") {
        // Saved by the tap itself, like the pickup switches: guests see it on the next menu they open.
        var df = h("input", { type: "checkbox", checked: s.drinks_first }), sec = r.body.sections || { drinks: [], food: [] };
        df.addEventListener("change", function () {
          df.disabled = true;
          api("PATCH", "/owner/shop", { drinks_first: df.checked }).then(function (x) { df.disabled = false; if (!x.ok) df.checked = !df.checked; toast(x.ok ? (df.checked ? "Guests can now ask for drinks first." : "Drinks first is off.") : errMsg(x, "It was not saved.")); });
        });
        app.appendChild(card(cardHead("Drinks first, food later", "A guest who orders drinks and food can have the drinks first. The kitchen gets the food when the guest asks for it or your staff start it."),
          h("div", { cls: "row" }, h("label", null, "Let guests choose drinks first", df)),
          h("p", { cls: "muted", text: sec.drinks.length ? "Counted as drinks: " + sec.drinks.join(", ") + "." : "No section of your menu has a drinks name yet, so guests will not see the choice." }),
          sec.food.length ? h("p", { cls: "muted", text: "Counted as food: " + sec.food.join(", ") + ". If one of these is drinks, put the word Drinks in its name." }) : null));
      }
      app.appendChild(card(cardHead("Tax and service charge", "Issued bills never change when you edit these."),
        h("div", { cls: "row" }, h("label", null, "GST registered", f.gst_registered), h("label", null, "Menu prices include GST", f.prices_include_gst), h("label", null, "GST rate (%)", f.gst_rate), h("label", null, "Service charge (%)", f.service_charge_rate))));
      app.appendChild(card(cardHead("Business day", "Late-night sales after midnight count towards the day they started."),
        h("div", { cls: "row" }, h("label", null, "Business day ends at", f.cutoff)), err,
        h("div", { style: "margin-top:16px" }, h("button", { type: "button", cls: "btn", text: "Save settings", on: { click: function () {
          var c = f.cutoff.value.split(":");
          api("PATCH", "/owner/shop", { name: f.name.value, tin: f.tin.value || null, gst_registered: f.gst_registered.checked, prices_include_gst: f.prices_include_gst.checked,
            gst_rate: f.gst_rate.value, service_charge_rate: f.service_charge_rate.value, invoice_prefix: f.invoice_prefix.value.toUpperCase(), business_day_cutoff: Number(c[0]) * 60 + Number(c[1]) })
            .then(function (x) { if (x.ok) { err.textContent = ""; toast("Settings saved."); $("#shop").textContent = x.body.shop.name; } else err.textContent = errMsg(x, "The settings were not saved."); });
        } } }))));

      // Your password: replaces the one handed over at setup. Other browsers are signed out.
      var pw = { cur: h("input", { type: "password", autocomplete: "current-password" }), next: h("input", { type: "password", autocomplete: "new-password", minlength: "8" }), again: h("input", { type: "password", autocomplete: "new-password" }) };
      var pwErr = h("p", { cls: "err", role: "alert" });
      app.appendChild(card(cardHead("Your password", "Change the password you were given at setup. Any other browser signed in as you is signed out within 15 minutes."),
        h("div", { cls: "row" }, h("label", { cls: "grow" }, "Current password", pw.cur), h("label", { cls: "grow" }, "New password (8+ characters)", pw.next), h("label", { cls: "grow" }, "New password again", pw.again),
          h("button", { type: "button", cls: "btn", text: "Change password", on: { click: function () {
            if (pw.next.value.length < 8) { pwErr.textContent = "Use at least 8 characters."; return; }
            if (pw.next.value !== pw.again.value) { pwErr.textContent = "The two new passwords are not the same."; return; }
            api("POST", "/owner/account/password", { current_password: pw.cur.value, new_password: pw.next.value }).then(function (x) {
              if (!x.ok) { pwErr.textContent = errMsg(x, "The password was not changed."); return; }
              S.token = x.body.access_token; pwErr.textContent = ""; pw.cur.value = pw.next.value = pw.again.value = "";
              toast("Password changed.");
            });
          } } })), pwErr));

      // Staff PIN: one PIN for the shop's kitchen tablets. Changing it locks every tablet at once.
      var pin = { next: h("input", { type: "password", inputmode: "numeric", autocomplete: "off", maxlength: "8" }), again: h("input", { type: "password", inputmode: "numeric", autocomplete: "off", maxlength: "8" }) };
      var pinErr = h("p", { cls: "err", role: "alert" });
      app.appendChild(card(cardHead("Staff PIN", "The PIN staff type to unlock the kitchen tablet. Change it when someone leaves."),
        h("div", { cls: "row" }, h("label", { cls: "grow" }, "New PIN (4 to 8 digits)", pin.next), h("label", { cls: "grow" }, "New PIN again", pin.again),
          h("button", { type: "button", cls: "btn", text: "Change PIN", on: { click: function () {
            if (!/^\d{4,8}$/.test(pin.next.value)) { pinErr.textContent = "The PIN must be 4 to 8 digits."; return; }
            if (pin.next.value !== pin.again.value) { pinErr.textContent = "The two PINs are not the same."; return; }
            ask("Change the staff PIN?", "Every kitchen tablet locks within 15 minutes, and staff unlock it with the new PIN. Tell them before you change it.", "Change PIN", function () {
              api("POST", "/owner/account/staff-pin", { pin: pin.next.value }).then(function (x) {
                if (!x.ok) { pinErr.textContent = errMsg(x, "The PIN was not changed."); return; }
                pinErr.textContent = ""; pin.next.value = pin.again.value = "";
                toast("Staff PIN changed. Tell your staff the new one.");
              });
            });
          } } })), pinErr));

      var plan = h("p", null, "Your plan: ", h("b", { text: PLAN[s.tier] || s.tier }));
      if (s.tier === "sink") {
        var sinkTarget = h("input", { value: s.sink_target || "", placeholder: "-1001234567890" }), sinkErr = h("p", { cls: "err", role: "alert" });
        app.appendChild(card(cardHead("Orders by message (Telegram)", "Add our ordering bot to the group your counter phone always has open, paste the group's chat id here, then send a test."), plan,
          h("div", { cls: "row" }, h("label", { cls: "grow" }, "Telegram chat id", sinkTarget),
            h("button", { type: "button", cls: "btn", text: "Save chat id", on: { click: function () {
              var v = sinkTarget.value.trim();
              api("PATCH", "/owner/shop", { sink_kind: v ? "telegram" : null, sink_target: v || null })
                .then(function (x) { if (x.ok) { sinkErr.textContent = ""; toast("Chat id saved."); } else sinkErr.textContent = errMsg(x, "The chat id was not saved."); });
            } } }),
            h("button", { type: "button", cls: "btn alt", text: "Send test message", on: { click: function () {
              api("POST", "/owner/shop/sink-test").then(function (x) { if (x.ok) { sinkErr.textContent = ""; toast("Test sent. Check the counter phone."); } else sinkErr.textContent = errMsg(x, "The test message was not sent."); });
            } } })), sinkErr));
      } else {
        app.appendChild(card(cardHead("Plan"), plan));
      }
    });
  };

  // ---------- navigation ----------
  all("[data-v]").forEach(function (b) { b.addEventListener("click", function () { show(b.dataset.v); window.scrollTo(0, 0); }); });
  $("#more-btn").addEventListener("click", function () { $("#more").hidden = false; });
  $("#more").addEventListener("click", function (e) { if (e.target === $("#more")) $("#more").hidden = true; });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") $("#more").hidden = true; });
  all("[data-signout]").forEach(function (b) { b.addEventListener("click", function () { req("POST", "/auth/logout").then(function () { login(); }); }); });
  refresh().then(function (ok) { if (ok) start(); else login(); }).catch(function () { login("No connection. Check the internet and try again."); });
})();
