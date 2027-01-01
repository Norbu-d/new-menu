/**
 * The only JavaScript on the customer menu: a cart in sessionStorage, posted as one order, plus
 * search. `onSend` and `onRefused` are extra code for the pickup menu (src/pickup/guest.ts); empty for tables.
 * Section chips and page turns live in bookScript.ts. Plain ES2017, no framework (D-12). Names are written with
 * textContent, never innerHTML. Prices are integer chhertum (1/100 Nu) for display only; the server
 * recomputes everything.
 */
export const cartScript = (onSend = "", onRefused = "") => `(function(){
var K='cart:'+location.pathname,R='ref:'+location.pathname,N='notes:'+location.pathname;
function load(k){try{return JSON.parse(sessionStorage.getItem(k)||'{}')}catch(e){return{}}}
var cart=load(K),notes=load(N),items={};
function $(s){return document.querySelector(s)}
function all(s){return Array.prototype.slice.call(document.querySelectorAll(s))}
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
all('[data-id]').forEach(function(e){items[e.dataset.id]={name:e.dataset.name,p:+e.dataset.p,k:e.dataset.k,el:e}});
function fmt(p){return 'Nu '+(p%100?(p/100).toFixed(2):String(p/100))}
function save(){sessionStorage.setItem(K,JSON.stringify(cart));sessionStorage.setItem(N,JSON.stringify(notes));draw()}
function totals(){var n=0,t=0;Object.keys(cart).forEach(function(id){var it=items[id],q=cart[id];if(!it||!(q>0)){delete cart[id];return}n+=q;t+=q*it.p});return{n:n,t:t}}
function draw(){
 Object.keys(items).forEach(function(id){var q=cart[id]||0;items[id].el.querySelector('.q').textContent=q;items[id].el.classList.toggle('in',q>0)});
 var s=totals(),b=$('#cart-n');
 $('#bar').hidden=!s.n||open();$('#bar-n').textContent=s.n+(s.n===1?' item':' items');$('#bar-t').textContent=fmt(s.t);
 b.textContent=s.n;b.hidden=!s.n;$('#sheet-t').textContent=fmt(s.t);
 when();if(open())sync();if(!s.n)close()}
/* Drinks first (D-41): only asked while the cart holds both. The choice stays with the cart. */
var W='when:'+location.pathname,wh=$('#when');
function both(){var d=0,f=0;if(wh)Object.keys(cart).forEach(function(id){if(items[id]&&items[id].k==='d')d=1;else f=1});return !!(d&&f)}
function later(){return both()&&!!$('#when [value=later]').checked}
function when(){if(wh){wh.hidden=!both();$('#send').textContent=later()?'Send: drinks now, food later':'Send order to kitchen'}}
if(wh){if(sessionStorage.getItem(W))$('#when [value=later]').checked=true;
 wh.addEventListener('change',function(){if(later())sessionStorage.setItem(W,'1');else sessionStorage.removeItem(W);when()})}
function open(){return !$('#review').hidden}
function line(id){var li=el('li'),row=el('div','ln'),name=el('b',null,items[id].name),q=el('div','qty'),inp=el('input');
 li.dataset.id=id;var m=el('button',null,'\\u2212'),n=el('span','q'),p=el('button',null,'+');
 m.type=p.type='button';m.dataset.d='-1';p.dataset.d='1';m.setAttribute('aria-label','Remove one '+items[id].name);p.setAttribute('aria-label','Add one '+items[id].name);
 q.appendChild(m);q.appendChild(n);q.appendChild(p);li.className='in';row.appendChild(name);row.appendChild(q);
 var pr=el('div','muted pr2');inp.placeholder='Note for the kitchen, e.g. less chilli';inp.maxLength=140;inp.value=notes[id]||'';
 inp.oninput=function(){notes[id]=inp.value;sessionStorage.setItem(N,JSON.stringify(notes))};
 li.appendChild(row);li.appendChild(pr);li.appendChild(inp);return li}
function sync(){all('#lines li').forEach(function(li){var id=li.dataset.id,q=cart[id]||0;if(!q){li.remove();return}
 li.querySelector('.q').textContent=q;li.querySelector('.pr2').textContent=q+' \\u00d7 '+fmt(items[id].p)+' = '+fmt(q*items[id].p)})}
function show(){var ul=$('#lines');ul.textContent='';Object.keys(cart).forEach(function(id){if(items[id])ul.appendChild(line(id))});
 $('#review').hidden=false;$('#scrim').hidden=false;document.body.classList.add('lock');$('#err').textContent='';unask();draw();$('#close').focus()}
function close(){if(!open())return;$('#review').hidden=true;$('#scrim').hidden=true;document.body.classList.remove('lock');draw()}
document.addEventListener('click',function(e){var b=e.target.closest('button[data-d]');if(!b)return;
 var id=b.closest('[data-id]').dataset.id;cart[id]=Math.max(0,Math.min(50,(cart[id]||0)+(+b.dataset.d)));save()});
$('#go').addEventListener('click',show);$('#cartb').addEventListener('click',function(){if(totals().n)show()});
$('#close').addEventListener('click',close);$('#scrim').addEventListener('click',close);
document.addEventListener('keydown',function(e){if(e.key==='Escape')close()});
var q=$('#q'),vg=$('#vegt'),veg=false;
function filt(){var t=q?q.value.trim().toLowerCase():'',any=false;
 all('.cat').forEach(function(sec){var vis=0;all('#'+sec.id+' [data-s]').forEach(function(c){var ok=(!t||c.dataset.s.indexOf(t)>=0)&&(!veg||c.dataset.v==='1');c.hidden=!ok;if(ok)vis++});sec.hidden=!vis;if(vis)any=true});
 $('#none').hidden=any;document.dispatchEvent(new CustomEvent('menu:filter'))}
if(q)q.addEventListener('input',filt);
if(vg)vg.addEventListener('click',function(){veg=!veg;vg.setAttribute('aria-pressed',String(veg));filt()});
function uuid(){if(window.crypto&&crypto.randomUUID)return crypto.randomUUID();var a=new Uint8Array(16);crypto.getRandomValues(a);
 a[6]=a[6]&15|64;a[8]=a[8]&63|128;var h=Array.prototype.map.call(a,function(x){return(x+256).toString(16).slice(1)}).join('');
 return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20)}
function drop(){[K,R,N,W].forEach(function(k){sessionStorage.removeItem(k)})}
/* The ref stays with the cart until the server says the order is in, even if the guest changes the
   cart after a lost reply. The server answers with what that order holds; dishes added since then go
   out as a second order, so nothing is sent twice and nothing is left behind. */
/* The table has an unpaid bill and this phone is new to it: ask, then send the same order with the answer. */
function unask(){var a=$('#ask');if(a){a.remove();$('#send').hidden=false}}
function ask(o){var a=el('div','ask'),j=o.indexOf('join')>=0,w=o.indexOf('own')>=0;a.id='ask';a.setAttribute('role','group');a.setAttribute('aria-labelledby','ask-h');
 var h=el('b',null,j?'Who is this order for?':'You have an unpaid bill here');h.id='ask-h';h.tabIndex=-1;a.appendChild(h);
 a.appendChild(el('p',null,j?'This table already has an unpaid bill. Are you with the people at this table, or a new guest?':'Add this order to it, or start a new bill?'));
 [['own','Add to my earlier bill'],['join','I am with them, same bill'],['new',j?'I am a new guest, new bill':'Start a new bill']].forEach(function(c){if(o.indexOf(c[0])<0)return;
  var b=el('button','btn ghost',c[1]);b.type='button';b.onclick=function(){unask();send(c[0])};a.appendChild(b)});
 $('#err').insertAdjacentElement('afterend',a);$('#send').hidden=true;h.focus();a.scrollIntoView({block:'nearest'})}
function send(party){var btn=$('#send'),err=$('#err');btn.disabled=true;btn.textContent='Sending\\u2026';err.textContent='';
 var ref=sessionStorage.getItem(R);if(!ref){ref=uuid();sessionStorage.setItem(R,ref)}
 var body={client_ref:ref,items:Object.keys(cart).map(function(id){var n=(notes[id]||'').trim();return n?{item_id:id,qty:cart[id],note:n}:{item_id:id,qty:cart[id]}})};if(party)body.party=party;if(later())body.food_later=true;${onSend}
 function done(){btn.disabled=false;btn.textContent='Send order to kitchen';when()}
 fetch(location.pathname+'/orders',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
 .then(function(r){return r.json().then(function(j){return{r:r,j:j}})})
 .then(function(x){if(!x.r.ok){if(x.j.error&&x.j.error.code==='WHOSE_BILL'&&x.j.error.options){done();ask(x.j.error.options);return}${onRefused}err.textContent=(x.j.error&&x.j.error.message)||'The order was not sent. Tap send again.';done();return}
  var had={},left={},less=false;(x.j.items||body.items).forEach(function(i){had[i.item_id]=(had[i.item_id]||0)+i.qty});
  Object.keys(had).forEach(function(id){if((cart[id]||0)<had[id])less=true});
  Object.keys(cart).forEach(function(id){var d=cart[id]-(had[id]||0);if(d>0)left[id]=d});
  if(!Object.keys(left).length){drop();location.href=x.j.status_url;return}
  sessionStorage.removeItem(R);cart=left;save();
  if(!less){send();return}
  err.textContent='Your first order already reached the staff'+(x.j.short_code?' (#'+x.j.short_code+')':'')+'. Ask them to change it. The dishes left here are extra: tap send to add them.';done()})
 .catch(function(){err.textContent='No connection. Tap send again: the order will not be sent twice.';done()})}
$('#send').addEventListener('click',function(){send()});
draw()})();`;
export const CART_SCRIPT = cartScript();
