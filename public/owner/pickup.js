/* Owner settings for pickup orders (D-33). Adds one card to Settings, only where the operator
 * switched pickup or the table ring on. */
window.OwnerPickup = function (k, app) {
  "use strict";
  var h = k.h, box = h("div");
  app.appendChild(box);
  function draw(p) {
    while (box.firstChild) box.removeChild(box.firstChild);
    if (!p.enabled && !p.ring_tables) return;
    var RING = "Table guests are called too: staff tap Ready and the phone that ordered rings to collect the food at the counter.";
    var screen = h("p", { cls: "muted" }, "Counter screen for a TV or tablet, showing who is ready: ", h("a", { href: p.screen_url, target: "_blank", rel: "noopener", text: "open the counter screen" }));
    if (!p.enabled) { box.appendChild(k.card(k.cardHead("Calling tables", RING), screen)); return; }
    function save(body, ok) { return k.api("PATCH", "/owner/pickup", body).then(function (r) { if (r.ok) k.toast(ok); else k.toast(k.errMsg(r, "Not saved.")); if (r.ok) draw(r.body); }).catch(function () {}); }
    var when = h("select", { "aria-label": "When guests pay", on: { change: function () { save({ pay_first: when.value === "first" }, "Saved. It counts from the next order."); } } },
      h("option", { value: "pickup", text: "When they collect the food" }), h("option", { value: "first", text: "Before the kitchen starts" }));
    when.value = p.pay_first ? "first" : "pickup";
    var img = h("img", { alt: "Pickup QR code", width: "150", height: "150" });
    k.api("GET", "/owner/pickup/qr.svg", undefined, true).then(function (x) { return x.blob(); }).then(function (b) { img.src = URL.createObjectURL(b); }).catch(function () {});
    box.appendChild(k.card(k.cardHead("Pickup orders", "One QR code for the whole shop. Each guest orders with their own name, and their phone rings when it's ready."),
      h("div", { cls: "row" }, h("label", { cls: "grow" }, "When do pickup guests pay?", when)),
      p.ring_tables ? h("p", { cls: "muted", style: "margin:14px 0", text: RING }) : null,
      h("div", { cls: "qr-grid" }, h("div", { cls: "qr-card" }, img, h("b", { text: "Pickup" }),
        h("button", { type: "button", cls: "btn", text: "Print the poster", on: { click: function () { k.openBlob("/owner/pickup/poster"); } } }),
        h("button", { type: "button", cls: "btn danger", text: "Make a new code", on: { click: function () {
          k.ask("Make a new pickup code?", "The old printed code stops working immediately. Print the new poster and replace it.", "Make new code", function () { k.api("POST", "/owner/pickup/new-code").then(function (r) { if (r.ok) { k.toast("New code made. Print the poster again."); draw(r.body); } }); });
        } } }))),
      screen));
  }
  k.api("GET", "/owner/pickup").then(function (r) { if (r.ok) draw(r.body); }).catch(function () {});
};
