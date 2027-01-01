import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";
import { groupSizes } from "../src/menu/sizes.js";
import { renderPicker } from "../src/menu/picker.js";
import { addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

const dish = (name: string, o: { is_veg?: boolean; description?: string | null } = {}) => ({ name, is_veg: true, description: null, ...o });

describe("sizes of one dish", () => {
  it("puts small, medium and large together and keeps the menu's order", () => {
    const g = groupSizes([dish("Cheese Pizza (Small)"), dish("Cheese Pizza (Large)"), dish("Extra Cheese"), dish("Beer 11000 (Can)"), dish("Beer 11000 (Bottle)")]);
    assert.deepEqual(g.map((d) => [d.name, d.sizes]), [["Cheese Pizza", ["Small", "Large"]], ["Extra Cheese", []], ["Beer 11000", ["Can", "Bottle"]]]);
  });
  it("keeps different dishes apart", () => {
    const apart = [
      [dish("Miso Ramen (Chicken)"), dish("Miso Ramen (Beef)")],
      [dish("Momo (Small)"), dish("Momo (Large)", { is_veg: false })],
      [dish("Soup (Small)", { description: "Clear" }), dish("Soup (Large)", { description: "Creamy" })],
      [dish("Wings (1 pc)"), dish("Spicy Wings (4 pcs)")],
    ];
    for (const a of apart) assert.equal(groupSizes(a).length, 2, a[0]!.name);
  });
});

describe("section picker", () => {
  const sec = (name: string, drinks = false) => ({ name, drinks, photo: null, icon: "<svg></svg>" });
  it("looks the same on a short and a long menu: pictures from two sections, two sides when there is food and drinks", () => {
    assert.equal(renderPicker([sec("Mains")]).html, "");
    for (const n of [1, 20]) {
      const food = Array.from({ length: n }, (_, i) => sec(`S${i}`));
      const both = renderPicker([...food, sec("Beer", true)]);
      assert.match(both.html, /class="ixs"/);
      assert.match(both.button, /id="all"/);
    }
    assert.doesNotMatch(renderPicker([sec("Mains"), sec("Momo")]).html, /class="ixs"/, "no empty Drinks side");
  });
  it("escapes section names", () => {
    assert.doesNotMatch(renderPicker(["<b>x", "B", "C", "D", "E"].map((n) => sec(n))).html, /<b>x/);
  });
});

describe("finding items on the guest menu", () => {
  let app: FastifyInstance, S: Fixture, url: string;
  before(async () => {
    app = await buildServer();
    S = await createShop();
    const t = await addTable(S.shopId);
    url = `/m/${S.slug}/t/${t.token}`;
    await ownerDb.menuItem.createMany({
      data: [["Zed Pie (Small)", "Pies"], ["Zed Pie (Large)", "Pies"], ["Plain Zed", "Soups"], ["Zed Ale", "Beer"], ["Zed Red", "Wine"]].map(([name, category], i) => ({ shop_id: S.shopId, name: name!, category: category!, price: `${100 + i}.00`, sort_order: i, available: name !== "Zed Pie (Large)" })),
    });
  });
  after(async () => { await dropShop(S.shopId); await app.close(); });

  it("shows sizes as rows on one card, each with its own id, and a sold-out size without a button", async () => {
    const { body } = await app.inject({ method: "GET", url });
    const card = /<article class="it grp"[\s\S]*?<\/article>/.exec(body)![0];
    assert.equal((card.match(/data-id="/g) ?? []).length, 1);
    assert.match(card, /data-name="Zed Pie \(Small\)" data-p="10000"/, "the cart still names the exact size");
    assert.match(card, /Large<\/span><span class="vp">Nu 101<\/span><\/span><span class="tag">Sold out/);
  });
  it("shows a dish without a photo as a row, and lets a search for drinks find a beer", async () => {
    const { body } = await app.inject({ method: "GET", url });
    assert.match(body, /<article class="it row"[^>]*data-name="Plain Zed"/);
    assert.match(body, /data-s="zed ale\s+beer drinks/);
    assert.match(body, /id="idx"/);
  });
});
