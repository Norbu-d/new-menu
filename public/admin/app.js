/* Super admin page. No framework, no build step. Text only through textContent: restaurant names are
 * typed by other people. The session is an httpOnly cookie, so there is no token here to steal. */
(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); };
  var view = $("#view"), S = { view: "shops", shops: [], base: "" };

  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (k === "on") Object.keys(v).forEach(function (ev) { el.addEventListener(ev, v[ev]); });
      else if (k === "text") el.textContent = v;
      else if (k === "cls") el.className = v;
      else if (v !== false && v != null) el.setAttribute(k, v);
    });
    for (var i = 2; i < arguments.length; i++) { var c = arguments[i]; if (c != null) el.appendChild(typeof c === "string" ? document.createTextNode(c) : c); }
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function toast(m) { var t = $("#toast"); t.textContent = m; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { t.hidden = true; }, 4000); }
  function btn(text, cls, fn) { return h("button", { type: "button", cls: "btn " + cls, text: text, on: { click: fn } }); }
  function when(iso) { return iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Thimphu", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "Never"; }

  function api(method, path, body) {
    return fetch("/admin/api/" + path, { method: method, credentials: "same-origin", headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.text().then(function (t) {
        var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {}
        if (r.status === 401 && path !== "login" && path !== "me") { login("You were signed out. Please sign in again."); throw new Error("auth"); }
        return { ok: r.ok, body: j, msg: j && j.error ? (j.error.issues && j.error.issues[0] ? j.error.issues[0].message : j.error.message) : "That did not work. Nothing was changed." };
      }); });
  }

  // ---------- sign in ----------
  function login(msg) {
    document.querySelectorAll("dialog").forEach(function (d) { d.remove(); });
    $("#shell").hidden = true; clear(view); $("#login").hidden = false; $("#l-err").textContent = msg || ""; $("#l-pw").value = ""; $("#l-code").value = "";
    $("#l-email").focus();
  }
  function start(email) { $("#login").hidden = true; $("#shell").hidden = false; $("#who").textContent = "Signed in as " + email; show("shops"); }
  $("#login").addEventListener("submit", function (e) {
    e.preventDefault(); var go = $("#l-go"); go.disabled = true; $("#l-err").textContent = "";
    api("POST", "login", { email: $("#l-email").value, password: $("#l-pw").value, code: $("#l-code").value }).then(function (r) {
      go.disabled = false; $("#l-code").value = "";
      if (!r.ok) { $("#l-err").textContent = r.msg; $("#l-code").focus(); return; }
      $("#l-pw").value = ""; start(r.body.email);
    }).catch(function () { go.disabled = false; $("#l-err").textContent = "No connection. Check the internet and try again."; });
  });
  $("#out").addEventListener("click", function () { api("POST", "logout").then(function () { login(); }, function () { toast("No connection. You are still signed in."); }); });

  // ---------- dialogs ----------
  function dialog(title, text) {
    var d = h("dialog", { cls: "dlg" }, h("h3", { text: title }), text ? h("p", { cls: "muted", text: text }) : null);
    d.shut = function () { d.close(); d.remove(); };
    d.addEventListener("cancel", function () { d.remove(); });
    return d;
  }
  function open(d) { document.body.appendChild(d); d.showModal(); }
  /** Every reset, pause and plan change goes through here: say what happens, then do it once. */
  function confirmStep(title, text, yes, run, done, extra) {
    var d = dialog(title, text), err = h("p", { cls: "err", role: "alert" });
    if (extra) d.appendChild(extra);
    d.appendChild(err);
    var go = btn(yes, "", function () {
      go.disabled = true; err.textContent = "";
      run().then(function (r) { if (!r.ok) { go.disabled = false; err.textContent = r.msg; return; } d.shut(); done(r.body); })
        .catch(function (e) { if (e.message === "auth") return; go.disabled = false; err.textContent = "No connection. Check Activity to see whether it went through."; });
    });
    d.appendChild(h("div", { cls: "dlg-acts" }, btn("Go back", "alt", d.shut), go));
    open(d);
  }
  /** A new password or PIN, shown once. Closing needs a tap on purpose, not Escape. */
  function showOnce(title, text, rows, copyText) {
    var d = dialog(title, text), box = h("div", { cls: "secret" });
    d.addEventListener("cancel", function (e) { e.preventDefault(); });
    rows.forEach(function (r) { box.appendChild(h("div", null, h("small", { text: r[0] }), h("code", { text: r[1] }))); });
    d.appendChild(box);
    d.appendChild(h("div", { cls: "dlg-acts" },
      btn("Copy", "alt", function () { navigator.clipboard.writeText(copyText).then(function () { toast("Copied."); }, function () { toast("Could not copy. Select the text and copy it."); }); }),
      btn("I have saved it", "", function () { d.shut(); })));
    open(d);
  }

  // ---------- restaurants ----------
  var PLAN = { full: "Full", sink: "Orders by message", menu_only: "Menu only" };
  var STATUS = { trial: ["Trial", "preparing"], active: ["Active", "served"], suspended: ["Paused", "cancelled"] };
  var views = {};
  function show(v) {
    S.view = v;
    document.querySelectorAll("[data-v]").forEach(function (b) { b.classList.toggle("on", b.dataset.v === v); if (b.dataset.v === v) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    clear(view); view.appendChild(h("p", { cls: "muted", text: "Loading…" }));
    Promise.resolve(views[v]()).catch(function (e) { if (e.message !== "auth") { clear(view); view.appendChild(h("section", { cls: "card" }, h("h2", { text: "This page did not load" }), h("p", { cls: "muted", text: "Check the internet connection, then open it again." }))); } });
  }
  document.querySelectorAll("[data-v]").forEach(function (b) { b.addEventListener("click", function () { show(b.dataset.v); }); });

  views.shops = function () {
    return api("GET", "shops").then(function (r) {
      if (!r.ok) throw new Error(r.msg);
      S.shops = r.body.shops; S.base = r.body.base_url; clear(view);
      var list = h("div");
      var find = h("input", { cls: "find", type: "search", placeholder: "Find by name, link or email", "aria-label": "Find a restaurant", on: { input: draw } });
      function draw() {
        var q = find.value.trim().toLowerCase(); clear(list);
        var hit = S.shops.filter(function (s) { return !q || (s.name + " " + s.slug + " " + s.owners.map(function (o) { return o.email; }).join(" ")).toLowerCase().indexOf(q) >= 0; });
        hit.forEach(function (s) { list.appendChild(shopCard(s)); });
        if (!hit.length) list.appendChild(h("section", { cls: "card" }, h("p", { cls: "muted", text: q ? "No restaurant matches that." : "No restaurants yet. Add the first one." })));
      }
      if (S.shops.length > 3) view.appendChild(find);
      view.appendChild(list); draw();
    });
  };
  function field(k, v) { return h("div", null, h("dt", { text: k }), h("dd", { text: v })); }
  function shopCard(s) {
    var paused = s.status === "suspended", st = STATUS[s.status] || [s.status, ""];
    var owner = s.owners[0], again = function () { show("shops"); };
    var acts = h("div", { cls: "acts" });
    s.owners.forEach(function (o) {
      acts.appendChild(btn(s.owners.length > 1 ? "Reset password: " + o.email : "Reset owner password", "alt", function () {
        confirmStep("Reset the owner password of " + s.name + "?", o.email + " gets a new password. The old one stops working now, and any browser signed in as them is signed out within 15 minutes.", "Reset password",
          function () { return api("POST", "shops/" + s.id + "/owners/" + o.id + "/reset-password"); },
          function (b) { showOnce("New password for " + s.name, "Send it to the owner privately. It is not shown again. They can change it under Settings." + (paused ? " They can sign in once the restaurant is no longer paused." : ""), [["Email", b.email], ["New password", b.password]], "Dashboard: " + S.base + "/owner/\nEmail: " + b.email + "\nPassword: " + b.password); again(); });
      }));
    });
    acts.appendChild(btn("Reset staff PIN", "alt", function () {
      confirmStep("Reset the staff PIN of " + s.name + "?", "The old PIN stops working now. Every tablet locks within 15 minutes, and staff unlock it with the new PIN. Tablets locked after wrong PINs are unlocked.", "Reset PIN",
        function () { return api("POST", "shops/" + s.id + "/reset-pin"); },
        function (b) { showOnce("New staff PIN for " + s.name, "Send it to the owner or the counter. It is not shown again.", [["Staff PIN", b.pin]], b.pin); again(); });
    }));
    if (s.locked_tablets) acts.appendChild(btn("Unlock " + (s.locked_tablets === 1 ? "the tablet" : s.locked_tablets + " tablets"), "alt", function () {
      confirmStep("Unlock tablets at " + s.name + "?", "Someone typed the wrong PIN five times. This lets staff try again now, with the same PIN.", "Unlock", function () { return api("POST", "shops/" + s.id + "/unlock-tablets"); },
        function () { toast("Unlocked. Staff can type the PIN again."); again(); });
    }));
    acts.appendChild(btn("Change plan", "alt", function () {
      var sel = h("select", { "aria-label": "Plan" });
      Object.keys(PLAN).forEach(function (k) { sel.appendChild(h("option", { value: k, text: PLAN[k] })); }); sel.value = s.tier;
      confirmStep("Change the plan of " + s.name, "Now: " + PLAN[s.tier] + ". Leaving Full hides the order board, bills and reports. Stored orders and invoices are kept and come back if they return to Full.", "Change plan",
        function () { return api("PUT", "shops/" + s.id + "/tier", { tier: sel.value }); }, function (b) { toast(s.name + " is on the " + PLAN[b.tier] + " plan."); again(); }, sel);
    }));
    acts.appendChild(btn(paused ? "Resume" : "Pause", paused ? "" : "danger", function () {
      confirmStep((paused ? "Resume " : "Pause ") + s.name + "?", paused ? "Guests can open the menu and order again, and the owner can sign in." :
        "Guests cannot open the menu or order, and the owner cannot sign in. Staff can still finish, print and close bills that are open" + (s.open_bills ? " (" + s.open_bills + " now)" : "") + ". Nothing is deleted.", paused ? "Resume" : "Pause",
        function () { return api("PUT", "shops/" + s.id + "/paused", { paused: !paused }); }, function () { toast(s.name + (paused ? " is running again." : " is paused.")); again(); });
    }));
    return h("section", { cls: "card" + (paused ? " paused" : ""), "data-shop": s.slug },
      h("div", { cls: "shop-h" }, h("h2", { text: s.name }), h("span", { cls: "pill " + st[1], text: st[0] })),
      h("dl", { cls: "shop-f" }, field("Owner", owner ? s.owners.map(function (o) { return o.email; }).join(", ") : "No owner login"), field("Link name", s.slug), field("Plan", PLAN[s.tier] || s.tier),
        field("Added", when(s.created_at)), field("Last order", when(s.last_order_at)), field("Open bills", String(s.open_bills))), acts);
  }

  // ---------- add ----------
  views.add = function () {
    clear(view);
    var f = {
      name: h("input", { required: "", maxlength: "80", placeholder: "Ama's Kitchen" }), email: h("input", { type: "email", required: "", placeholder: "owner@example.bt" }), owner: h("input", { maxlength: "80", placeholder: "Optional" }),
      tables: h("input", { type: "number", min: "0", max: "200", value: "10", required: "" }), slug: h("input", { maxlength: "40", placeholder: "Made from the name" }), tier: h("select"),
      gst: h("input", { type: "checkbox" }), tin: h("input", { maxlength: "30", placeholder: "Needed if GST registered" }), prefix: h("input", { maxlength: "6", placeholder: "Made from the initials" }), menu: h("input", { type: "file", accept: ".csv,text/csv" })
    };
    Object.keys(PLAN).forEach(function (k) { f.tier.appendChild(h("option", { value: k, text: PLAN[k] })); });
    var err = h("p", { cls: "err full", role: "alert" }), go = h("button", { cls: "btn", text: "Add restaurant" });
    function l(text, el, hint) { return h("label", null, text, el, hint ? h("small", { text: hint }) : null); }
    var form = h("form", { cls: "adm-form", on: { submit: function (e) {
      e.preventDefault(); go.disabled = true; err.textContent = "";
      var file = f.menu.files[0];
      (file ? file.text() : Promise.resolve("")).then(function (csv) {
        return api("POST", "shops", { name: f.name.value, owner_email: f.email.value.trim(), owner_name: f.owner.value, tables: Number(f.tables.value), slug: f.slug.value, tier: f.tier.value, gst_registered: f.gst.checked, tin: f.tin.value, invoice_prefix: f.prefix.value, menu_csv: csv });
      }).then(function (r) {
        go.disabled = false;
        if (!r.ok) { err.textContent = r.msg; return; }
        var b = r.body, base = S.base || location.origin;
        show("shops");
        showOnce(b.name + " is ready", b.tables + " tables, " + b.dishes + " dishes. Send these to the owner privately. They are not shown again.", [["Dashboard", base + "/owner/"], ["Email", b.owner_email], ["Password", b.password], ["Staff PIN", b.pin]],
          b.name + "\nDashboard: " + base + "/owner/\nEmail: " + b.owner_email + "\nPassword: " + b.password + "\nStaff PIN: " + b.pin + "\nKitchen tablet: " + base + "/staff/");
      }).catch(function (e) { go.disabled = false; if (e.message !== "auth") err.textContent = "No connection. Look under Restaurants before you try again: it may have been added."; });
    } } },
      l("Restaurant name", f.name), l("Owner's email", f.email, "One email can own only one restaurant."), l("Owner's name", f.owner), l("Tables", f.tables, "Named T1, T2 and so on, each with a QR code."), l("Plan", f.tier),
      l("Link name", f.slug, "Lowercase letters, numbers and hyphens."), l("Invoice prefix", f.prefix), h("label", { cls: "check" }, f.gst, "GST registered"), l("TIN", f.tin), l("Menu sheet (CSV)", f.menu, "Optional. The owner can type the menu instead."),
      err, h("div", { cls: "full" }, go));
    view.appendChild(h("section", { cls: "card" }, h("h2", { text: "Add a restaurant" }), h("p", { cls: "muted", text: "Creates the owner login, the staff PIN and the tables." }), form));
  };

  // ---------- activity ----------
  var ACT = { sign_in: "Signed in", reset_owner_password: "Reset the owner password", reset_staff_pin: "Reset the staff PIN", unlock_tablets: "Unlocked tablets", pause: "Paused", resume: "Resumed", change_plan: "Changed the plan", add_restaurant: "Added the restaurant" };
  function detail(a) {
    var d = a.detail || {};
    if (a.action === "change_plan") return (PLAN[d.from] || d.from) + " to " + (PLAN[d.to] || d.to);
    if (a.action === "reset_owner_password") return d.owner || "";
    if (a.action === "add_restaurant") return d.owner + ", " + (PLAN[d.plan] || d.plan) + " plan";
    if (a.action === "unlock_tablets") return d.tablets_unlocked + " unlocked";
    return "";
  }
  views.log = function () {
    return api("GET", "actions").then(function (r) {
      if (!r.ok) throw new Error(r.msg);
      clear(view);
      var tb = h("tbody");
      r.body.actions.forEach(function (a) { tb.appendChild(h("tr", null, h("td", { text: when(a.at) }), h("td", { text: ACT[a.action] || a.action }), h("td", { text: a.shop || "" }), h("td", { text: detail(a) }))); });
      view.appendChild(h("section", { cls: "card" }, h("h2", { text: "Activity" }), h("p", { cls: "muted", text: "The last 100 things done on this page. Entries cannot be changed or removed. If you see one that was not you, reset this login." }),
        h("div", { cls: "tw log" }, h("table", null, h("thead", null, h("tr", null, h("th", { text: "When" }), h("th", { text: "What" }), h("th", { text: "Restaurant" }), h("th", { text: "Details" }))), tb))));
    });
  };

  api("GET", "me").then(function (r) { if (r.ok) start(r.body.email); else login(); }).catch(function () { login("No connection. Check the internet and try again."); });
})();
