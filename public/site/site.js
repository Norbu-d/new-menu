/* Landing page motion. No framework, no data: everything here is decoration over a page that reads
   fine without it. With "reduce motion" on, every animated piece is shown in its finished state. */
(function () {
  "use strict";
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var fmt = function (n) { return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ","); };

  // Count a number up or down inside el, easing out.
  function count(el, from, to, ms, done) {
    if (reduce) { el.textContent = fmt(to); if (done) done(); return; }
    var t0 = null;
    function step(t) {
      if (t0 === null) t0 = t;
      var k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmt(from + (to - from) * e);
      if (k < 1) requestAnimationFrame(step); else if (done) done();
    }
    requestAnimationFrame(step);
  }

  // ---------- nav: border once scrolled, current section highlighted ----------
  var nav = $("#nav");
  function onScroll() { nav.classList.toggle("scrolled", window.scrollY > 8); }
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  if ("IntersectionObserver" in window) {
    var links = $$(".links a");
    var spy = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        links.forEach(function (a) { a.classList.toggle("on", a.getAttribute("href") === "#" + e.target.id); });
      });
    }, { rootMargin: "-45% 0px -50% 0px" });
    links.forEach(function (a) { var t = $(a.getAttribute("href")); if (t) spy.observe(t); });
  }

  // ---------- one-shot reveals ----------
  function once(els, fn, margin) {
    if (reduce || !("IntersectionObserver" in window)) { els.forEach(fn); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { io.unobserve(e.target); fn(e.target); } });
    }, { rootMargin: margin || "0px 0px -18% 0px" });
    els.forEach(function (el) { io.observe(el); });
  }
  once($$(".reveal"), function (el) { el.classList.add("in"); });
  once($$(".steps"), function (el) { el.classList.add("in"); });

  // The money check: online payments arrive, the gap closes to zero, then "Balanced".
  var ledger = $("#ledger");
  if (ledger) {
    once([ledger], function () {
      ledger.classList.add("in");
      var on = $(".lg-on", ledger), gap = $(".lg-gap", ledger);
      setTimeout(function () {
        count(on, 0, 1110, 1400);
        count(gap, 1110, 0, 1400, function () { ledger.classList.add("done"); });
      }, reduce ? 0 : 500);
    }, "0px 0px -25% 0px");
  }

  // ---------- dish strip: duplicate once so the loop is seamless ----------
  var track = $(".track");
  if (track && !reduce) {
    $$("figure", track).forEach(function (f) { track.appendChild(f.cloneNode(true)); });
  }

  // ---------- hero: one order, from phone to kitchen to the day's money ----------
  var scene = $("#scene");
  if (!scene) return;
  var STEPS = ["s1", "s2", "s3", "s4", "s5", "s6", "s7"];
  var cnt = $(".count", scene), sum = $(".sum", scene), day = $(".day", scene), money = $(".money", scene);
  var BASE_DAY = 4580, ORDER = 280;

  function ripple(el) {
    if (!el) return;
    var r = document.createElement("span");
    r.className = "rp";
    el.appendChild(r);
    el.classList.remove("pressed"); void el.offsetWidth; el.classList.add("pressed");
    setTimeout(function () { r.remove(); }, 600);
  }
  function bumpCount(n) { cnt.textContent = n; cnt.classList.remove("pop"); void cnt.offsetWidth; cnt.classList.add("pop"); }

  function finalState() {
    STEPS.forEach(function (s) { scene.classList.add(s); });
    cnt.textContent = "2"; sum.textContent = fmt(ORDER); day.textContent = fmt(BASE_DAY + ORDER);
  }
  if (reduce) { finalState(); return; }

  // Each beat: [delay before it, what happens].
  var beats = [
    [700, function () { ripple($(".d1 .add", scene)); scene.classList.add("s1"); bumpCount(1); count(sum, 0, 220, 400); }],
    [1100, function () { ripple($(".d2 .add", scene)); scene.classList.add("s2"); bumpCount(2); count(sum, 220, ORDER, 400); }],
    [1100, function () { ripple($(".cartbar", scene)); }],
    [250, function () { scene.classList.add("s3"); }],
    [900, function () { scene.classList.add("s4"); }],
    [1500, function () { ripple($(".fresh .st", scene)); scene.classList.add("s5"); }],
    [1700, function () { ripple($(".fresh .st", scene)); scene.classList.add("s6"); money.classList.add("bump"); count(day, BASE_DAY, BASE_DAY + ORDER, 900); }],
    [1100, function () { scene.classList.add("s7"); }],
    [3200, function () { reset(); }],
  ];
  var i = 0, timer = null, running = false;

  function reset() {
    STEPS.forEach(function (s) { scene.classList.remove(s); });
    money.classList.remove("bump");
    cnt.textContent = "0"; sum.textContent = "0"; day.textContent = fmt(BASE_DAY);
    i = -1;
  }
  function next() {
    timer = null;
    if (!running) return;
    i = (i + 1) % beats.length;
    timer = setTimeout(function () { beats[i][1](); next(); }, beats[i][0]);
  }
  // `i` points at the beat that last ran; start() resumes after it.
  i = -1;
  function start() { if (running) return; running = true; next(); }
  function stop() { running = false; if (timer) { clearTimeout(timer); timer = null; } }

  var visible = true;
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      if (visible && !document.hidden) start(); else stop();
    }, { threshold: 0.2 }).observe(scene);
  } else start();
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) stop(); else if (visible) start();
  });
})();
