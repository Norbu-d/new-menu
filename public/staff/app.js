/* Staff order board (PWA). No framework, no build step.
 * - Auth: access token in memory only; refresh cookie (httpOnly) + device cookie do the rest.
 * - Live: SSE with a short ticket; on failure, poll /staff/snapshot every 10 s and keep retrying SSE.
 * - Offline: status changes go into an IndexedDB queue with client-generated UUIDs (= order_events.id),
 *   applied optimistically, flushed when online. Replays are idempotent server-side.
 * - Alert: one ding per new order; a reminder every 30 s once one has waited 2 minutes.
 * - Updates: an open board notices a new version and reloads itself when nothing is in progress.
 * All customer text (item notes) is inserted with textContent, never innerHTML. */
(function () {
  "use strict";
  var VERSION = "staff-shell-v30"; // same as CACHE in sw.js
  var S = { token: null, snap: null, tab: "orders", queue: [], es: null, pollTimer: null, sseRetry: 0, mode: "off", audio: null, soundOn: false };
  var $ = function (s) { return document.querySelector(s); };
  var app = $("#app");

  var upd = { want: null, since: 0, touch: Date.now(), hold: 0, going: false }, back = {};
  try { back = JSON.parse(sessionStorage.getItem("board-back") || "{}"); sessionStorage.removeItem("board-back"); } catch (e) {}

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
  function toast(msg, ms) { var t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { t.hidden = true; }, ms || 3500); }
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
  var inflight = 0;
  function counted(p) { inflight++; var end = function () { inflight--; }; p.then(end, end); return p; }
  function req(method, url, body, auth) {
    var headers = {}; if (body) headers["content-type"] = "application/json";
    if (auth && S.token) headers.authorization = "Bearer " + S.token;
    return counted(fetch(url, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined, credentials: "same-origin" })
      .then(function (r) { return r.text().then(function (t) { var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {} return { ok: r.ok, status: r.status, body: j }; }); }));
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
    stopLive(); S.token = null; drawnTab = ""; $("#paused").hidden = true; $("#closed").hidden = true; $("#shut").hidden = true; $("#tabs").hidden = true; drawInstall(); $("#logout").hidden = true; $("#alert").hidden = true; stopAlarm();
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
        if (r.ok) { S.token = r.body.access_token; greet = true; startBoard(); return; }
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
  function startBoard() { $("#tabs").hidden = false; drawInstall(); $("#logout").hidden = false; topHeight(); loadQueue().then(function () { connect(); flush(); }); }

  function connect() {
    stopLive();
    api("POST", "/staff/events/ticket").then(function (r) {
      if (!r.ok) throw new Error("ticket");
      var es = new EventSource("/staff/events?ticket=" + encodeURIComponent(r.body.ticket));
      S.es = es;
      es.addEventListener("snapshot", function (e) { S.sseRetry = 0; if (S.mode !== "live") setTimeout(checkUpdate, 3000); setMode("live"); clearInterval(S.pollTimer); S.pollTimer = null; onSnapshot(JSON.parse(e.data)); });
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
  function onSnapshot(s) {
    // A ticket that was New and is now cancelled without this tablet doing it: the guest took it
    // back (or another tablet did). Say so, in case the cook already started it.
    if (S.snap) {
      var was = {};
      allOrders(S.snap).forEach(function (o) { if (effective(o).status === "pending") was[o.id] = o; });
      allOrders(s).forEach(function (o) {
        var mine = S.queue.some(function (a) { return a.order_id === o.id; });
        if (was[o.id] && o.status === "cancelled" && !mine && !(P && P.did[o.id])) toast("Order #" + o.short_code + " for " + (o.pickup ? o.name : "table " + o.table) + " was cancelled. Do not make it.", 10000);
      });
    }
    // A guest's phone said "new guest": the earlier bill is still to be paid, and its guests may be leaving.
    if (S.snap) s.sessions.forEach(function (b) {
      var old = S.snap.sessions.filter(function (x) { return x.id === b.id; })[0];
      if (b.set_aside && old && !old.set_aside && !splitting && currentBill(s, b)) toast("New guests at table " + b.table + ". The earlier bill of " + money(b.total_so_far) + " is not paid yet.", 10000);
    });
    // A snapshot read just before this tablet's last tap was saved does not know about it yet. Keep the
    // tap, or the ticket jumps back to its old lane for a moment and gets tapped twice.
    var asOf = Date.parse(s.server_time);
    s.orders.forEach(function (o) { var k = acked[o.id]; if (k && asOf < k.at && o.status === k.from) stamp(o, k.to, k.iso); });
    Object.keys(acked).forEach(function (id) { if (asOf >= acked[id].at) delete acked[id]; });
    // What did not change keeps its old object, so the tickets and rows drawn from it stay valid.
    function keep(was, now, k) {
      var old = {}; was[k].forEach(function (x) { old[x.id] = x; });
      now[k] = now[k].map(function (x) { var o = old[x.id]; return o && JSON.stringify(o) === JSON.stringify(x) ? o : x; });
    }
    if (S.snap) ["orders", "sessions", "menu"].forEach(function (k) { keep(S.snap, s, k); });
    if (S.snap && S.snap.pickup && s.pickup) keep(S.snap.pickup, s.pickup, "orders");
    if (S.snap && S.snap.phone && s.phone) keep(S.snap.phone, s.phone, "orders");
    S.snap = s; S.skew = Date.parse(s.server_time) - Date.now(); render(); alarm(); flush();
  }

  // ---------- actions (offline-first) ----------
  function act(order, to, reason) {
    var a = { action_id: uuid(), order_id: order.id, from: effective(order).status, to: to, reason: reason, at: Date.now() };
    // Move the ticket in the same tap; saving it on the tablet and sending it follow.
    var saved = enqueue(a); render(); saved.then(flush, flush);
  }
  var flushing = false;
  function flush() {
    if (flushing || !S.queue.length || !S.token) return;
    flushing = true;
    var a = S.queue[0];
    api("POST", "/staff/orders/" + a.order_id + "/transition", { action_id: a.action_id, from: a.from, to: a.to, reason: a.reason })
      .then(function (r) {
        if (r.ok) { applyLocal(a, r.body.saved_at); return dequeue(a.action_id); }
        if (r.status >= 400 && r.status < 500) {
          toast((r.body && r.body.error && r.body.error.message) || "That change was not saved.");
          return dequeue(a.action_id);
        }
        throw new Error("retry");
      })
      .then(function () { flushing = false; render(); flush(); })
      .catch(function () { flushing = false; setTimeout(flush, 5000); });
  }
  // Keep a saved change on screen until the server's next snapshot arrives. Without this the ticket
  // jumped back to its old lane for a moment between the reply and the snapshot.
  var acked = {};
  function stamp(o, to, iso) { o.status = to; if (to === "preparing") o.accepted_at = iso; else o.completed_at = iso; }
  function applyLocal(a, now) {
    var at = Date.parse(now);
    acked[a.order_id] = { from: a.from, to: a.to, at: at, iso: now };
    var o = S.snap && S.snap.orders.filter(function (x) { return x.id === a.order_id; })[0];
    if (o) stamp(o, a.to, now);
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
  // Kitchen view: a narrow "New" column (accept or cancel) beside a wide "Cooking" grid, oldest
  // first in both. A strip on top adds up every dish still to cook. Finished tickets sit behind a
  // toggle so they never push live ones off the screen.
  // Only what changed is redrawn. A ticket that is the same stays the very same element, so a tap that
  // lands while another order arrives is never lost, and a slow tablet has little to do.
  var seen = {}, seenReady = false, drawn = {}, board = null, drawnTab = "";
  function reuse(key, o, sig, make) {
    var c = drawn[key];
    if (!c || c.o !== o || c.sig !== sig) c = drawn[key] = { o: o, sig: sig, el: make() };
    c.used = true;
    return c.el;
  }
  // Pickup orders (D-33) live in pickup.js. Without them S.snap.pickup is missing and none of it runs.
  function allOrders(snap) {
    if (!snap.pickup) return snap.orders;
    snap.pickup.orders.forEach(function (o) { o.pickup = true; });
    // A phone order (D-38) is a new ticket from the moment the kitchen has to know about it.
    var phone = snap.phone && T ? T.due() : [];
    return snap.orders.concat(snap.pickup.orders, phone).sort(function (a, b) { return a.created_at.localeCompare(b.created_at); });
  }
  function who(o) { return o.pickup ? o.name : "Table " + o.table; }
  // Make `parent` hold exactly `nodes`, in order, without touching the ones already in place.
  function place(parent, nodes) {
    Array.prototype.slice.call(parent.childNodes).forEach(function (n) { if (nodes.indexOf(n) < 0) parent.removeChild(n); });
    var at = parent.firstChild;
    nodes.forEach(function (n) { if (n === at) at = at.nextSibling; else parent.insertBefore(n, at); });
  }
  function money(v) { var n = Number(v); return "Nu " + n.toLocaleString("en-IN", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }); }
  function render() {
    if (!S.snap || $("#tabs").hidden) return;
    $("#paused").hidden = !S.snap.paused;
    drawClosed();
    var tab = $("#tabs [data-tab=phone]"), calls = S.snap.phone ? T.count() : 0;
    tab.hidden = !S.snap.phone; tab.textContent = calls ? "Phone " + calls : "Phone";
    if (S.tab === "phone" && !S.snap.phone) S.tab = "orders";
    if (S.tab !== "orders") {
      var sig = S.tab + (S.tab === "phone" ? T.sig() : "") + JSON.stringify(S.tab === "bills" ? S.snap.sessions : [S.snap.menu, S.tab === "counter" ? [sale, S.snap.paused] : 0]);
      if (sig === drawnTab && app.firstChild) return;
      drawnTab = sig; board = null; clear(app);
      if (S.tab === "phone") return T.render(app);
      return S.tab === "menu" ? renderMenu() : S.tab === "bills" ? renderBills() : renderCounter();
    }
    drawnTab = "";
    var pending = [], held = [], cooking = [], ready = [], done = [], pick = !!S.snap.pickup;
    allOrders(S.snap).forEach(function (o) { var st = effective(o).status; (st === "pending" ? (o.held ? held : pending) : st === "preparing" ? (pick && P.readyAt(o) ? ready : cooking) : done).push(o); });
    done.sort(function (a, b) { return (b.completed_at || "").localeCompare(a.completed_at || ""); });
    // Tickets per bill (two groups can share a table), so the cook knows to send them out together.
    var perTable = {};
    pending.concat(cooking).sort(function (a, b) { return a.created_at.localeCompare(b.created_at); })
      .forEach(function (o) { if (!o.pickup) (perTable[o.session_id] = perTable[o.session_id] || []).push(o.id); });
    var ctx = { perTable: perTable };
    if (!board || !app.contains(board.el) || board.pick !== pick) {
      board = { fresh: lane("New", "new"), cook: lane("Cooking", "cook"), ready: pick ? lane("Ready to collect", "ready", "Ready") : null, done: lane(pick ? "Done" : "Served", "done"), pick: pick, strip: null, stripSig: "" };
      // On a phone the lanes are stacked: these jump to one, and count what is in it.
      board.jump = h("div", { cls: "jump" + (pick ? " four" : ""), role: "group", "aria-label": "Go to" }, board.fresh.jump, board.cook.jump, pick ? board.ready.jump : null, board.done.jump);
      board.el = h("div", { cls: "kds" + (pick ? " both" : "") }, board.fresh.el, board.cook.el, pick ? board.ready.el : null, board.done.el);
      clear(app); app.appendChild(board.jump); app.appendChild(board.el);
    }
    Object.keys(drawn).forEach(function (k) { drawn[k].used = false; });
    drawStrip(pending.concat(cooking));
    drawLater(held);
    fillLane(board.fresh, pending.map(function (o) { return ticket(o, ctx); }), pending.length, "No new orders");
    fillLane(board.cook, cooking.map(function (o) { return ticket(o, ctx); }), cooking.length, pending.length ? "Accept a new order to start it" : "Nothing cooking");
    if (pick) fillLane(board.ready, ready.map(function (o) { return ticket(o, ctx); }), ready.length, "Nothing waiting");
    var last = done.slice(0, 30);
    fillLane(board.done, last.map(doneRow), last.filter(function (o) { return effective(o).status === "served"; }).length, "Nothing served yet");
    Object.keys(drawn).forEach(function (k) { if (!drawn[k].used) delete drawn[k]; });
    // Width follows the work: whichever lane holds more tickets gets more columns, and an empty
    // lane shrinks to a narrow strip instead of holding a ticket's width for nothing.
    [pending.length, cooking.length].concat(pick ? [ready.length] : []).forEach(function (n, k) {
      var el = board.el.children[k];
      el.style.flexGrow = String(n ? Math.min(n, 4) : 0);
      el.classList.toggle("idle", !n);
    });
    seenReady = true;
    alarm();
  }
  function drawStrip(live) {
    var sig = JSON.stringify(live.map(function (o) { return o.items.map(function (i) { return [i.name_snapshot, i.qty]; }); }));
    if (board.strip && board.stripSig === sig) return;
    var next = allDay(live), old = board.strip, at = old ? old.querySelector(".ad-list").scrollLeft : 0;
    if (old) app.replaceChild(next, old); else app.insertBefore(next, board.jump);
    if (at) next.querySelector(".ad-list").scrollLeft = at; // stay where the cook had scrolled it
    board.strip = next; board.stripSig = sig;
  }
  // Drinks first (D-41): food on hold. It is not cooked yet, so it stays out of New, the alarm and "To cook",
  // but always in sight, so nobody forgets it. It goes to New by itself when the guest asks for it.
  var ASK_MS = 30 * 60000;
  function drawLater(held) {
    if (!board.later) { board.later = h("section", { cls: "later", "aria-label": "Food for later" }, h("h2", null, h("span", { text: "Food for later" }), h("span", { cls: "cnt" })), h("div", { cls: "later-body" })); app.insertBefore(board.later, board.jump); }
    board.later.hidden = !held.length;
    board.later.querySelector(".cnt").textContent = String(held.length);
    place(board.later.querySelector(".later-body"), held.map(function (o) {
      var el = reuse("h" + o.id, o, "", function () { return laterRow(o); }), s = el.querySelector(".lt-st");
      var out = o.drinks_out_at ? Date.now() + (S.skew || 0) - Date.parse(o.drinks_out_at) : -1, ask = out >= ASK_MS;
      var txt = out < 0 ? "Drinks not served yet" : "Drinks served " + (out < 60000 ? "just now" : Math.floor(out / 60000) + " min ago") + (ask ? ". Ask if they want the food." : "");
      if (s.textContent !== txt) s.textContent = txt;
      el.classList.toggle("ask", ask);
      return el;
    }));
  }
  function laterRow(o) {
    var dishes = h("div", { cls: "lt-items" });
    o.items.forEach(function (i) { if (i.qty > 0) dishes.appendChild(h("button", { type: "button", "aria-label": i.qty + " " + i.name_snapshot + ". Tap to remove", on: { click: function () { askRemove(o, i); } } }, h("b", { text: i.qty + "×" }), " " + i.name_snapshot + (i.note ? " (" + i.note + ")" : ""))); });
    return h("article", { cls: "lt" },
      h("div", { cls: "lt-head" }, h("b", { text: "Table " + o.table }), h("span", { cls: "oid", text: "#" + o.short_code }), h("span", { cls: "lt-st" })),
      dishes,
      h("div", { cls: "acts" }, h("button", { type: "button", cls: "go", text: "Start food", on: { click: function () { act(o, "preparing"); } } }),
        h("button", { type: "button", cls: "more", "aria-label": "More for order " + o.short_code, text: "⋯", on: { click: function () { askReason(o); } } })));
  }
  function holdFood(o) {
    api("POST", "/staff/orders/" + o.id + "/drinks-first", {}).then(function (r) {
      toast(r.ok ? "Drinks first for table " + o.table + ". The food waits as #" + r.body.short_code + "." : errText(r, "Nothing was changed. Try again."), 6000);
    }).catch(function (e) { if (e.message !== "auth" && e.message !== "upgrade") toast("Needs a connection. Nothing was changed."); });
  }
  function allDay(live) {
    var food = {}, drinks = {};
    live.forEach(function (o) { o.items.forEach(function (i) { if (i.qty > 0) { var m = i.drink ? drinks : food; m[i.name_snapshot] = (m[i.name_snapshot] || 0) + i.qty; } }); });
    var strip = h("div", { cls: "allday", role: "region", "aria-label": "Dishes still to cook" });
    var list = h("div", { cls: "ad-list" });
    function chips(m, cls) {
      Object.keys(m).sort(function (a, b) { return m[b] - m[a] || a.localeCompare(b); })
        .forEach(function (k) { list.appendChild(h("span", { cls: "ad " + cls }, h("b", { text: String(m[k]) }), " " + k)); });
    }
    chips(food, "food"); chips(drinks, "drink");
    if (!list.firstChild) list.appendChild(h("span", { cls: "ad-none", text: "Nothing to cook right now" }));
    strip.appendChild(h("span", { cls: "ad-lbl", text: "To cook" }));
    strip.appendChild(list);
    return strip;
  }
  function lane(title, key, short) {
    var l = { cnt: h("span", { cls: "cnt" }), body: h("div", { cls: "lane-body" }), none: h("div", { cls: "empty" }), n: h("b") };
    l.el = h("section", { cls: "lane lane-" + key }, h("h2", null, h("span", { text: title }), l.cnt), l.body);
    l.jump = h("button", { type: "button", cls: "j-" + key, on: { click: function () { l.el.scrollIntoView({ block: "start" }); } } }, (short || title) + " ", l.n);
    return l;
  }
  function fillLane(l, nodes, count, empty) {
    l.cnt.textContent = l.n.textContent = String(count);
    l.none.textContent = empty;
    place(l.body, nodes.length ? nodes : [l.none]);
  }
  function ticket(o, ctx) {
    var e = effective(o), mine = o.pickup ? [] : ctx.perTable[o.session_id] || [];
    // A ticket also changes when the guest is called, while a pickup step is being sent, and when the ring is switched.
    var call = S.snap.pickup ? [P.readyAt(o), P.isBusy(o), S.snap.pickup.ring_tables] : 0;
    var el = reuse("t" + o.id, o, JSON.stringify([o, e, call, S.snap.phone ? T.isBusy(o) : 0]), function () { return o.phone_wait ? T.card(o) : o.pickup ? P.card(o) : card(o); });
    var many = el.querySelector(".multi"), nth = (mine.indexOf(o.id) + 1) + " of " + mine.length;
    many.hidden = mine.length < 2;
    if (many.textContent !== nth) { many.textContent = nth; many.title = "This table has " + mine.length + " tickets open"; }
    var m = ageMin(o), age = el.querySelector(".age"), cls = "age" + (m >= 15 ? " late" : m >= 10 ? " slow" : "");
    if (age.className !== cls) age.className = cls;
    if (age.textContent !== ageText(o)) age.textContent = ageText(o);
    return el;
  }
  function ageMin(o) { return Math.max(0, Math.floor((Date.now() + (S.skew || 0) - Date.parse(o.created_at)) / 60000)); }
  function ageText(o) { var m = ageMin(o); return m < 1 ? "now" : m + " min"; }
  function card(o) {
    var e = effective(o), st = e.status, age = h("span", { cls: "age" });
    // Only a ticket that is new or just changed lane animates in.
    var key = o.id + ":" + st, fresh = seenReady && !seen[key]; seen[key] = 1;
    var el = h("article", { cls: "card " + st + (e.queued ? " queued" : "") + (fresh ? " fresh" : "") },
      h("div", { cls: "head" },
        h("span", { cls: "tbl" }, h("small", { text: "Table" }), " " + o.table),
        h("span", { cls: "multi", hidden: "" }),
        h("span", { cls: "meta" }, age, h("span", { cls: "oid", text: "#" + o.short_code }))));
    // Food first, in the order it was written; drinks last and quieter, since the bar or the
    // counter usually pours them. A line the guest took back stays visible, struck through.
    var ul = h("ul", { cls: "items" });
    var lines = o.items.slice().sort(function (a, b) { return (a.drink ? 1 : 0) - (b.drink ? 1 : 0); });
    var canEdit = (st === "pending" || st === "preparing") && !e.queued;
    lines.forEach(function (i) {
      var gone = i.qty === 0;
      var txt = h("span", { cls: "it" }, h("b", { cls: "q", text: (gone ? i.removed_qty : i.qty) + "×" }), " " + i.name_snapshot,
        i.removed_qty && !gone ? h("span", { cls: "rm", text: "(" + i.removed_qty + " removed)" }) : null,
        gone ? h("span", { cls: "rm", text: "removed" }) : null);
      var row = canEdit && !gone
        ? h("button", { type: "button", cls: "line", "aria-label": i.qty + " " + i.name_snapshot + ". Tap to remove", on: { click: function () { askRemove(o, i); } } }, txt)
        : h("div", { cls: "line" }, txt);
      ul.appendChild(h("li", { cls: (i.drink ? "drink" : "food") + (gone ? " gone" : "") }, row, i.note && !gone ? h("span", { cls: "n", text: i.note }) : null));
    });
    el.appendChild(ul);
    if (o.food_waits) el.appendChild(h("p", { cls: "waits-note", text: "Drinks first. The food waits as #" + o.food_waits + "." }));
    if (o.phone) el.appendChild(h("div", { cls: "ph-facts" }, h("b", { text: "Phone order, " + o.phone.name }), o.phone.note ? h("span", { cls: "n", text: o.phone.note }) : null));
    var acts = h("div", { cls: "acts" });
    if (st === "pending") acts.appendChild(h("button", { type: "button", cls: "go", text: "Accept", on: { click: function () { act(o, "preparing"); } } }));
    if (st === "preparing" && S.snap.pickup && (S.snap.pickup.ring_tables || P.readyAt(o)) && !e.queued) P.tableActs(o, acts, function () { act(o, "served"); });
    else if (st === "preparing") acts.appendChild(h("button", { type: "button", cls: "serve", text: "Served", on: { click: function () { act(o, "served"); } } }));
    acts.appendChild(h("button", { type: "button", cls: "more", "aria-label": "More for order " + o.short_code, text: "⋯", on: { click: function () { askReason(o); } } }));
    el.appendChild(acts);
    if (e.queued) el.appendChild(h("p", { cls: "muted", text: "Saved on this tablet, will sync when online." }));
    return el;
  }
  // Third lane: what left the kitchen in the last 3 hours, newest first. One short row each, so it
  // shows the cook what went out without taking room from New and Cooking.
  function doneRow(o) {
    var st = effective(o).status;
    return reuse("d" + o.id, o, JSON.stringify([o, st]), function () {
      var at = o.completed_at ? new Date(o.completed_at) : null;
      var key = o.id + ":" + st, fresh = seenReady && !seen[key]; seen[key] = 1;
      var what = o.items.filter(function (i) { return i.qty > 0; }).map(function (i) { return i.qty + " " + i.name_snapshot; }).join(", ");
      return h("div", { cls: "dn " + st + (fresh ? " fresh" : "") },
        h("b", { text: o.pickup ? o.name : "T" === String(o.table).charAt(0) ? o.table : "Table " + o.table }), h("span", { cls: "code-s", text: "#" + o.short_code }),
        h("span", { cls: "at", text: (st === "cancelled" ? "Cancelled " : "") + (at ? at.toTimeString().slice(0, 5) : "") }),
        what ? h("span", { cls: "what", text: what }) : null,
        o.pickup && o.paid ? h("button", { type: "button", cls: "rcpt", text: "Receipt", on: { click: function () { openDoc(o.session_id, "pdf"); } } }) : null);
    });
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
  // Preset reasons plus "Other reason…", shared by cancelling an order and taking off a dish.
  function reasons(d, presets, yesText, pick) {
    presets.forEach(function (r) { d.appendChild(h("button", { type: "button", text: r, on: { click: function () { pick(r); } } })); });
    var other = h("div", { cls: "other" }), inp = h("input", { type: "text", maxlength: "140", placeholder: "Type the reason", "aria-label": "Reason" }), oerr = h("p", { cls: "err" });
    other.hidden = true;
    other.appendChild(inp); other.appendChild(oerr);
    other.appendChild(h("button", { type: "button", cls: "yes", text: yesText, on: { click: function () {
      var r = inp.value.trim();
      if (r.length < 3) { oerr.textContent = "Write a few words so the owner knows why."; inp.focus(); return; }
      pick(r);
    } } }));
    d.appendChild(h("button", { type: "button", text: "Other reason…", on: { click: function (ev) { ev.currentTarget.hidden = true; other.hidden = false; inp.focus(); } } }));
    d.appendChild(other);
  }
  function modal(d) { d.addEventListener("cancel", function () { d.remove(); }); document.body.appendChild(d); d.showModal(); }
  function askReason(o) {
    var d = h("dialog");
    function shut() { d.close(); d.remove(); }
    var bill = S.snap.sessions.filter(function (s) { return s.id === o.session_id; })[0];
    if (bill && !effective(o).queued) d.appendChild(h("button", { type: "button", cls: "mv", text: "Wrong bill? Move to new bill", on: { click: function () { shut(); moveOrder(bill, o.id); } } }));
    var left = o.items.filter(function (i) { return i.qty > 0; });
    if (S.snap.drinks_first && !o.food_waits && effective(o).status === "pending" && !effective(o).queued && left.some(function (i) { return i.drink; }) && left.some(function (i) { return !i.drink; }))
      d.appendChild(h("button", { type: "button", cls: "mv", text: "Drinks first, food later", on: { click: function () { shut(); holdFood(o); } } }));
    d.appendChild(h("h3", { text: "Cancel the whole order #" + o.short_code + "?" }));
    d.appendChild(h("p", { cls: "muted", text: "Table " + o.table + ". To take off only one dish, keep the order and tap that dish on the ticket. The owner sees every cancellation and its reason." }));
    reasons(d, ["Customer changed their mind", "Item out of stock", "Duplicate order"], "Cancel with this reason", function (r) { shut(); act(o, "cancelled", r); });
    d.appendChild(h("button", { type: "button", cls: "danger", text: "Keep the order", on: { click: shut } }));
    modal(d);
  }
  // Take some or all of one dish off a ticket. Needs a connection: the bill changes with it, so it
  // is not queued offline like Accept and Served.
  function askRemove(o, i) {
    var d = h("dialog", { cls: "rmv" }), n = 1;
    function shut() { d.close(); d.remove(); }
    var after = effective(o).status !== "pending";
    d.appendChild(h("h3", { text: "Take off " + i.name_snapshot + "?" }));
    d.appendChild(h("p", { cls: "muted", text: "Table " + o.table + ", order #" + o.short_code + ". The rest of the order stays and the bill drops by this dish." + (after ? " The owner sees dishes taken off after the order was accepted." : "") }));
    if (i.qty > 1) {
      var seg = h("div", { cls: "seg", role: "group", "aria-label": "How many to take off" });
      [[1, "Remove 1"], [i.qty, "Remove all " + i.qty]].forEach(function (p) {
        seg.appendChild(h("button", { type: "button", "aria-pressed": String(n === p[0]), text: p[1], on: { click: function (ev) {
          n = p[0]; seg.querySelectorAll("button").forEach(function (x) { x.setAttribute("aria-pressed", String(x === ev.currentTarget)); });
        } } }));
      });
      d.appendChild(seg);
    }
    reasons(d, ["Guest changed their mind", "Out of stock", "Ordered by mistake"], "Remove with this reason", function (r) { shut(); removeLine(o, i, n, r); });
    d.appendChild(h("button", { type: "button", cls: "danger", text: "Keep it", on: { click: shut } }));
    modal(d);
  }
  function removeLine(o, i, n, reason) {
    api("POST", "/staff/orders/" + o.id + "/lines/" + i.id + "/remove", { action_id: uuid(), qty: n, reason: reason }).then(function (r) {
      if (!r.ok) return toast((r.body && r.body.error && r.body.error.message) || "Could not remove it. Nothing was changed.");
      if (!r.body.replay) { i.removed_qty += i.qty - r.body.qty_left; i.qty = r.body.qty_left; }
      if (r.body.order_status === "cancelled") { o.status = "cancelled"; o.completed_at = new Date().toISOString(); }
      toast(r.body.order_status === "cancelled" ? "Nothing left on #" + o.short_code + ", so the order is cancelled." : "Took off " + n + "× " + i.name_snapshot + ".");
      render();
    }).catch(function (e) { if (e.message !== "auth" && e.message !== "upgrade") toast("Needs a connection to remove a dish. Nothing was changed."); });
  }
  function renderMenu() {
    var wrap = h("div", { cls: "menu" }), cat = null;
    wrap.appendChild(h("p", { cls: "muted", text: "Tap to mark a dish sold out. Customers cannot order sold-out dishes." }));
    S.snap.menu.forEach(function (m) {
      if (m.category !== cat) { cat = m.category; wrap.appendChild(h("h3", { text: cat })); }
      wrap.appendChild(h("div", { cls: "mi" }, h("span", null, m.name, m.stock_count != null ? h("small", { cls: "left", text: m.stock_count + " left" }) : null),
        h("button", { type: "button", cls: m.available ? "on" : "off", text: m.available ? "Available" : "Sold out", on: { click: function (ev) {
          var b = ev.currentTarget; b.disabled = true;
          api("POST", "/staff/menu/" + m.id + "/availability", { available: !m.available }).then(function (r) {
            if (r.ok) { m.available = r.body.item.available; render(); } else { toast((r.body && r.body.error && r.body.error.message) || "Could not change it. Try again."); b.disabled = false; }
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
    upd.hold = Date.now() + 5 * 60000; // the bill's tab lives off this page: leave time to print or save it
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
    body.due = s.due; // refused if another tablet took money or a dish came off in between
    api("POST", "/staff/sessions/" + s.id + "/close", body).then(function (r) {
      if (!r.ok) { if (tab) tab.close(); return toast((r.body && r.body.error && r.body.error.message) || "Could not close the bill."); }
      toast((r.body.document.number ? "Invoice " + r.body.document.number : "Bill") + " issued: Nu " + r.body.document.total);
      openDoc(s.id, "pdf", tab);
    }).catch(function () { if (tab) tab.close(); toast("Needs a connection to close a bill."); });
  }
  // `take` is what to do once paid: close a table's bill, or record a counter sale.
  function payBill(s, method, take) {
    var how = { cash: "cash", other: "another method" }[method];
    ask((s.counter ? "Guest" : "Table " + s.table + (s.set_aside ? ", earlier guests," : "")) + " paid " + money(s.total_so_far) + "?", "Paid by " + how + ". This " + (s.counter ? "records the sale" : "closes the bill") + " and issues the receipt, and it cannot be undone here.", "Yes, paid", function () {
      take({ payment_method: method });
    });
  }
  // Online: tapping the app the customer paid with is the confirmation, so it stays two taps like cash.
  function payOnline(s, take) {
    var d = h("dialog", { cls: "apps" });
    function shut() { d.close(); d.remove(); }
    d.appendChild(h("h3", { text: (s.counter ? "Guest" : "Table " + s.table + (s.set_aside ? ", earlier guests," : "")) + " paid " + money(s.total_so_far) + " online" }));
    d.appendChild(h("p", { cls: "muted", text: "Check the payment on the customer's screen, then tap the app they paid with. This " + (s.counter ? "records the sale" : "closes the bill") + " and issues the receipt." }));
    var grid = h("div", { cls: "app-grid" });
    APPS.forEach(function (a) {
      grid.appendChild(h("button", { type: "button", cls: a[0] === "other_app" ? "wide" : "", text: a[1], on: { click: function () { shut(); take({ payment_method: "online", payment_app: a[0] }); } } }));
    });
    d.appendChild(grid);
    d.appendChild(h("button", { type: "button", cls: "danger", text: "Not yet", on: { click: shut } }));
    d.addEventListener("cancel", function () { d.remove(); });
    document.body.appendChild(d); d.showModal();
  }
  // ---------- one bill, several payments (D-39): part cash and part online, or friends who share ----------
  var sharing = {}; // bill id -> friends still to pay an equal share
  function payParts(s) {
    var d = h("dialog", { cls: "parts" }), due = s.due, paid = (s.payments || []).slice(), busy = false, lost = null, amt = null;
    var who = "Table " + s.table + (s.set_aside ? ", earlier guests" : "");
    function shut() { d.close(); d.remove(); }
    function share() { var n = sharing[s.id]; return !n ? null : n === 1 ? Number(due) : Math.floor(Number(due) / n); }
    // Runs inside the tap when it is the last payment, so the receipt tab is not blocked as a popup.
    function send(body, tab) {
      busy = true; draw();
      api("POST", "/staff/sessions/" + s.id + "/payments", body).then(function (r) {
        busy = false; lost = null;
        if (!r.ok) { if (tab) tab.close(); toast(errText(r, "The payment was not saved."), 8000); return r.status === 409 ? shut() : draw(); }
        if (sharing[s.id]) { if (Number(body.amount) === share()) sharing[s.id]--; else delete sharing[s.id]; }
        if (r.body.document) {
          delete sharing[s.id]; shut();
          toast((r.body.document.number ? "Invoice " + r.body.document.number : "Bill") + " paid in full: " + money(r.body.total));
          return openDoc(s.id, "pdf", tab);
        }
        due = r.body.due; paid = r.body.payments; amt = null;
        toast(money(body.amount) + " taken. " + money(due) + " left to pay."); draw();
      }).catch(function (e) { if (tab) tab.close(); busy = false; if (e.message === "auth" || e.message === "upgrade") return shut(); lost = body; draw(); });
    }
    function take(method, payApp) {
      var v = (amt == null ? "" : String(amt)).trim(), n = Number(v);
      var body = { id: uuid(), amount: v, due: due, payment_method: method };
      if (payApp) body.payment_app = payApp;
      if (n !== Number(due)) return send(body);
      var how = payApp ? APPS.filter(function (a) { return a[0] === payApp; })[0][1] : method === "cash" ? "cash" : "another method";
      ask("Last payment: " + money(n) + "?", "Paid by " + how + ". This closes the bill of " + who.replace("Table", "table") + " and issues one receipt with every payment on it. It cannot be undone here.", "Yes, paid", function () { send(body, window.open("", "_blank")); });
    }
    function good() {
      var v = String(amt == null ? "" : amt).trim(), ok = /^\d{1,10}(\.\d{1,2})?$/.test(v) && Number(v) > 0, e = d.querySelector(".err");
      var bad = !ok ? "Type how much this guest pays." : Number(v) > Number(due) ? "Only " + money(due) + " is left to pay." : "";
      e.textContent = bad; if (bad) d.querySelector("input").focus();
      return !bad;
    }
    function takeOff(p) {
      ask("Take " + money(p.amount) + " off this bill?", p.label + ". Do this only for a wrong tap, or after giving the money back.", "Take it off", function () {
        api("POST", "/staff/sessions/" + s.id + "/payments/" + p.id + "/remove", {}).then(function (r) {
          if (!r.ok) { toast(errText(r, "Nothing was changed."), 8000); return shut(); }
          paid = paid.filter(function (x) { return x.id !== p.id; });
          due = (Number(due) + Number(p.amount)).toFixed(2); amt = null; delete sharing[s.id]; draw();
        }).catch(function () { toast("Needs a connection. Nothing was changed."); });
      });
    }
    function draw(apps) {
      d.textContent = "";
      var left = Number(due);
      d.appendChild(h("h3", { text: who + ", bill " + money(s.total_so_far) }));
      if (paid.length) {
        var ul = h("ul", { cls: "paid" });
        paid.forEach(function (p) {
          var b = h("button", { type: "button", text: "Take off", "aria-label": "Take off " + money(p.amount) + " " + p.label, on: { click: function () { takeOff(p); } } });
          b.disabled = busy; ul.appendChild(h("li", null, h("span", { text: p.label }), h("b", { text: money(p.amount) }), b));
        });
        d.appendChild(ul);
      }
      d.appendChild(h("p", { cls: "due" }, h("span", { text: left < 0 ? "Paid too much" : "Left to pay" }), h("b", { text: money(Math.abs(left)) })));
      if (lost) {
        d.appendChild(h("p", { cls: "err", text: "No connection. " + money(lost.amount) + " may not be saved yet. Send it again: it is never counted twice." }));
        d.appendChild(h("button", { type: "button", cls: "danger", text: "Send it again", on: { click: function () { send(lost, Number(lost.amount) === Number(lost.due) ? window.open("", "_blank") : null); } } }));
      } else if (left < 0) {
        d.appendChild(h("p", { cls: "muted", text: "A dish came off after the guests paid. Give the money back, take that payment off, and enter what they really paid." }));
      } else if (left === 0) {
        d.appendChild(h("button", { type: "button", cls: "danger", text: "Close the bill", on: { click: function () { shut(); closeBill({ id: s.id, due: due }, { payment_method: "other" }); } } }));
      } else if (s.in_kitchen > 0) {
        d.appendChild(h("p", { cls: "muted", text: s.in_kitchen + " still in the kitchen. Serve or cancel before the next payment." }));
      } else if (apps) {
        d.appendChild(h("p", { cls: "muted", text: "Check " + money(amt) + " on the customer's screen, then tap the app they paid with." }));
        var grid = h("div", { cls: "app-grid" });
        APPS.forEach(function (a) { grid.appendChild(h("button", { type: "button", cls: a[0] === "other_app" ? "wide" : "", text: a[1], on: { click: function () { draw(); take("online", a[0]); } } })); });
        d.appendChild(grid);
      } else {
        var n = sharing[s.id], each = share();
        if (each && amt == null) amt = String(each);
        d.appendChild(h("p", { cls: "lbl", text: n && paid.length ? "Friends still to pay" : "Share equally between" }));
        var seg = h("div", { cls: "seg" }), most = Math.max(6, n || 0);
        for (var i = n && paid.length ? 1 : 2; i <= 6; i++) seg.appendChild(chip(i, i === n));
        if (n > 6) seg.appendChild(chip(n, true));
        if (most < 30) seg.appendChild(h("button", { type: "button", text: "+", "aria-label": "More friends", on: { click: function () { pick(most + 1); } } }));
        d.appendChild(seg);
        if (n > 1 && each) d.appendChild(h("p", { cls: "muted", text: each * n === left ? "Each friend pays " + money(each) + "." : "Each friend pays " + money(each) + ", the last one " + money((left - each * (n - 1)).toFixed(2)) + "." }));
        var inp = h("input", { type: "text", inputmode: "decimal", maxlength: "13", placeholder: "Amount", "aria-label": "Amount in Ngultrum", on: { input: function () { amt = inp.value.replace(/[,\s]/g, ""); } } });
        inp.value = amt == null ? "" : amt;
        d.appendChild(h("label", { cls: "amt" }, h("span", { text: "This guest pays Nu" }), inp));
        d.appendChild(h("p", { cls: "err", role: "alert" }));
        var how = h("div", { cls: "how" });
        [["cash", "Cash"], ["online", "Online"], ["other", "Other"]].forEach(function (m) {
          var b = h("button", { type: "button", cls: m[0] === "other" ? "" : "go", text: m[1], on: { click: function () { if (good()) { if (m[0] === "online") draw(true); else take(m[0]); } } } });
          b.disabled = busy; how.appendChild(b);
        });
        d.appendChild(how);
      }
      d.appendChild(h("button", { type: "button", cls: "later", text: apps ? "Back" : paid.length ? "Close, the rest is paid later" : "Not yet", on: { click: function () { if (apps) draw(); else shut(); } } }));
    }
    function pick(n) { sharing[s.id] = n; amt = null; draw(); }
    function chip(i, on) { return h("button", { type: "button", text: String(i), "aria-label": i + " friends", "aria-pressed": on ? "true" : "false", on: { click: function () { pick(i); } } }); }
    draw(); modal(d);
  }
  // ---------- two groups, one table (D-37) ----------
  // A table has one current bill. A bill set aside is still open and waits here to be paid.
  var splitting = false; // this tablet is doing it, so it needs no message about it
  function currentBill(snap, s) { return snap.sessions.filter(function (x) { return x.table_id === s.table_id && !x.set_aside && x.id !== s.id; })[0]; }
  function split(url, body, done) {
    splitting = true;
    api("POST", url, body).then(function (r) { toast(r.ok ? done : errText(r, "Nothing was changed. Try again."), r.ok ? 5000 : 8000); })
      .catch(function (e) { if (e.message !== "auth" && e.message !== "upgrade") toast("Needs a connection. Nothing was changed."); })
      .then(function () { setTimeout(function () { splitting = false; }, 2000); });
  }
  function guestsLeft(s) {
    ask("Guests left table " + s.table + "?", "Their bill of " + money(s.total_so_far) + " moves to Waiting to pay. The next order at this table starts a new bill.", "Yes, they left", function () {
      split("/staff/sessions/" + s.id + "/guests", { left: true }, "Table " + s.table + " is ready for new guests. The bill is under Waiting to pay.");
    });
  }
  function codes(s) { return s.order_list.map(function (o) { return "#" + o.short_code; }).join(", "); }
  // First which order (unless it was picked on its ticket), then which bill.
  function moveOrder(s, orderId) {
    var d = h("dialog"), o = s.order_list.filter(function (x) { return x.id === orderId; })[0];
    function shut() { d.close(); d.remove(); }
    if (!o) {
      d.appendChild(h("h3", { text: "Which order is on the wrong bill?" }));
      s.order_list.forEach(function (x) { d.appendChild(h("button", { type: "button", cls: "pick", on: { click: function () { shut(); moveOrder(s, x.id); } } }, h("b", { text: "#" + x.short_code }), " " + x.text)); });
    } else {
      var others = S.snap.sessions.filter(function (x) { return x.table_id === s.table_id && x.id !== s.id; });
      var fresh = s.order_list.length > 1 && !(s.set_aside && currentBill(S.snap, s));
      var go = function (to, done) { return function () { shut(); split("/staff/orders/" + o.id + "/move", { from_session_id: s.id, to: to }, done); }; };
      d.appendChild(h("h3", { text: "Move order #" + o.short_code + " to which bill?" }));
      d.appendChild(h("p", { cls: "muted", text: "Table " + s.table + ": " + o.text + ". The kitchen keeps cooking it." }));
      if (fresh) d.appendChild(h("button", { type: "button", text: "New bill for the new guests", on: { click: go("new", "Order #" + o.short_code + " is on a new bill.") } }));
      others.forEach(function (x) {
        d.appendChild(h("button", { type: "button", text: (x.set_aside ? "Earlier bill" : "Current bill") + ", " + money(x.total_so_far) + " (" + codes(x) + ")", on: { click: go(x.id, "Order #" + o.short_code + " was moved.") } }));
      });
      if (!fresh && !others.length) d.appendChild(h("p", { text: "This is the only order on this bill, so it already has its own bill." }));
    }
    d.appendChild(h("button", { type: "button", cls: "danger", text: "Leave it", on: { click: shut } }));
    modal(d);
  }
  function renderBills() {
    var wrap = h("div", { cls: "cols bills" });
    var all = S.snap.sessions || [], waits = all.filter(function (s) { return s.set_aside; });
    var list = all.filter(function (s) { return !s.set_aside; }).concat(waits);
    if (!list.length) wrap.appendChild(h("div", { cls: "empty", text: "No open bills." }));
    list.forEach(function (s) {
      if (s === waits[0]) wrap.appendChild(h("h2", { cls: "waits", text: "Waiting to pay" }));
      var parts = !!(s.payments && s.payments.length), busy = s.in_kitchen > 0, empty = Number(s.total_so_far) === 0 && !parts;
      var c = h("article", { cls: "card" + (busy ? "" : empty ? "" : " ready") },
        h("div", { cls: "head" }, h("span", { cls: "tbl", text: "Table " + s.table }), s.orders ? null : h("span", { cls: "age", text: "0 orders" })),
        s.orders ? h("p", { cls: "onum" }, s.orders === 1 ? "Order " : "Orders ", h("b", { text: codes(s) })) : null,
        h("p", { cls: "code", text: money(s.total_so_far) }),
        parts ? h("p", { cls: "state wait", text: money(s.payments.reduce(function (a, p) { return a + Number(p.amount); }, 0)) + " paid, " + (Number(s.due) < 0 ? money(-s.due) + " too much" : money(s.due) + " left to pay") }) : null,
        Number(s.service_charge) > 0 ? h("p", { cls: "muted", text: "Includes service charge of " + money(s.service_charge) }) : null,
        busy ? h("p", { cls: "state wait", text: (s.in_kitchen > s.food_later ? s.in_kitchen - s.food_later + " still in the kitchen. Serve or cancel before payment." : "")
          + (s.food_later ? (s.in_kitchen > s.food_later ? " " : "") + "Food for later is not started. Start or cancel it on the Orders tab." : "") })
          : empty || parts ? null : h("p", { cls: "state ok", text: "Everything served. Ready to pay." }),
        s.set_aside ? h("p", { cls: "state late", text: currentBill(S.snap, s) ? "Earlier guests. New guests have this table now." : "The guests left this table." }) : null);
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
        var some = h("button", { type: "button", cls: parts ? "go" : "cancel", text: parts ? "Take the next payment" : "Pay in parts or share", on: { click: function () { payParts(s); } } });
        if (busy && !parts) some.disabled = true;
        if (parts) pay.appendChild(some); else
        [["cash", "Paid: Cash"], ["online", "Paid online"], ["other", "Other"]].forEach(function (m) {
          var b = h("button", { type: "button", cls: m[0] === "other" ? "cancel" : "go", text: m[1], on: { click: function () { var take = function (body) { closeBill(s, body); }; if (m[0] === "online") payOnline(s, take); else payBill(s, m[0], take); } } });
          if (busy) b.disabled = true;
          pay.appendChild(b);
        });
        c.appendChild(pay);
        if (!parts) c.appendChild(h("div", { cls: "acts" }, some));
      }
      var more = h("div", { cls: "acts" });
      if (!s.set_aside && !busy && !empty) more.appendChild(h("button", { type: "button", cls: "cancel", text: "Guests left the table", on: { click: function () { guestsLeft(s); } } }));
      if (s.set_aside && !currentBill(S.snap, s)) more.appendChild(h("button", { type: "button", cls: "cancel", text: "Still at the table", on: { click: function () { split("/staff/sessions/" + s.id + "/guests", { left: false }, "Table " + s.table + " is back on this bill."); } } }));
      if (s.orders > 1 || (s.orders && all.some(function (x) { return x.table_id === s.table_id && x.id !== s.id; }))) more.appendChild(h("button", { type: "button", cls: "cancel", text: s.orders > 1 ? "Move to new bill" : "Move an order", on: { click: function () { moveOrder(s); } } }));
      if (more.firstChild) c.appendChild(more);
      wrap.appendChild(c);
    });
    app.appendChild(wrap);
  }

  // ---------- counter sale (fridge drinks, shelf snacks: paid and handed over on the spot) ----------
  // Needs a connection, like closing a bill. If the connection drops while a sale is being sent, nobody
  // knows yet whether it was saved: the same sale (same client_ref) is kept and sent again, never a second one.
  var sale = { qty: {}, all: false, last: null, busy: false };
  try { sale.pending = JSON.parse(localStorage.getItem("counter-pending") || "null"); } catch (e) {}
  function setPending(b) { sale.pending = b; try { if (b) localStorage.setItem("counter-pending", JSON.stringify(b)); else localStorage.removeItem("counter-pending"); } catch (e) {} }
  function saleItems() { return S.snap.menu.filter(function (m) { return sale.qty[m.id] > 0; }).map(function (m) { return { item_id: m.id, qty: sale.qty[m.id] }; }); }
  function errText(r, d) { return (r.body && r.body.error && r.body.error.message) || d; }
  function sendSale(body) {
    setPending(body); sale.busy = true; render();
    api("POST", "/staff/counter-sales", body).then(function (r) {
      sale.busy = false;
      if (r.status >= 500) return render();
      setPending(null);
      if (r.ok) {
        sale.qty = {}; sale.last = { id: r.body.session_id, text: "Sold: Nu " + r.body.document.total + (r.body.document.number ? ", invoice " + r.body.document.number : "") };
        toast(sale.last.text);
      } else toast(errText(r, "The sale was not saved."), 8000);
      render();
    }).catch(function () { sale.busy = false; render(); });
  }
  function takePayment(method, btn) {
    var items = saleItems(); btn.disabled = true;
    // The server works out the total, so service charge, GST and rounding match the receipt.
    api("POST", "/staff/counter-sales/quote", { items: items }).then(function (r) {
      btn.disabled = false;
      if (!r.ok) return toast(errText(r, "Could not work out the total."), 6000);
      var s = { counter: true, total_so_far: r.body.total };
      var take = function (pay) { sendSale({ client_ref: uuid(), items: items, expected_total: r.body.total, payment_method: pay.payment_method, payment_app: pay.payment_app }); };
      if (method === "online") payOnline(s, take); else payBill(s, method, take);
    }).catch(function (e) { btn.disabled = false; if (e.message !== "auth" && e.message !== "upgrade") toast("Needs a connection to sell."); });
  }
  function renderCounter() {
    var wrap = h("div", { cls: "menu counter" });
    app.appendChild(wrap);
    if (S.snap.paused) { wrap.appendChild(h("div", { cls: "empty", text: "Counter sales are off while the restaurant is paused." })); return; }
    if (sale.pending) {
      wrap.appendChild(h("div", { cls: "card" }, h("div", { cls: "head" }, h("span", { cls: "tbl", text: money(sale.pending.expected_total) })),
        h("p", { text: sale.busy ? "Saving the sale…" : "The connection dropped, so this sale may or may not be saved. Tap below to finish it. It is never counted twice." }),
        sale.busy ? null : h("div", { cls: "acts" }, h("button", { type: "button", cls: "go", text: "Finish this sale", on: { click: function () { sendSale(sale.pending); } } }))));
      return;
    }
    wrap.appendChild(h("p", { cls: "muted", text: "For things handed over now. Nothing here goes to the kitchen." }));
    if (sale.last) wrap.appendChild(h("div", { cls: "mi sold" }, h("span", { text: sale.last.text }), h("button", { type: "button", cls: "on", text: "Receipt", on: { click: function () { openDoc(sale.last.id, "pdf"); } } })));
    var quick = S.snap.menu.filter(function (m) { return m.drink || m.stock_count != null || sale.qty[m.id]; });
    var list = sale.all || !quick.length ? S.snap.menu : quick, cat = null, sum = 0, n = 0;
    list.forEach(function (m) {
      if (m.category !== cat) { cat = m.category; wrap.appendChild(h("h3", { text: cat })); }
      var q = sale.qty[m.id] || 0, max = m.stock_count != null ? Math.min(50, m.stock_count) : 50, off = !m.available;
      function step(d) { return function () { sale.qty[m.id] = Math.max(0, Math.min(max, q + d)); render(); }; }
      var plus = h("button", { type: "button", cls: "st", "aria-label": "Add one " + m.name, text: "+", on: { click: step(1) } }), minus = h("button", { type: "button", cls: "st", "aria-label": "Take one " + m.name + " off", text: "−", on: { click: step(-1) } });
      plus.disabled = off || q >= max; minus.disabled = !q;
      sum += Number(m.price) * q; n += q;
      wrap.appendChild(h("div", { cls: "mi" + (q ? " picked" : "") }, h("span", null, m.name, h("small", { cls: "left", text: money(m.price) + (off ? ", sold out" : m.stock_count != null ? ", " + m.stock_count + " left" : "") })),
        h("span", { cls: "stepper" }, minus, h("b", { text: String(q) }), plus)));
    });
    if (quick.length && quick.length < S.snap.menu.length) wrap.appendChild(h("button", { type: "button", cls: "toggle", text: sale.all ? "Show drinks and counted items only" : "Show the whole menu", on: { click: function () { sale.all = !sale.all; render(); } } }));
    if (!n) return;
    var bar = h("div", { cls: "salebar" }, h("p", null, h("b", { text: n + (n === 1 ? " item" : " items") + ", " + money(sum) }), h("button", { type: "button", cls: "clear", text: "Clear", on: { click: function () { sale.qty = {}; render(); } } })));
    var pay = h("div", { cls: "acts" });
    [["cash", "Paid: Cash"], ["online", "Paid online"], ["other", "Other"]].forEach(function (p) {
      pay.appendChild(h("button", { type: "button", cls: p[0] === "other" ? "cancel" : "go", text: p[1], on: { click: function (ev) { takePayment(p[0], ev.currentTarget); } } }));
    });
    bar.appendChild(pay); wrap.appendChild(bar);
  }

  // ---------- closed shop (D-43) ----------
  // Closed: no QR code takes orders. Forgetting to open again would cost a day's orders, so the board says
  // it on every tab, in red once it has been closed for some hours, and asks at every unlock.
  var greet = false, STALE_MS = 5 * 3600000;
  function closedFor() { return Date.now() + (S.skew || 0) - Date.parse(S.snap.closed_at); }
  function closedSince() {
    var d = new Date(S.snap.closed_at), t = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    return d.toDateString() === new Date().toDateString() ? t : d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) + ", " + t;
  }
  function drawClosed() {
    var b = $("#closed"), shut = !!S.snap.closed_at && !S.snap.paused, text = "";
    $("#shut").hidden = shut || S.snap.paused;
    if (shut) {
      var stale = closedFor() >= STALE_MS;
      text = (stale ? "Still closed since " : "Shop closed since ") + closedSince() + ". QR codes are off. Tap to open.";
      b.className = "banner shut" + (stale ? " hot" : "");
    }
    if (b.textContent !== text) b.textContent = text;
    b.hidden = !shut;
    if (greet && !document.querySelector("dialog[open]")) { greet = false; if (shut && closedFor() > 30 * 60000) askOpen(); }
  }
  function setClosed(closed) {
    api("PUT", "/staff/shop/closed", { closed: closed }).then(function (r) {
      if (!r.ok) return toast(errText(r, "Nothing was changed. Try again."), 8000);
      S.snap.closed_at = r.body.closed_at; render();
      toast(closed ? "Shop is closed. Guests cannot order with the QR codes." : "Shop is open. Guests can order again.", 5000);
    }).catch(function (e) { if (e.message !== "auth" && e.message !== "upgrade") toast("Needs a connection. Nothing was changed.", 6000); });
  }
  function askOpen() { ask("Open the shop?", "It has been closed since " + closedSince() + ". Guests can order with the QR codes again once you open.", "Open shop", function () { setClosed(false); }); }
  function askClose() {
    var cooking = allOrders(S.snap).filter(function (o) { var st = effective(o).status; return st === "pending" || st === "preparing"; }).length, bills = S.snap.sessions.length, left = [];
    if (cooking) left.push(cooking + (cooking === 1 ? " order" : " orders") + " not served yet");
    if (bills) left.push(bills + (bills === 1 ? " bill" : " bills") + " not paid yet");
    ask("Close the shop?", "Guests who scan a QR code will see that you are closed and cannot order, until you open again." + (left.length ? " You still have " + left.join(" and ") + ". You can finish them as usual." : ""), "Close shop", function () { setClosed(true); });
  }
  $("#shut").addEventListener("click", askClose);
  $("#closed").addEventListener("click", askOpen);

  // ---------- alert ----------
  // One ding for each order that arrives. If one is still waiting after 2 minutes, a reminder every
  // 30 seconds until someone accepts or cancels it. (A beep every 3 seconds trained cooks to ignore it.)
  var WAIT_MS = 2 * 60000, rung = {}, alarmTimer = null;
  function unlockAudio() {
    if (S.audio) return;
    try { S.audio = new (window.AudioContext || window.webkitAudioContext)(); S.audio.resume(); S.soundOn = true; $("#sound").hidden = true; } catch (e) {}
  }
  document.addEventListener("pointerdown", unlockAudio, { capture: true });
  // After the board reloads itself: carry on ringing without a tap where the browser allows it, else ask for one.
  function soundBack() {
    $("#sound").hidden = false;
    try {
      var c = new (window.AudioContext || window.webkitAudioContext)();
      var on = function () {
        if (c.state !== "running" || S.audio) return;
        S.audio = c; S.soundOn = true; $("#sound").hidden = true;
        if (waiting().length) beep(false); // it came in before the sound was back
      };
      c.onstatechange = on; c.resume().catch(function () {}); on();
    } catch (e) {}
  }
  function beep(urgent) {
    if (!S.audio) { $("#sound").hidden = false; return; }
    var t = S.audio.currentTime;
    (urgent ? [0, 0.25, 0.5] : [0, 0.3]).forEach(function (off, k) {
      var o = S.audio.createOscillator(), g = S.audio.createGain();
      o.frequency.value = urgent ? 988 : k ? 1175 : 880; o.type = urgent ? "square" : "sine"; g.gain.setValueAtTime(0.0001, t + off);
      g.gain.exponentialRampToValueAtTime(urgent ? 0.6 : 0.8, t + off + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.24);
      o.connect(g); g.connect(S.audio.destination); o.start(t + off); o.stop(t + off + 0.26);
    });
    if (navigator.vibrate) navigator.vibrate(urgent ? [200, 100, 200, 100, 200] : [200]);
  }
  function waiting() {
    if (!S.snap) return [];
    return allOrders(S.snap).filter(function (o) { return effective(o).status === "pending" && !o.held && !(o.pickup && P.waitsForPayment(o)); })
      .sort(function (a, b) { return a.created_at.localeCompare(b.created_at); });
  }
  function alarm() {
    var list = waiting(), next = {}, arrived = false;
    list.forEach(function (o) { if (!rung[o.id]) arrived = true; next[o.id] = 1; });
    rung = next;
    if (!list.length) { stopAlarm(); return; }
    if (arrived) beep(false);
    banner(list);
    if (!alarmTimer) alarmTimer = setInterval(remind, 30000);
  }
  function remind() {
    var list = waiting();
    if (!list.length) return stopAlarm();
    if (Date.now() + (S.skew || 0) - Date.parse(list[0].created_at) >= WAIT_MS) beep(true);
    banner(list);
  }
  function banner(list) {
    var a = $("#alert"), old = list[0], m = ageMin(old), late = m * 60000 >= WAIT_MS;
    // On the Orders tab the New lane already shows the count; the calm line is for the other tabs.
    a.hidden = !late && S.tab === "orders";
    a.className = "banner " + (late ? "hot" : "calm");
    a.textContent = late
      ? old.phone_wait ? "Phone order for " + old.name + " should be cooking. Start or cancel it." : who(old) + " has waited " + m + " min. Accept or cancel it."
      : list.length === 1 ? "1 new order" : list.length + " new orders";
    document.title = "(" + list.length + ") New order";
  }
  function stopAlarm() { clearInterval(alarmTimer); alarmTimer = null; rung = {}; $("#alert").hidden = true; document.title = "Order board"; }

  var P = window.PickupBoard && window.PickupBoard({ h: h, api: api, toast: toast, uuid: uuid, reasons: reasons, modal: modal, payOnline: payOnline, payBill: payBill, openDoc: openDoc, ageMin: ageMin, ageText: ageText, render: render,
    pickup: function () { return S.snap && S.snap.pickup; }, fresh: function (key) { var f = seenReady && !seen[key]; seen[key] = 1; return f; }, phone: function () { return T; } });
  var T = window.PhoneBoard && window.PhoneBoard({ h: h, api: api, toast: toast, uuid: uuid, reasons: reasons, modal: modal, money: money, render: render, show: function () { goTab("phone"); },
    now: function () { return Date.now() + (S.skew || 0); }, phone: function () { return S.snap && S.snap.phone; }, menu: function () { return S.snap.menu; },
    billAt: function (tableId) { return S.snap.sessions.filter(function (s) { return s.table_id === tableId && !s.set_aside; })[0]; },
    fresh: function (key) { var f = seenReady && !seen[key]; seen[key] = 1; return f; } });

  // ---------- chrome ----------
  document.querySelectorAll("#tabs [data-tab]").forEach(function (b) {
    b.addEventListener("click", function () { goTab(b.dataset.tab); });
  });
  function goTab(name) { S.tab = name; document.querySelectorAll("#tabs [data-tab]").forEach(function (x) { x.classList.toggle("on", x.dataset.tab === name); }); render(); alarm(); }
  $("#logout").addEventListener("click", function () { req("POST", "/auth/logout").then(function () { showPin(); }); });

  // Full screen hides the browser's bars and the phone's own. It must start from a tap, and Android's back
  // button also leaves it. An iPhone cannot do this for a page, so there the button explains the Home Screen way.
  var root = document.documentElement, full = $("#full"), installAsk = null;
  var canFull = !!(document.fullscreenEnabled && root.requestFullscreen);
  var installed = navigator.standalone === true || ["standalone", "fullscreen"].some(function (m) { return matchMedia("(display-mode: " + m + ")").matches; });
  function drawFull() {
    var on = !!document.fullscreenElement, label = on ? "Leave full screen" : "Full screen";
    full.hidden = !canFull && installed;
    full.classList.toggle("on", on); full.setAttribute("aria-label", label); full.querySelector("span").textContent = label;
    topHeight();
  }
  full.addEventListener("click", function () {
    if (document.fullscreenElement) document.exitFullscreen().catch(function () {});
    else if (canFull) root.requestFullscreen({ navigationUI: "hide" }).catch(function () { toast("This browser did not allow full screen."); });
    else {
      var d = h("dialog", { cls: "dlg" }, h("h3", { text: "Hide the browser's bars" }),
        h("p", { text: "Tap the browser's Share button, choose Add to Home Screen, then open Orders from the Home Screen." }),
        h("div", { cls: "dlg-acts" }, h("button", { type: "button", cls: "yes", text: "OK", on: { click: function () { d.remove(); } } })));
      modal(d);
    }
  });
  // Opening a receipt or another app ends full screen by itself; the next tap on the board brings it back. Leaving
  // it on purpose keeps the board in view, so that is not undone. This runs after the tapped button's own
  // work (a receipt tab needs the tap first) and never over an open question.
  var again = !!back.full;
  document.addEventListener("fullscreenchange", function () {
    drawFull(); again = false;
    if (!document.fullscreenElement) setTimeout(function () { again = document.hidden; }, 600);
  });
  document.addEventListener("click", function () {
    if (!again || document.fullscreenElement || document.querySelector("dialog[open]")) return;
    root.requestFullscreen({ navigationUI: "hide" }).catch(function () {});
  });

  // Chrome offers installing only over https. Kept to the PIN page, so nobody taps it while cooking.
  function drawInstall() { $("#install").hidden = !installAsk || !$("#tabs").hidden; }
  window.addEventListener("beforeinstallprompt", function (e) { e.preventDefault(); installAsk = e; drawInstall(); });
  window.addEventListener("appinstalled", function () { installAsk = null; drawInstall(); });
  $("#install").addEventListener("click", function () { var ask = installAsk; installAsk = null; drawInstall(); if (ask) ask.prompt(); });

  // The lane jump bar on phones sticks just under the header, whatever height that wraps to.
  function topHeight() { document.documentElement.style.setProperty("--top", $("#top").offsetHeight + "px"); }
  window.addEventListener("resize", topHeight);
  drawFull();
  // Keeps ages fresh, and rings a phone order when its time comes, whichever tab is open.
  setInterval(function () { if (S.tab === "orders" || S.tab === "phone") render(); if (S.snap && !$("#tabs").hidden) alarm(); }, 15000);
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/staff/sw.js", { scope: "/staff/" }).catch(function () {});

  // ---------- new version ----------
  // A board stays open for days, so it would keep running the code it was opened with. It looks for a new
  // version every 2 minutes, after a reconnect (a release drops the live connection) and when it is looked at
  // again, then reloads by itself once nothing is in progress. The login is a cookie and unsent changes are
  // stored, so both survive; the tab, the sound and full screen are handed over in sessionStorage.
  function newest() {
    return fetch("/staff/sw.js", { cache: "no-store" }).then(function (r) { return r.ok ? r.text() : ""; })
      .then(function (t) { var m = /staff-shell-v\d+/.exec(t); return m ? m[0] : null; }, function () { return null; });
  }
  function checkUpdate() {
    return newest().then(function (v) {
      if (!v) return;
      if (v === VERSION) { upd.want = null; upd.since = 0; $("#update").hidden = true; return; }
      upd.want = v; upd.since = upd.since || Date.now();
      tryUpdate();
    });
  }
  function idle() {
    var quiet = Date.now() - upd.touch;
    var typed = Array.prototype.some.call(document.querySelectorAll("input,textarea"), function (i) { return i.value; });
    return quiet > (typed ? 10 * 60000 : 30000) && Date.now() > upd.hold && !inflight && !flushing && !S.queue.length && !document.querySelector("dialog[open]") && !(T && T.formOpen()) &&
      !sale.busy && !sale.pending && !Object.keys(sale.qty).some(function (k) { return sale.qty[k] > 0; });
  }
  function tryUpdate() {
    if (!upd.want || upd.going) return;
    var last = {}; try { last = JSON.parse(sessionStorage.getItem("board-tried") || "{}"); } catch (e) {}
    // Never twice in 10 minutes for the same version, so a half-finished release cannot cause a reload loop.
    var tried = last.v === upd.want && Date.now() - last.at < 10 * 60000;
    // Only Chrome's family lets the sound start again without a tap. Elsewhere a silent board is worse than
    // an old one, so staff choose the moment.
    var quietReload = !S.audio || !!navigator.userAgentData;
    if (tried || !quietReload || Date.now() - upd.since > 10 * 60000) $("#update").hidden = false;
    if (tried || !quietReload || !idle()) return;
    upd.going = true;
    newest().then(function (v) { upd.going = false; if (v && v !== VERSION && idle()) reloadBoard(v); });
  }
  function reloadBoard(v) {
    try {
      sessionStorage.setItem("board-tried", JSON.stringify({ v: v, at: Date.now() }));
      sessionStorage.setItem("board-back", JSON.stringify({ tab: S.tab, full: !!document.fullscreenElement, sound: !!S.audio }));
    } catch (e) { $("#update").hidden = false; if (v) return; } // no storage, no loop guard: leave it to a tap
    location.reload();
  }
  $("#update").addEventListener("click", function () { reloadBoard(""); });
  ["pointerdown", "keydown", "wheel", "touchmove"].forEach(function (ev) { document.addEventListener(ev, function () { upd.touch = Date.now(); }, { capture: true, passive: true }); });
  document.addEventListener("visibilitychange", function () { if (!document.hidden) checkUpdate(); });
  setInterval(checkUpdate, 2 * 60000);
  setInterval(tryUpdate, 5000);
  if (back.tab) { S.tab = back.tab; document.querySelectorAll("#tabs [data-tab]").forEach(function (x) { x.classList.toggle("on", x.dataset.tab === S.tab); }); }
  if (back.sound) soundBack();

  refresh().then(function (ok) { if (ok) startBoard(); else showPin(); }).catch(function () { showPin("Offline. Connect to unlock."); });
})();
