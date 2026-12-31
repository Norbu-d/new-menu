/* Orders taken on the phone (D-38): the Phone tab, the form, and the ticket that shows up in New when it is
 * time to cook. app.js draws the board and calls in here. Everything needs a connection. */
window.PhoneBoard = function (k) {
  "use strict";
  var h = k.h, form = null, busy = {}, TZ = "Asia/Thimphu", MIN = 60000, DAY = 24 * 60 * MIN;
  var BEFORE = [[0, "At that time"], [15, "15 minutes before"], [30, "30 minutes before"], [45, "45 minutes before"], [60, "1 hour before"], [90, "1½ hours before"], [120, "2 hours before"], [180, "3 hours before"]];

  function list() { var p = k.phone(); return p ? p.orders : []; }
  function ms(o) { return Date.parse(o.created_at); }
  function isDue(o) { return ms(o) <= k.now(); }
  function due() { return list().filter(isDue); }

  // Bhutan time, whatever the tablet's own clock is set to.
  function clock(t) { return new Date(t).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }); }
  function dayOf(t) { return new Date(t + 6 * 60 * MIN).toISOString().slice(0, 10); } // yyyy-mm-dd
  function dayName(t) {
    var d = dayOf(t), now = k.now();
    return d === dayOf(now) ? "Today" : d === dayOf(now + DAY) ? "Tomorrow" : new Date(t).toLocaleDateString("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" });
  }
  function when(iso) { var t = Date.parse(iso), d = dayName(t); return (d === "Today" ? "" : d + ", ") + clock(t); }
  function err(r, d) { return (r.body && r.body.error && r.body.error.message) || d; }
  function offline(e) { if (e.message !== "auth" && e.message !== "upgrade") k.toast("Needs a connection. Nothing was changed."); }

  function post(o, url, body, onOk, onAsk) {
    if (busy[o.id]) return;
    busy[o.id] = true; k.render();
    k.api("POST", url, body).then(function (r) {
      delete busy[o.id];
      if (r.ok) onOk(r.body);
      else if (onAsk && r.body && r.body.error && r.body.error.code === "WHOSE_BILL") onAsk();
      else k.toast(err(r, "That was not saved. Try again."), 7000);
      k.render();
    }).catch(function (e) { delete busy[o.id]; k.render(); offline(e); });
  }
  function drop(o) { var p = k.phone(); if (p) p.orders = p.orders.filter(function (x) { return x.id !== o.id; }); }
  function start(o) {
    post(o, "/staff/phone-orders/" + o.id + "/start", {}, function (r) { drop(o); k.toast(r.name + " is now order #" + r.short_code + ". The kitchen can cook it."); });
  }

  // ---------- giving guests a table ----------
  function dialog(title, text) {
    var d = h("dialog");
    d.shut = function () { d.close(); d.remove(); };
    d.appendChild(h("h3", { text: title }));
    if (text) d.appendChild(h("p", { cls: "muted", text: text }));
    return d;
  }
  function back(d, text) { d.appendChild(h("button", { type: "button", cls: "danger", text: text, on: { click: d.shut } })); k.modal(d); }
  function seat(o) {
    var d = dialog("Which table for " + o.name + "?", o.phone_wait ? "The kitchen starts cooking now, and the order goes on this table's bill." : "The order goes on this table's bill.");
    var grid = h("div", { cls: "tables" });
    k.phone().tables.slice().sort(function (a, b) { return a.label.localeCompare(b.label, "en", { numeric: true }); }).forEach(function (t) {
      var bill = k.billAt(t.id);
      grid.appendChild(h("button", { type: "button", cls: bill ? "used" : "", on: { click: function () { d.shut(); sit(o, t); } } }, h("b", { text: t.label }), h("small", { text: bill ? "Open bill" : "Free" })));
    });
    d.appendChild(grid.firstChild ? grid : h("p", { text: "There are no tables. The owner adds them on the Tables page." }));
    back(d, "Not yet");
  }
  function sit(o, t, party) {
    var body = { table_id: t.id };
    if (party) body.party = party;
    post(o, o.phone_wait ? "/staff/phone-orders/" + o.id + "/start" : "/staff/orders/" + o.id + "/seat", body, function () {
      if (o.phone_wait) drop(o);
      k.toast(o.name + " is at table " + t.label + ".");
    }, function () {
      var bill = k.billAt(t.id), d = dialog("Table " + t.label + " has an unpaid bill" + (bill ? " of " + k.money(bill.total_so_far) : ""), "Is that " + o.name + "'s group?");
      d.appendChild(h("button", { type: "button", text: "Yes, put it on the same bill", on: { click: function () { d.shut(); sit(o, t, "join"); } } }));
      d.appendChild(h("button", { type: "button", text: "No, start a new bill for " + o.name, on: { click: function () { d.shut(); sit(o, t, "new"); } } }));
      back(d, "Choose another table");
    });
  }

  function cancel(o) {
    var d = dialog("Cancel the phone order for " + o.name + "?", "Nothing is cooked yet. The owner sees it on the Cancellations page.");
    k.reasons(d, ["Nobody came", "Caller cancelled", "Entered by mistake"], "Cancel with this reason", function (r) {
      d.shut(); post(o, "/staff/phone-orders/" + o.id + "/cancel", { reason: r }, function () { drop(o); k.toast("Cancelled."); });
    });
    back(d, "Keep the order");
  }

  // ---------- tickets ----------
  /** Who called, for when, and how to reach them. Also used on the ticket once it is cooking (pickup.js). */
  function facts(p) {
    return h("div", { cls: "ph-facts" },
      h("b", { text: (p.kind === "eat_in" ? "Eats in" : "Collects") + ", " + when(p.due_at) }),
      p.phone ? h("a", { href: "tel:" + p.phone.replace(/[^\d+]/g, ""), text: p.phone }) : null,
      p.note ? h("span", { cls: "n", text: p.note }) : null);
  }
  function btn(o, cls, text, fn) { var b = h("button", { type: "button", cls: cls, text: text, on: { click: fn } }); if (busy[o.id]) b.disabled = true; return b; }
  function card(o) {
    var ready = isDue(o);
    var el = h("article", { cls: "card pk ph " + (ready ? "pending" : "later") + (ready && k.fresh(o.id + ":due") ? " fresh" : "") },
      h("div", { cls: "head" }, h("span", { cls: "kind", text: "Phone" }), h("span", { cls: "multi", hidden: "" }), h("span", { cls: "meta" }, h("span", { cls: "age" })), h("span", { cls: "tbl", text: o.name })),
      facts(o.phone));
    var ul = h("ul", { cls: "items" });
    o.items.forEach(function (i) {
      ul.appendChild(h("li", { cls: i.drink ? "drink" : "food" }, h("div", { cls: "line" }, h("span", { cls: "it" }, h("b", { cls: "q", text: i.qty + "×" }), " " + i.name_snapshot)), i.note ? h("span", { cls: "n", text: i.note }) : null));
    });
    el.appendChild(ul);
    if (!ready) el.appendChild(h("p", { cls: "paytag ring" }, h("span", { text: "Rings " + when(o.created_at) })));
    var acts = h("div", { cls: "acts" }, btn(o, ready ? "go" : "serve", "Start cooking", function () { start(o); }));
    if (o.phone.kind === "eat_in") acts.appendChild(btn(o, "again", "They are here", function () { seat(o); }));
    acts.appendChild(h("button", { type: "button", cls: "more", "aria-label": "More for " + o.name, text: "⋯", on: { click: function () {
      var d = dialog(o.name + ", " + when(o.phone.due_at));
      d.appendChild(h("button", { type: "button", text: "Change this order", on: { click: function () { d.shut(); open(o); k.show(); } } }));
      d.appendChild(h("button", { type: "button", text: "Cancel this order", on: { click: function () { d.shut(); cancel(o); } } }));
      back(d, "Back");
    } } }));
    el.appendChild(acts);
    return el;
  }

  // ---------- the form ----------
  // One element that stays in place while the board updates around it, so nothing typed is lost.
  function open(o) {
    var items = {}, notes = {}, id = o ? o.id : k.uuid(), saving = false, before = 30, eat = !!o && o.phone.kind === "eat_in";
    try { before = Number(localStorage.getItem("phone-before") || 30); } catch (e) {}
    if (o) { before = Math.round((Date.parse(o.phone.due_at) - ms(o)) / MIN); o.items.forEach(function (i) { items[i.id] = (items[i.id] || 0) + i.qty; if (i.note) notes[i.id] = i.note; }); }
    function input(attrs, v) { var i = h("input", attrs); if (v) i.value = v; return i; }
    function label(text, el, cls) { return h("label", { cls: cls || "" }, text, el); }
    var name = input({ type: "text", maxlength: "20", autocomplete: "off", autocapitalize: "words", placeholder: "e.g. Dorji" }, o && o.name);
    var phone = input({ type: "tel", maxlength: "20", autocomplete: "off", placeholder: "e.g. 17 12 34 56" }, o && o.phone.phone);
    var note = input({ type: "text", maxlength: "200", autocomplete: "off", placeholder: "e.g. 6 people, paid Nu 500 by mBoB" }, o && o.phone.note);
    var start = o ? Date.parse(o.phone.due_at) : Math.ceil((k.now() + 60 * MIN) / (15 * MIN)) * 15 * MIN;
    var day = h("select"), time = input({ type: "time" }, new Date(start + 6 * 60 * MIN).toISOString().slice(11, 16)), ring = h("select");
    var first = Math.min(k.now(), start);
    for (var n = 0; n <= 31; n++) { var t = first + n * DAY; day.appendChild(h("option", { value: dayOf(t), text: dayName(t) })); }
    day.value = dayOf(start);
    if (!BEFORE.some(function (b) { return b[0] === before; })) ring.appendChild(h("option", { value: String(before), text: before + " minutes before" }));
    BEFORE.forEach(function (b) { ring.appendChild(h("option", { value: String(b[0]), text: b[1] })); });
    ring.value = String(before);

    function seg(aria, a, b, on, pick) {
      var box = h("div", { cls: "seg", role: "group", "aria-label": aria });
      [[false, a], [true, b]].forEach(function (x) {
        box.appendChild(h("button", { type: "button", "aria-pressed": String(on === x[0]), text: x[1], on: { click: function (ev) {
          pick(x[0]); box.querySelectorAll("button").forEach(function (y) { y.setAttribute("aria-pressed", String(y === ev.currentTarget)); });
        } } }));
      });
      return box;
    }
    var later = true, timing = h("div", { cls: "ph-row" }, label("Day", day), label("Time they want it", time), label("Ring the kitchen", ring, "wide"));
    var e = h("p", { cls: "err", role: "alert" }), sum = h("b"), dishes = h("div", { cls: "ph-dishes" }), find = input({ type: "search", placeholder: "Find a dish", "aria-label": "Find a dish" });
    var save = h("button", { type: "button", cls: "go", text: "Save phone order", on: { click: send } });
    var menu = k.menu(), rows = [], heads = [], cat = null, head = null;

    function total() {
      var count = 0, nu = 0;
      menu.forEach(function (m) { count += items[m.id] || 0; nu += (items[m.id] || 0) * Number(m.price); });
      sum.textContent = count ? count + (count === 1 ? " item, " : " items, ") + k.money(nu) : "No dishes yet";
    }
    menu.forEach(function (m) {
      if (m.category !== cat) { cat = m.category; head = { el: h("h3", { text: cat }), rows: [] }; heads.push(head); dishes.appendChild(head.el); }
      var q = h("b"), text = input({ type: "text", maxlength: "140", autocomplete: "off", placeholder: "Note, e.g. less chilli", "aria-label": "Note for " + m.name }, notes[m.id]);
      var minus = h("button", { type: "button", cls: "st", "aria-label": "Take one " + m.name + " off", text: "−" }), plus = h("button", { type: "button", cls: "st", "aria-label": "Add one " + m.name, text: "+" });
      var row = h("div", { cls: "mi" }, h("span", null, m.name, h("small", { cls: "left", text: k.money(m.price) + (m.available ? "" : ", sold out now") })), h("span", { cls: "stepper" }, minus, q, plus), text);
      function set(v) { items[m.id] = Math.max(0, Math.min(50, v)); var c = items[m.id]; q.textContent = String(c); minus.disabled = !c; row.classList.toggle("picked", c > 0); text.hidden = !c; total(); }
      minus.addEventListener("click", function () { set(items[m.id] - 1); });
      plus.addEventListener("click", function () { set(items[m.id] + 1); });
      text.addEventListener("input", function () { notes[m.id] = text.value; });
      set(items[m.id] || 0);
      rows.push(row); head.rows.push({ el: row, key: (m.name + " " + m.category).toLowerCase() }); dishes.appendChild(row);
    });
    find.addEventListener("input", function () {
      var f = find.value.trim().toLowerCase();
      heads.forEach(function (x) { var any = false; x.rows.forEach(function (r) { var hit = r.key.indexOf(f) >= 0; r.el.hidden = !hit; any = any || hit; }); x.el.hidden = !any; });
    });

    function fail(msg, el) { e.textContent = msg; if (el) el.focus(); }
    function send() {
      if (saving) return;
      e.textContent = "";
      var picked = menu.filter(function (m) { return items[m.id] > 0; }).map(function (m) { var n = (notes[m.id] || "").trim(); return n ? { item_id: m.id, qty: items[m.id], note: n } : { item_id: m.id, qty: items[m.id] }; });
      if (!name.value.trim()) return fail("Type the caller's name.", name);
      if (later && !time.value) return fail("Choose a time.", time);
      if (!picked.length) return fail("Choose at least one dish.");
      var at = later ? day.value + "T" + time.value + ":00+06:00" : new Date(k.now()).toISOString();
      var same = o && Date.parse(at) === Math.floor(Date.parse(o.phone.due_at) / MIN) * MIN;
      if (later && !same && Date.parse(at) < k.now() - MIN) return fail("That time has already passed.", time);
      saving = true; save.disabled = true;
      var body = { kind: eat ? "eat_in" : "collect", name: name.value, phone: phone.value, note: note.value, due_at: same ? o.phone.due_at : at, ring_before: later ? Number(ring.value) : 0, items: picked };
      k.api("PUT", "/staff/phone-orders/" + id, body).then(function (r) {
        saving = false; save.disabled = false;
        if (!r.ok) {
          var bad = ((r.body && r.body.error && r.body.error.issues) || []).map(function (i) { return i.path; });
          return fail(bad.indexOf("name") >= 0 ? "Use up to 20 letters or numbers for the name." : bad.indexOf("phone") >= 0 ? "Check the phone number." : err(r, "That was not saved. Try again."));
        }
        if (later) try { localStorage.setItem("phone-before", ring.value); } catch (x) {}
        form = null;
        k.toast(later && Date.parse(at) - body.ring_before * MIN > k.now() ? "Saved. The kitchen rings " + when(new Date(Date.parse(body.due_at) - body.ring_before * MIN).toISOString()) + "." : "Saved. It is under New on the Orders tab.", 6000);
        k.render(); window.scrollTo(0, 0);
      }).catch(function (x) { saving = false; save.disabled = false; if (x.message !== "auth" && x.message !== "upgrade") fail("No connection, so it may not be saved. Tap Save again. It is never saved twice."); });
    }

    form = h("div", { cls: "ph-form" },
      h("div", { cls: "ph-top" }, h("h2", { text: o ? "Change phone order" : "New phone order" }), h("button", { type: "button", cls: "clear", text: "Close", on: { click: function () { form = null; k.render(); } } })),
      h("section", { cls: "card" },
        seg("Collect or eat in", "They collect", "They eat in", eat, function (v) { eat = v; }),
        h("div", { cls: "ph-row" }, label("Name", name), label("Phone number", phone)),
        o ? null : seg("When", "Cook now", "For later", true, function (v) { later = v; timing.hidden = !v; }),
        timing, label("Note for staff", note)),
      find, dishes,
      h("div", { cls: "salebar" }, h("p", null, sum), e, h("div", { cls: "acts" }, save)));
    total();
  }

  function render(app) {
    if (form) { app.appendChild(form); return; }
    var wrap = h("div", { cls: "ph-tab" }), all = list(), now = all.filter(isDue), then = all.filter(function (o) { return !isDue(o); }), last = null, box = null;
    if (k.phone().enabled) wrap.appendChild(h("button", { type: "button", cls: "go ph-new", text: "New phone order", on: { click: function () { open(null); k.render(); window.scrollTo(0, 0); } } }));
    if (!all.length) wrap.appendChild(h("div", { cls: "empty", text: "No phone orders waiting." }));
    function group(title, o) { if (title !== last) { last = title; wrap.appendChild(h("h3", { text: title })); box = h("div", { cls: "cols" }); wrap.appendChild(box); } box.appendChild(card(o)); }
    now.forEach(function (o) { group("Cook now", o); });
    then.sort(function (a, b) { return a.phone.due_at.localeCompare(b.phone.due_at); }).forEach(function (o) { var d = dayName(Date.parse(o.phone.due_at)); group(d === "Today" ? "Later today" : d, o); });
    app.appendChild(wrap);
  }
  /** What the tab is drawn from. While the form is open nothing else may redraw it. */
  function sig() { return form ? "form" + (form.n = form.n || Math.random()) : JSON.stringify([k.phone(), due().length, busy, dayOf(k.now())]); }

  return { card: card, due: due, facts: facts, seat: seat, render: render, sig: sig, formOpen: function () { return !!form; }, count: function () { return list().length; }, isBusy: function (o) { return !!busy[o.id]; } };
};
