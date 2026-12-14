/* Staff order board (PWA). No framework, no build step.
 * - Auth: access token in memory only; refresh cookie (httpOnly) + device cookie do the rest.
 * - Live: SSE with a short ticket; on failure, poll /staff/snapshot every 10 s and keep retrying SSE.
 * - Offline: status changes go into an IndexedDB queue with client-generated UUIDs (= order_events.id),
 *   applied optimistically, flushed when online. Replays are idempotent server-side.
 * - Alert: repeating sound + banner while any order is still "new" (not accepted).
 * All customer text (item notes) is inserted with textContent, never innerHTML. */
(function () {
  "use strict";
  var S = { token: null, snap: null, tab: "orders", queue: [], es: null, pollTimer: null, sseRetry: 0, mode: "off", audio: null, soundOn: false };
  var $ = function (s) { return document.querySelector(s); };
  var app = $("#app");

  // ---------- tiny DOM helper (text only, never HTML) ----------
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === "on") Object.keys(attrs.on).forEach(function (ev) { el.addEventListener(ev, attrs.on[ev]); });
      else if (k === "text") el.textContent = attrs.text;
      else if (k === "cls") el.className = attrs.cls;
      else el.setAttribute(k, attrs[k]);
    });
    for (var i = 2; i < arguments.length; i++) { var c = arguments[i]; if (c != null) el.appendChild(typeof c === "string" ? document.createTextNode(c) : c); }
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function toast(msg) { var t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { t.hidden = true; }, 3500); }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    var a = new Uint8Array(16); crypto.getRandomValues(a); a[6] = a[6] & 15 | 64; a[8] = a[8] & 63 | 128;
    var x = Array.prototype.map.call(a, function (b) { return (b + 256).toString(16).slice(1); }).join("");
    return x.slice(0, 8) + "-" + x.slice(8, 12) + "-" + x.slice(12, 16) + "-" + x.slice(16, 20) + "-" + x.slice(20);
  }

  // ---------- IndexedDB queue ----------
  var dbp = new Promise(function (res, rej) {
    var r = indexedDB.open("staff-board", 1);
    r.onupgradeneeded = function () { r.result.createObjectStore("queue", { keyPath: "action_id" }); };
    r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); };
  });
  function idb(mode, fn) { return dbp.then(function (db) { return new Promise(function (res, rej) { var tx = db.transaction("queue", mode); var out = fn(tx.objectStore("queue")); tx.oncomplete = function () { res(out && out.result); }; tx.onerror = function () { rej(tx.error); }; }); }); }
  function loadQueue() { return idb("readonly", function (s) { return s.getAll(); }).then(function (q) { S.queue = (q || []).sort(function (a, b) { return a.at - b.at; }); drawQueue(); }); }
  function enqueue(a) { S.queue.push(a); drawQueue(); return idb("readwrite", function (s) { s.put(a); }); }
  function dequeue(id) { S.queue = S.queue.filter(function (a) { return a.action_id !== id; }); drawQueue(); return idb("readwrite", function (s) { s.delete(id); }); }
  function drawQueue() { var q = $("#queue"); q.hidden = !S.queue.length; q.textContent = S.queue.length + " waiting to sync"; }

  // ---------- API ----------
  function req(method, url, body, auth) {
    var headers = {}; if (body) headers["content-type"] = "application/json";
    if (auth && S.token) headers.authorization = "Bearer " + S.token;
    return fetch(url, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined, credentials: "same-origin" })
      .then(function (r) { return r.text().then(function (t) { var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {} return { ok: r.ok, status: r.status, body: j }; }); });
  }
  function refresh() {
    return req("POST", "/auth/refresh").then(function (r) { if (r.ok) { S.token = r.body.access_token; return true; } S.token = null; return false; });
  }
  function api(method, url, body) {
    return req(method, url, body, true).then(function (r) {
      if (r.status === 403 && r.body && r.body.error && r.body.error.code === "UPGRADE_REQUIRED") { planOnly(); throw new Error("upgrade"); }
      if (r.status !== 401) return r;
      return refresh().then(function (ok) { if (!ok) { showPin("Please unlock again."); throw new Error("auth"); } return req(method, url, body, true); });
    });
  }

  // Lite plans store no orders: there is no board to show. Say where orders go instead of erroring.
  function planOnly() {
    stopLive(); $("#tabs").hidden = true; $("#logout").hidden = true; $("#alert").hidden = true; stopAlarm(); clear(app);
    app.appendChild(h("div", { cls: "card" }, h("h2", { text: "No order board on this plan" }),
      h("p", { text: "Customer orders arrive as messages on the counter phone. The live board, bills and sold-out switches come with the Full plan." })));
  }

  // ---------- login / setup ----------
  function showPin(msg) {
    stopLive(); S.token = null; $("#tabs").hidden = true; $("#logout").hidden = true; $("#alert").hidden = true; stopAlarm();
    var pin = "", dots = h("div", { cls: "dots", text: "" }), err = h("p", { cls: "err", text: msg || "" });
    function key(d) { return h("button", { type: "button", text: d, on: { click: function () { unlockAudio(); if (pin.length < 8) { pin += d; dots.textContent = "•".repeat(pin.length); } } } }); }
    var pad = h("div", { cls: "pad" });
    "123456789".split("").forEach(function (d) { pad.appendChild(key(d)); });
    pad.appendChild(h("button", { type: "button", cls: "clr", text: "Clear", on: { click: function () { pin = ""; dots.textContent = ""; } } }));
    pad.appendChild(key("0"));
    pad.appendChild(h("button", { type: "button", cls: "ok", text: "Unlock", on: { click: function () {
      if (pin.length < 4) return;
      req("POST", "/auth/staff/pin", { pin: pin }).then(function (r) {
        pin = ""; dots.textContent = "";
        if (r.ok) { S.token = r.body.access_token; startBoard(); return; }
        var code = r.body && r.body.error && r.body.error.code;
        if (code === "DEVICE_NOT_REGISTERED") return showSetup();
        err.textContent = (r.body && r.body.error && r.body.error.message) || "Could not unlock";
      }).catch(function () { err.textContent = "No connection to the server."; });
    } } }));
    clear(app); app.appendChild(h("div", { cls: "pin" }, h("h2", { text: "Enter staff PIN" }), dots, err, pad));
  }

  function showSetup() {
    $("#tabs").hidden = true; $("#logout").hidden = true;
    var email = h("input", { type: "email", autocomplete: "username", placeholder: "Owner email" });
    var pw = h("input", { type: "password", autocomplete: "current-password", placeholder: "Owner password" });
    var label = h("input", { type: "text", maxlength: "60", placeholder: "Name for this tablet, e.g. Counter" });
    var err = h("p", { cls: "err" });
    var btn = h("button", { type: "button", text: "Register this tablet", on: { click: function () {
      err.textContent = ""; btn.disabled = true;
      req("POST", "/auth/owner/login", { email: email.value, password: pw.value }).then(function (r) {
        if (!r.ok) throw new Error((r.body && r.body.error && r.body.error.message) || "Login failed");
        S.token = r.body.access_token;
        return req("POST", "/auth/devices", { label: label.value || "Counter" }, true);
      }).then(function (r) {
        if (!r.ok) throw new Error((r.body && r.body.error && r.body.error.message) || "Could not register");
        // Do not leave the owner's session on a shared tablet.
        return req("POST", "/auth/logout").then(function () { S.token = null; showPin("Tablet registered. Staff can now unlock with the PIN."); });
      }).catch(function (e) { err.textContent = e.message; btn.disabled = false; });
    } } });
    clear(app);
    app.appendChild(h("div", { cls: "form" }, h("h2", { text: "Set up this tablet" }),
      h("p", { cls: "muted", text: "This tablet is not registered yet. The owner signs in once to register it; after that staff use the PIN." }),
      email, pw, label, err, btn));
  }

  // ---------- live data ----------
  function setMode(m) { S.mode = m; $("#conn").className = "dot " + m; $("#conn").title = { live: "Live", poll: "Reconnecting (checking every 10 s)", off: "Offline" }[m]; $("#connl").textContent = { live: "Live", poll: "Reconnecting", off: "Offline" }[m]; }
  function stopLive() { if (S.es) { S.es.close(); S.es = null; } clearInterval(S.pollTimer); S.pollTimer = null; }
  function startBoard() { $("#tabs").hidden = false; $("#logout").hidden = false; loadQueue().then(function () { connect(); flush(); }); }

  function connect() {
    stopLive();
    api("POST", "/staff/events/ticket").then(function (r) {
      if (!r.ok) throw new Error("ticket");
      var es = new EventSource("/staff/events?ticket=" + encodeURIComponent(r.body.ticket));
      S.es = es;
      es.addEventListener("snapshot", function (e) { S.sseRetry = 0; setMode("live"); clearInterval(S.pollTimer); S.pollTimer = null; onSnapshot(JSON.parse(e.data)); });
      es.addEventListener("reauth", function () { connect(); });
      es.addEventListener("revoked", function () { stopLive(); showPin("This tablet was removed by the owner."); });
      es.onerror = function () { es.close(); S.es = null; fallback(); };
    }).catch(function (e) { if (e.message !== "auth") fallback(); });
  }
  function fallback() {
    setMode(navigator.onLine ? "poll" : "off");
    if (!S.pollTimer) { poll(); S.pollTimer = setInterval(poll, 10000); }
    var wait = Math.min(30000, 3000 * Math.pow(2, S.sseRetry++));
    clearTimeout(fallback.t); fallback.t = setTimeout(function () { if (!S.es && S.token) connect(); }, wait);
  }
  function poll() {
    api("GET", "/staff/snapshot").then(function (r) { if (r.ok) { onSnapshot(r.body); if (S.mode === "off") setMode("poll"); } })
      .catch(function () { setMode("off"); });
  }
  function onSnapshot(s) { S.snap = s; S.skew = Date.parse(s.server_time) - Date.now(); render(); flush(); }

  // ---------- actions (offline-first) ----------
  function act(order, to, reason) {
    var a = { action_id: uuid(), order_id: order.id, from: effective(order).status, to: to, reason: reason, at: Date.now() };
    enqueue(a).then(function () { render(); flush(); });
  }
  var flushing = false;
  function flush() {
    if (flushing || !S.queue.length || !S.token) return;
    flushing = true;
    var a = S.queue[0];
    api("POST", "/staff/orders/" + a.order_id + "/transition", { action_id: a.action_id, from: a.from, to: a.to, reason: a.reason })
      .then(function (r) {
        if (r.ok) return dequeue(a.action_id);
        if (r.status >= 400 && r.status < 500) {
          toast((r.body && r.body.error && r.body.error.message) || "That change was not saved.");
          return dequeue(a.action_id);
        }
        throw new Error("retry");
      })
      .then(function () { flushing = false; render(); flush(); })
      .catch(function () { flushing = false; setTimeout(flush, 5000); });
  }
  window.addEventListener("online", function () { flush(); if (!S.es && S.token) connect(); });
  window.addEventListener("offline", function () { setMode("off"); });

  // Snapshot + not-yet-synced local actions = what the screen shows.
  function effective(o) {
    var st = o.status, queued = false;
    S.queue.forEach(function (a) { if (a.order_id === o.id) { st = a.to; queued = true; } });
    return { status: st, queued: queued };
  }

  // ---------- render ----------
  var seen = {}, seenReady = false;
  function render() {
    if (!S.snap || $("#tabs").hidden) return;
    clear(app);
    if (S.tab === "menu") return renderMenu();
    if (S.tab === "bills") return renderBills();
    var cols = { pending: [], preparing: [], done: [] };
    S.snap.orders.forEach(function (o) { var e = effective(o); (e.status === "pending" ? cols.pending : e.status === "preparing" ? cols.preparing : cols.done).push(o); });
    cols.done.sort(function (a, b) { return (b.completed_at || "").localeCompare(a.completed_at || ""); });
    app.appendChild(h("div", { cls: "cols" },
      column("New", cols.pending, "No new orders"), column("Preparing", cols.preparing, "Nothing cooking"), column("Done in the last 3 hours", cols.done.slice(0, 15), "")));
    seenReady = true;
    alarm(cols.pending.length);
  }
  function column(title, list, empty) {
    var c = h("section", { cls: "col col-" + title.split(" ")[0].toLowerCase() }, h("h2", null, h("span", { text: title }), h("span", { cls: "cnt", text: String(list.length) })));
    if (!list.length && empty) c.appendChild(h("div", { cls: "empty", text: empty }));
    list.forEach(function (o) { c.appendChild(card(o)); });
    return c;
  }
  function ageText(o) { var m = Math.max(0, Math.floor((Date.now() + (S.skew || 0) - Date.parse(o.created_at)) / 60000)); return m < 1 ? "now" : m + " min"; }
  function card(o) {
    var e = effective(o), st = e.status, done = st === "served" || st === "cancelled";
    var age = h("span", { cls: "age" + (!done && Date.now() + (S.skew || 0) - Date.parse(o.created_at) > 15 * 60000 ? " late" : ""), text: done ? (st === "served" ? "Served" : "Cancelled") : ageText(o) });
    // The board redraws whole; only a ticket that is new or just changed column animates in.
    var key = o.id + ":" + st, fresh = seenReady && !seen[key]; seen[key] = 1;
    var el = h("article", { cls: "card " + st + (e.queued ? " queued" : "") + (done ? " done" : "") + (fresh ? " fresh" : "") },
      h("div", { cls: "head" }, h("span", { cls: "code", text: o.short_code }), h("span", { cls: "tbl", text: "Table " + o.table }), age));
    if (done) return el;
    var ul = h("ul", { cls: "items" });
    o.items.forEach(function (i) { ul.appendChild(h("li", null, i.qty + " × " + i.name_snapshot, i.note ? h("span", { cls: "n", text: "↳ " + i.note }) : null)); });
    el.appendChild(ul);
    var acts = h("div", { cls: "acts" });
    if (st === "pending") acts.appendChild(h("button", { type: "button", cls: "go", text: "Accept", on: { click: function () { act(o, "preparing"); } } }));
    if (st === "preparing") acts.appendChild(h("button", { type: "button", cls: "serve", text: "Served", on: { click: function () { act(o, "served"); } } }));
    acts.appendChild(h("button", { type: "button", cls: "cancel", text: "Cancel", on: { click: function () { askReason(o); } } }));
    el.appendChild(acts);
    if (e.queued) el.appendChild(h("p", { cls: "muted", text: "Saved on this tablet, will sync when online." }));
    return el;
  }
  // In-app confirm, styled like the rest of the board (the browser's confirm() shows "localhost says").
  // onYes runs inside the tap itself, so it may open a new tab without the popup blocker stopping it.
  function ask(title, text, yes, onYes) {
    var d = h("dialog", { cls: "dlg" });
    function shut() { d.close(); d.remove(); }
    d.appendChild(h("h3", { text: title }));
    if (text) d.appendChild(h("p", { cls: "muted", text: text }));
    d.appendChild(h("div", { cls: "dlg-acts" },
      h("button", { type: "button", cls: "no", text: "Not yet", on: { click: shut } }),
      h("button", { type: "button", cls: "yes", text: yes, on: { click: function () { shut(); onYes(); } } })));
    d.addEventListener("cancel", function () { d.remove(); });
    document.body.appendChild(d); d.showModal();
    d.querySelector(".yes").focus();
  }
  function askReason(o) {
    var d = h("dialog");
    function pick(r) { d.close(); d.remove(); act(o, "cancelled", r); }
    d.appendChild(h("h3", { text: "Cancel order " + o.short_code + "?" }));
    d.appendChild(h("p", { cls: "muted", text: "The owner sees every cancellation and its reason." }));
    ["Customer changed their mind", "Item out of stock", "Duplicate order"].forEach(function (r) { d.appendChild(h("button", { type: "button", text: r, on: { click: function () { pick(r); } } })); });
    var other = h("div", { cls: "other" }), inp = h("input", { type: "text", maxlength: "140", placeholder: "Type the reason", "aria-label": "Reason for cancelling" }), oerr = h("p", { cls: "err" });
    other.hidden = true;
    other.appendChild(inp); other.appendChild(oerr);
    other.appendChild(h("button", { type: "button", cls: "yes", text: "Cancel with this reason", on: { click: function () {
      var r = inp.value.trim();
      if (r.length < 3) { oerr.textContent = "Write a few words so the owner knows why."; inp.focus(); return; }
      pick(r);
    } } }));
    d.appendChild(h("button", { type: "button", text: "Other reason…", on: { click: function (ev) { ev.currentTarget.hidden = true; other.hidden = false; inp.focus(); } } }));
    d.appendChild(other);
    d.appendChild(h("button", { type: "button", cls: "danger", text: "Keep the order", on: { click: function () { d.close(); d.remove(); } } }));
    d.addEventListener("cancel", function () { d.remove(); });
    document.body.appendChild(d); d.showModal();
  }
  function renderMenu() {
    var wrap = h("div", { cls: "menu" }), cat = null;
    wrap.appendChild(h("p", { cls: "muted", text: "Tap to mark a dish sold out. Customers cannot order sold-out dishes." }));
    S.snap.menu.forEach(function (m) {
      if (m.category !== cat) { cat = m.category; wrap.appendChild(h("h3", { text: cat })); }
      wrap.appendChild(h("div", { cls: "mi" }, h("span", { text: m.name }),
        h("button", { type: "button", cls: m.available ? "on" : "off", text: m.available ? "Available" : "Sold out", on: { click: function (ev) {
          var b = ev.currentTarget; b.disabled = true;
          api("POST", "/staff/menu/" + m.id + "/availability", { available: !m.available }).then(function (r) {
            if (r.ok) { m.available = r.body.item.available; render(); } else { toast("Could not change it. Try again."); b.disabled = false; }
          }).catch(function () { toast("Needs a connection."); b.disabled = false; });
        } } })));
    });
    app.appendChild(wrap);
  }

  // ---------- bills (settlement; separate from the kitchen flow) ----------
  function openDoc(sessionId, kind, tab) {
    // Documents need the Bearer token, so fetch -> blob -> open. The tab must be opened during the
    // tap itself (or passed in from one): browsers block tabs opened after a network wait.
    var w = tab || window.open("", "_blank");
    var url = "/staff/sessions/" + sessionId + "/bill." + kind;
    return fetch(url, { headers: { authorization: "Bearer " + S.token } }).then(function (r) {
      if (!r.ok) throw new Error("print");
      return r.blob();
    }).then(function (b) {
      if (kind === "escpos") {
        // Android thermal printing via the RawBT app, which accepts base64 ESC/POS.
        return new Promise(function (res) { var fr = new FileReader(); fr.onload = function () { if (w) w.close(); location.href = "rawbt:base64," + String(fr.result).split(",")[1]; res(); }; fr.readAsDataURL(b); });
      }
      var u = URL.createObjectURL(b); if (w) w.location = u; else location.href = u;
    }).catch(function () { if (w) w.close(); toast("Could not open the bill."); });
  }
  // Same keys and order as src/billing/paymentApps.ts.
  var APPS = [["mbob", "mBoB"], ["mpay", "BNB mPay"], ["tbank", "T Bank"], ["dk", "DK Bank"], ["bdbl", "BDBL"], ["dpnb", "Druk PNB"], ["other_app", "Another app"]];
  // Runs inside the tap that confirmed payment, so the receipt tab is not blocked as a popup.
  function closeBill(s, body) {
    var tab = window.open("", "_blank");
    api("POST", "/staff/sessions/" + s.id + "/close", body).then(function (r) {
      if (!r.ok) { if (tab) tab.close(); return toast((r.body && r.body.error && r.body.error.message) || "Could not close the bill."); }
      toast((r.body.document.number ? "Invoice " + r.body.document.number : "Bill") + " issued: Nu " + r.body.document.total);
      openDoc(s.id, "pdf", tab);
    }).catch(function () { if (tab) tab.close(); toast("Needs a connection to close a bill."); });
  }
  function payBill(s, method) {
    var how = { cash: "cash", other: "another method" }[method];
    ask("Table " + s.table + " paid Nu " + s.total_so_far + "?", "Paid by " + how + ". This closes the bill and issues the receipt, and it cannot be undone here.", "Yes, paid", function () {
      closeBill(s, { payment_method: method });
    });
  }
  // Online: tapping the app the customer paid with is the confirmation, so it stays two taps like cash.
  function payOnline(s) {
    var d = h("dialog", { cls: "apps" });
    function shut() { d.close(); d.remove(); }
    d.appendChild(h("h3", { text: "Table " + s.table + " paid Nu " + s.total_so_far + " online" }));
    d.appendChild(h("p", { cls: "muted", text: "Check the payment on the customer's screen, then tap the app they paid with. This closes the bill and issues the receipt." }));
    var grid = h("div", { cls: "app-grid" });
    APPS.forEach(function (a) {
      grid.appendChild(h("button", { type: "button", cls: a[0] === "other_app" ? "wide" : "", text: a[1], on: { click: function () { shut(); closeBill(s, { payment_method: "online", payment_app: a[0] }); } } }));
    });
    d.appendChild(grid);
    d.appendChild(h("button", { type: "button", cls: "danger", text: "Not yet", on: { click: shut } }));
    d.addEventListener("cancel", function () { d.remove(); });
    document.body.appendChild(d); d.showModal();
  }
  function renderBills() {
    var wrap = h("div", { cls: "cols bills" });
    var list = (S.snap.sessions || []);
    if (!list.length) wrap.appendChild(h("div", { cls: "empty", text: "No open bills." }));
    list.forEach(function (s) {
      var busy = s.in_kitchen > 0, empty = Number(s.total_so_far) === 0;
      var c = h("article", { cls: "card" },
        h("div", { cls: "head" }, h("span", { cls: "tbl", text: "Table " + s.table }), h("span", { cls: "age", text: s.orders + " order" + (s.orders === 1 ? "" : "s") })),
        h("p", { cls: "code", text: "Nu " + s.total_so_far }),
        busy ? h("p", { cls: "err", text: s.in_kitchen + " still in the kitchen: serve or cancel before payment." }) : null);
      var acts = h("div", { cls: "acts" });
      acts.appendChild(h("button", { type: "button", cls: "cancel", text: "Print bill", on: { click: function () { openDoc(s.id, "pdf"); } } }));
      acts.appendChild(h("button", { type: "button", cls: "cancel", text: "Thermal", on: { click: function () { openDoc(s.id, "escpos"); } } }));
      c.appendChild(acts);
      if (empty && !busy) {
        c.appendChild(h("div", { cls: "acts" }, h("button", { type: "button", cls: "cancel", text: "Void (nothing served)", on: { click: function () {
          api("POST", "/staff/sessions/" + s.id + "/void", {}).then(function (r) { toast(r.ok ? "Voided." : (r.body && r.body.error && r.body.error.message) || "Could not void."); });
        } } })));
      } else {
        var pay = h("div", { cls: "acts" });
        [["cash", "Paid: Cash"], ["online", "Paid online"], ["other", "Other"]].forEach(function (m) {
          var b = h("button", { type: "button", cls: m[0] === "other" ? "cancel" : "go", text: m[1], on: { click: function () { if (m[0] === "online") payOnline(s); else payBill(s, m[0]); } } });
          if (busy) b.disabled = true;
          pay.appendChild(b);
        });
        c.appendChild(pay);
      }
      wrap.appendChild(c);
    });
    app.appendChild(wrap);
  }

  // ---------- alert: repeats until every new order is accepted or cancelled ----------
  function unlockAudio() {
    if (S.audio) return;
    try { S.audio = new (window.AudioContext || window.webkitAudioContext)(); S.audio.resume(); S.soundOn = true; $("#sound").hidden = true; } catch (e) {}
  }
  document.addEventListener("pointerdown", unlockAudio, { capture: true });
  function beep() {
    if (!S.audio) { $("#sound").hidden = false; return; }
    var t = S.audio.currentTime;
    [0, 0.3].forEach(function (off) {
      var o = S.audio.createOscillator(), g = S.audio.createGain();
      o.frequency.value = 880; o.type = "square"; g.gain.setValueAtTime(0.0001, t + off);
      g.gain.exponentialRampToValueAtTime(0.6, t + off + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.22);
      o.connect(g); g.connect(S.audio.destination); o.start(t + off); o.stop(t + off + 0.25);
    });
    if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  }
  var alarmTimer = null;
  function alarm(n) {
    var a = $("#alert");
    if (!n) { stopAlarm(); return; }
    a.hidden = false; a.textContent = n === 1 ? "1 new order waiting" : n + " new orders waiting";
    document.title = "(" + n + ") New order!";
    if (!alarmTimer) { beep(); alarmTimer = setInterval(beep, 3000); }
  }
  function stopAlarm() { clearInterval(alarmTimer); alarmTimer = null; $("#alert").hidden = true; document.title = "Order board"; }

  // ---------- chrome ----------
  document.querySelectorAll("#tabs [data-tab]").forEach(function (b) {
    b.addEventListener("click", function () { S.tab = b.dataset.tab; document.querySelectorAll("#tabs [data-tab]").forEach(function (x) { x.classList.toggle("on", x === b); }); render(); });
  });
  $("#logout").addEventListener("click", function () { req("POST", "/auth/logout").then(function () { showPin(); }); });
  setInterval(function () { if (S.tab === "orders") render(); }, 30000); // keep ages fresh
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/staff/sw.js", { scope: "/staff/" }).catch(function () {});

  refresh().then(function (ok) { if (ok) startBoard(); else showPin(); }).catch(function () { showPin("Offline. Connect to unlock."); });
})();
