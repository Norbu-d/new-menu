/* Super admin page. No framework, no build step. Text only through textContent: restaurant names are
 * typed by other people. The session is an httpOnly cookie, so there is no token here to steal. */
(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); };
  var view = $("#view"), S = { view: "shops", shops: [], base: "", trusted: false };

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
        if (r.status === 403 && j && j.error && j.error.code === "CONFIRM_CODE") return askCode().then(function (ok) { return ok ? api(method, path, body) : { ok: false, body: null, msg: "Nothing was changed. This needs " + (S.trusted ? "your password." : "a new code from your phone.") }; });
        return { ok: r.ok, code: j && j.error ? j.error.code : "", body: j, msg: j && j.error ? (j.error.issues && j.error.issues[0] ? j.error.issues[0].message : j.error.message) : "That did not work. Nothing was changed." };
      }); });
  }

  /** A change needs a code from the last 10 minutes, or the password on a trusted laptop. Ask, then the change goes on by itself. */
  function askCode() {
    return new Promise(function (done, fail) {
      var own = S.trusted, d = dialog("Is it really you?", (own ? "Type your password." : "Type the 6 digits your authenticator app shows now.") + " You will not be asked again for 10 minutes."), err = h("p", { cls: "err", role: "alert" });
      var inp = own ? h("input", { type: "password", autocomplete: "current-password", "aria-label": "Your password", required: "" }) :
        h("input", { inputmode: "numeric", autocomplete: "one-time-code", maxlength: "7", placeholder: "6 digits", "aria-label": "Code from your authenticator app", required: "" }), go = h("button", { cls: "btn", text: "Continue" });
      function stop() { d.shut(); done(false); }
      d.addEventListener("cancel", function () { done(false); });
      d.appendChild(h("form", { on: { submit: function (e) {
        e.preventDefault(); go.disabled = true; err.textContent = "";
        api("POST", "confirm", own ? { password: inp.value } : { code: inp.value }).then(function (r) { if (r.ok) { d.shut(); done(true); return; }
          if (r.code === "NEED_CODE") { S.trusted = false; d.shut(); askCode().then(done, fail); return; }
          go.disabled = false; err.textContent = r.msg; inp.value = ""; inp.focus(); })
          .catch(function (x) { if (x.message === "auth") return fail(x); go.disabled = false; err.textContent = "No connection. Check the internet and try again."; });
      } } }, inp, err, h("div", { cls: "dlg-acts" }, btn("Go back", "alt", stop), go)));
      open(d); inp.focus();
    });
  }

  // ---------- sign in ----------
  function login(msg) {
    document.querySelectorAll("dialog").forEach(function (d) { d.remove(); });
    $("#shell").hidden = true; clear(view); $("#login").hidden = false; $("#news").hidden = true; $("#l-err").textContent = msg || ""; $("#l-pw").value = ""; $("#l-code").value = "";
    $("#l-trust").checked = false; second(true); $("#l-email").focus();
    return api("GET", "laptop").then(function (r) { second(!(r.ok && r.body.trusted)); }).catch(function () {});
  }
  /** Show or hide the code field. */
  function second(on) { $("#l-2nd").hidden = !on; $("#l-code").required = on; $("#l-known").hidden = on; }
  function start(b) { S.trusted = !!b.trusted; $("#login").hidden = true; $("#shell").hidden = false; $("#who").textContent = "Signed in as " + b.email; show("shops"); }
  $("#login").addEventListener("submit", function (e) {
    e.preventDefault(); var go = $("#l-go"); go.disabled = true; $("#l-err").textContent = "";
    api("POST", "login", { email: $("#l-email").value, password: $("#l-pw").value, code: $("#l-code").value, trust: $("#l-trust").checked }).then(function (r) {
      go.disabled = false; $("#l-code").value = "";
      if (!r.ok) {
        $("#l-err").textContent = r.msg; if (!$("#l-2nd").hidden) { $("#l-code").focus(); return; }
        $("#l-pw").focus(); api("GET", "laptop").then(function (x) { if (x.ok && !x.body.trusted) { second(true); $("#l-err").textContent = "This laptop needs a code from your phone again."; $("#l-code").focus(); } }).catch(function () {}); return;
      }
      $("#l-pw").value = ""; start(r.body); tell(r.body.news || {});
    }).catch(function () { go.disabled = false; $("#l-err").textContent = "No connection. Check the internet and try again."; });
  });
  /** Was the last sign-in you, and has anyone been guessing codes? */
  function tell(n) {
    var el = $("#news"), odd = n.wrong_codes || n.ended_other;
    el.textContent = (n.previous_at ? "Last sign-in: " + when(n.previous_at) + "." : "This is the first sign-in.") +
      (n.wrong_codes ? " Before this sign-in, someone typed the right password with a wrong code " + (n.wrong_codes === 1 ? "once" : n.wrong_codes + " times") + "." : "") +
      (n.ended_other ? " Another browser was still signed in and is now signed out." : "") +
      (n.previous_at || odd ? " If that was not you, reset this login." : "");
    el.classList.toggle("odd", !!odd); el.hidden = false;
  }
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
    var F = s.features, feats = h("div", { cls: "feats" }, h("h3", { text: "Extra features" }),
      feature(s, "pickup", "Pickup orders", F.pickup, F.open_pickup ? F.open_pickup + " open now" : "One QR code, each guest orders with a name", again),
      feature(s, "table_ring", "Ring for table guests", F.table_ring, "Staff tap Ready and the guest's phone rings", again),
      feature(s, "phone_orders", "Phone orders", F.phone_orders, F.waiting_phone ? F.waiting_phone + " waiting now" : "Staff save orders from callers for a later time", again));
    return h("section", { cls: "card" + (paused ? " paused" : ""), "data-shop": s.slug },
      h("div", { cls: "shop-h" }, h("h2", { text: s.name }), h("span", { cls: "pill " + st[1], text: st[0] })),
      h("dl", { cls: "shop-f" }, field("Owner", owner ? s.owners.map(function (o) { return o.email; }).join(", ") : "No owner login"), field("Link name", s.slug), field("Plan", PLAN[s.tier] || s.tier),
        field("Added", when(s.created_at)), field("Last order", when(s.last_order_at)), field("Open bills", String(s.open_bills))), feats, acts);
  }
  function orders(n) { return n + (n === 1 ? " order is" : " orders are"); }
  /** Only this page can switch these. The owner sees the result, not the switch. */
  function feature(s, key, name, on, note, again) {
    var say = {
      pickup: ["Guests can scan one code, order with their name and collect at the counter. The owner then prints the poster and chooses when guests pay, under Settings. Tables keep working as before.",
        "New pickup orders stop now, and the printed code tells guests to order at the counter. No order is lost: " + (s.features.open_pickup ? orders(s.features.open_pickup) + " open now, and staff finish " + (s.features.open_pickup === 1 ? "it" : "them") + " on the board as usual." : "none is open now, and one that arrives in this moment stays on the board until staff finish it.")],
      table_ring: ["Staff get a Ready button on table orders. The phone that ordered then rings until the food is collected.", "Staff go back to one Served button. A guest who is being called now is still called until staff finish that order."],
      phone_orders: ["Staff get a Phone tab. They save a caller's order for a time, and the board rings before it has to be cooked. Guests can collect it or eat in.",
        "Staff can no longer save new phone orders. " + (s.features.waiting_phone ? orders(s.features.waiting_phone) + " waiting now and can still be started or cancelled." : "None is waiting now.")]
    }[key];
    return h("div", { cls: "feat" }, h("div", null, h("b", { text: name }), h("small", { text: note })), h("span", { cls: "pill " + (on ? "served" : ""), text: on ? "On" : "Off" }),
      btn(on ? "Turn off" : "Turn on", "alt", function () {
        confirmStep((on ? "Turn off " : "Turn on ") + name.toLowerCase() + " at " + s.name + "?", say[on ? 1 : 0], on ? "Turn off" : "Turn on", function () { return api("PUT", "shops/" + s.id + "/features/" + key, { on: !on }); },
          function (b) { toast(name + (b.on ? ": on at " : ": off at ") + s.name + "." + (!b.on && key !== "table_ring" && b.open_orders ? " " + orders(b.open_orders) + " still open for staff to finish." : "")); again(); });
      }));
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
  var FEAT = { pickup: "Pickup orders", table_ring: "Ring for table guests", phone_orders: "Phone orders" };
  var ACT = { sign_in: "Signed in", wrong_code: "Wrong code typed", login_reset: "This login was reset", trust_laptop: "Trusted a laptop for 10 days", forget_laptops: "Forgot trusted laptops", change_password: "Changed the password of this login", feature_on: "Turned on a feature", feature_off: "Turned off a feature", reset_owner_password: "Reset the owner password", reset_staff_pin: "Reset the staff PIN", unlock_tablets: "Unlocked tablets", pause: "Paused", resume: "Resumed", change_plan: "Changed the plan", add_restaurant: "Added the restaurant" };
  function detail(a) {
    var d = a.detail || {};
    if (a.action === "change_plan") return (PLAN[d.from] || d.from) + " to " + (PLAN[d.to] || d.to);
    if (a.action === "reset_owner_password") return d.owner || "";
    if (a.action === "add_restaurant") return d.owner + ", " + (PLAN[d.plan] || d.plan) + " plan";
    if (a.action === "sign_in") return [d.trusted_laptop ? "Trusted laptop, no code" : "", d.ended_other ? "signed out another browser" : ""].filter(Boolean).join(", ");
    if (a.action === "wrong_code") return d.paused ? "Fifth in a row: login paused for 15 minutes" : "";
    if (FEAT[d.feature]) return FEAT[d.feature] + (d.open_orders ? ", " + d.open_orders + " still open then" : "");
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

  // ---------- my login ----------
  views.me = function () {
    clear(view);
    var now = h("input", { type: "password", autocomplete: "current-password", required: "" }), a = h("input", { type: "password", autocomplete: "new-password", minlength: "12", required: "" }), b = h("input", { type: "password", autocomplete: "new-password", required: "" });
    var err = h("p", { cls: "err full", role: "alert" }), go = h("button", { cls: "btn", text: "Change password" });
    function l(t, i, s) { return h("label", null, t, i, s ? h("small", { text: s }) : null); }
    var form = h("form", { cls: "adm-form", on: { submit: function (e) {
      e.preventDefault(); err.textContent = ""; if (a.value !== b.value) { err.textContent = "The two new passwords are not the same."; b.focus(); return; }
      go.disabled = true;
      api("POST", "password", { current: now.value, next: a.value }).then(function (r) {
        go.disabled = false; if (!r.ok) { err.textContent = r.msg; return; }
        S.trusted = false; views.me(); toast("Password changed. Your next sign-in needs a code once.");
      }).catch(function (x) { if (x.message !== "auth") { go.disabled = false; err.textContent = "No connection. The password may not have changed: check before you try again."; } });
    } } }, l("Password now", now), l("New password", a, "12 or more characters. Four unrelated words are easy to remember."), l("New password again", b), err, h("div", { cls: "full" }, go));
    view.appendChild(h("section", { cls: "card" }, h("h2", { text: "Change your password" }), h("p", { cls: "muted", text: "Trusted laptops, this one too, then need a code from your phone once more." }), form));
    view.appendChild(h("section", { cls: "card" }, h("h2", { text: "Trusted laptops" }),
      h("p", { cls: "muted", text: (S.trusted ? "This laptop is trusted: it asks for a code once every 10 days." : "This browser is not trusted: it asks for a code at every sign-in. To change that, switch on 'This is my own laptop' when you sign in.") + " If a laptop is lost or sold, make all of them ask again." }),
      btn("Ask for a code everywhere", "alt", function () { api("POST", "forget-laptops").then(function (r) { if (!r.ok) return toast(r.msg); S.trusted = false; views.me(); toast("Done. Every laptop needs a code at its next sign-in."); }).catch(function (x) { if (x.message !== "auth") toast("No connection. Nothing was changed."); }); })));
    return Promise.resolve();
  };

  api("GET", "me").then(function (r) { if (r.ok) start(r.body); else login(); }).catch(function () { login("No connection. Check the internet and try again."); });
})();
