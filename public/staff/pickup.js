/* Pickup orders on the staff board (D-33): one named guest, one bill, collected at the counter.
 * app.js draws the lanes and calls in here for each pickup ticket, and for the Ready button on table
 * tickets where the shop calls its tables. Every step here needs a connection: a guest's phone rings. */
window.PickupBoard = function (k) {
  "use strict";
  var h = k.h, busy = {}, did = {};

  function readyAt(o) { return o.pickup ? o.ready_at : k.pickup().table_calls[o.id]; }
  /** A phone order of guests who eat in and have not arrived (D-38). */
  function noTable(o) { return !!o.phone && o.phone.kind === "eat_in"; }
  function waitsForPayment(o) { return o.status === "pending" && o.pay_first && !o.paid; }

  // One request per ticket at a time. The next snapshot shows the result, on every tablet.
  function send(o, url, body, onOk) {
    if (busy[o.id]) return;
    busy[o.id] = true; k.render();
    k.api("POST", url, body || {}).then(function (r) {
      delete busy[o.id];
      if (!r.ok) k.toast((r.body && r.body.error && r.body.error.message) || "That was not saved. Try again.", 7000);
      else if (onOk) onOk(r.body);
      k.render();
    }).catch(function (e) {
      delete busy[o.id]; k.render();
      if (e.message !== "auth" && e.message !== "upgrade") k.toast("Needs a connection. Try again.");
    });
  }
  function step(o, name, body, onOk) { send(o, "/staff/pickup/" + o.id + "/" + name, body, onOk); }
  function btn(o, cls, text, fn) { var b = h("button", { type: "button", cls: cls, text: text, on: { click: fn } }); if (busy[o.id]) b.disabled = true; return b; }

  function setReady(o) { send(o, "/staff/orders/" + o.id + "/ready", null, function () { var at = new Date().toISOString(); if (o.pickup) o.ready_at = at; else k.pickup().table_calls[o.id] = at; }); }
  function callAgain(o) { send(o, "/staff/orders/" + o.id + "/call", null, function () { k.toast("Calling " + (o.pickup ? o.name : "table " + o.table) + " again."); }); }

  function pay(o, method) {
    var s = { counter: true, total_so_far: o.total };
    function take(p) {
      step(o, "pay", { payment_method: p.payment_method, payment_app: p.payment_app, expected_total: o.total }, function (r) {
        o.paid = true;
        if (r.collected) { o.status = "served"; o.completed_at = new Date().toISOString(); }
        k.toast(o.name + " paid Nu " + r.document.total + (r.document.number ? ", invoice " + r.document.number : "") + ".");
      });
    }
    if (method === "online") k.payOnline(s, take); else k.payBill(s, method, take);
  }
  function payButtons(o) {
    return h("div", { cls: "acts pay" }, btn(o, "go", "Paid: Cash", function () { pay(o, "cash"); }), btn(o, "go", "Paid online", function () { pay(o, "online"); }));
  }

  function more(o) {
    var d = h("dialog");
    function shut() { d.close(); d.remove(); }
    function item(text, fn) { d.appendChild(h("button", { type: "button", text: text, on: { click: function () { shut(); fn(); } } })); }
    d.appendChild(h("h3", { text: o.name + ", #" + o.short_code }));
    if (noTable(o)) d.appendChild(h("p", { cls: "muted", text: "They eat in, so they pay on their table's bill. Choose the table when they arrive." }));
    else if (!o.paid) {
      if (!readyAt(o) && !waitsForPayment(o)) { item("Paid now: Cash", function () { pay(o, "cash"); }); item("Paid now: online", function () { pay(o, "online"); }); }
      item("Paid another way", function () { pay(o, "other"); });
    } else item("Open the receipt", function () { k.openDoc(o.session_id, "pdf"); });
    if (o.paid && !o.refunded) d.appendChild(h("p", { cls: "muted", text: "This order is paid. To cancel it, the owner first refunds the bill on the Orders page." }));
    else item(readyAt(o) ? "Nobody came: cancel it" : "Cancel this order", function () { cancel(o); });
    d.appendChild(h("button", { type: "button", cls: "danger", text: "Back", on: { click: shut } }));
    k.modal(d);
  }
  function cancel(o) {
    var d = h("dialog");
    function shut() { d.close(); d.remove(); }
    d.appendChild(h("h3", { text: "Cancel " + o.name + ", #" + o.short_code + "?" }));
    d.appendChild(h("p", { cls: "muted", text: "The name is free again at once. The owner sees every cancellation and its reason." }));
    k.reasons(d, o.phone ? ["Nobody came", "Caller cancelled", "Item out of stock"] : readyAt(o) ? ["Nobody came to collect it"] : ["Customer changed their mind", "Item out of stock", "Duplicate order"], "Cancel with this reason", function (r) {
      shut(); did[o.id] = 1;
      step(o, "cancel", { reason: r }, function () { o.status = "cancelled"; o.completed_at = new Date().toISOString(); });
    });
    d.appendChild(h("button", { type: "button", cls: "danger", text: "Keep the order", on: { click: shut } }));
    k.modal(d);
  }

  function card(o) {
    var ready = readyAt(o), wait = waitsForPayment(o);
    var el = h("article", { cls: "card pk " + (o.phone ? "ph " : "") + o.status + (k.fresh(o.id + ":" + o.status + (ready ? "r" : "")) ? " fresh" : "") },
      h("div", { cls: "head" }, h("span", { cls: "kind", text: o.phone ? "Phone" : "Pickup" }), h("span", { cls: "oid", text: "#" + o.short_code }),
        h("span", { cls: "multi", hidden: "" }), h("span", { cls: "meta" }, h("span", { cls: "age" })), // app.js fills in the age
        h("span", { cls: "tbl", text: o.name })), o.phone ? k.phone().facts(o.phone) : null);
    var ul = h("ul", { cls: "items" });
    o.items.slice().sort(function (a, b) { return (a.drink ? 1 : 0) - (b.drink ? 1 : 0); }).forEach(function (i) {
      var gone = i.qty === 0;
      ul.appendChild(h("li", { cls: (i.drink ? "drink" : "food") + (gone ? " gone" : "") },
        h("div", { cls: "line" }, h("span", { cls: "it" }, h("b", { cls: "q", text: (gone ? i.removed_qty : i.qty) + "×" }), " " + i.name_snapshot, i.removed_qty ? h("span", { cls: "rm", text: gone ? "removed" : "(" + i.removed_qty + " removed)" }) : null)),
        i.note && !gone ? h("span", { cls: "n", text: i.note }) : null));
    });
    el.appendChild(ul);
    el.appendChild(h("p", { cls: "paytag" + (o.paid ? " ok" : "") }, h("span", { text: o.refunded ? "Refunded: cancel it" : noTable(o) ? "No table yet" : o.paid ? "Paid" : wait ? "Pays before cooking" : "Pays at pickup" }), h("span", { text: "Nu " + o.total.replace(/\.00$/, "") })));
    if (!o.paid && (wait || ready)) el.appendChild(payButtons(o));
    var acts = h("div", { cls: "acts" });
    if (o.status === "pending" && !wait) acts.appendChild(btn(o, "go", "Accept", function () { step(o, "accept", null, function () { o.status = "preparing"; }); }));
    if (noTable(o)) acts.appendChild(btn(o, "serve", "They are here", function () { k.phone().seat(o); }));
    else if (o.status === "preparing" && !ready) acts.appendChild(btn(o, "call", "Ready", function () { setReady(o); }));
    if (ready && o.paid) acts.appendChild(btn(o, "serve", "Collected", function () { step(o, "collect", null, function () { o.status = "served"; o.completed_at = new Date().toISOString(); }); }));
    if (ready) acts.appendChild(btn(o, "again", "Call again", function () { callAgain(o); }));
    acts.appendChild(h("button", { type: "button", cls: "more", "aria-label": "More for order " + o.short_code, text: "⋯", on: { click: function () { more(o); } } }));
    el.appendChild(acts);
    return el;
  }

  // A table's ticket where the shop calls tables: Ready rings the phone that ordered, then Collected.
  // The bill stays on the table and is paid on the Bills tab as always.
  function tableActs(o, acts, served) {
    if (!readyAt(o)) { acts.appendChild(btn(o, "call", "Ready", function () { setReady(o); })); return; }
    acts.appendChild(btn(o, "serve", "Collected", served));
    acts.appendChild(btn(o, "again", "Call again", function () { callAgain(o); }));
  }

  return { card: card, isBusy: function (o) { return !!busy[o.id]; }, tableActs: tableActs, readyAt: readyAt, waitsForPayment: waitsForPayment, did: did };
};
