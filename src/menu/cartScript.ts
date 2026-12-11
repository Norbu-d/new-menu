/**
 * The only JavaScript on the customer menu: a cart in sessionStorage, posted as one order, plus
 * search and the section chips. Plain ES2017, no framework (D-12). Names are written with
 * textContent, never innerHTML. Prices are integer chhertum (1/100 Nu) for display only; the server
 * recomputes everything.
 */
export const CART_SCRIPT = `(function(){
var K='cart:'+location.pathname,R='ref:'+location.pathname,N='notes:'+location.pathname;
function load(k){try{return JSON.parse(sessionStorage.getItem(k)||'{}')}catch(e){return{}}}
var cart=load(K),notes=load(N),items={};
function $(s){return document.querySelector(s)}
function all(s){return Array.prototype.slice.call(document.querySelectorAll(s))}
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
all('[data-id]').forEach(function(e){items[e.dataset.id]={name:e.dataset.name,p:+e.dataset.p,el:e}});
function fmt(p){return 'Nu '+(p%100?(p/100).toFixed(2):String(p/100))}
function save(){sessionStorage.setItem(K,JSON.stringify(cart));sessionStorage.setItem(N,JSON.stringify(notes));draw()}
function totals(){var n=0,t=0;Object.keys(cart).forEach(function(id){var it=items[id],q=cart[id];if(!it||!(q>0)){delete cart[id];return}n+=q;t+=q*it.p});return{n:n,t:t}}
function draw(){
 Object.keys(items).forEach(function(id){var q=cart[id]||0;items[id].el.querySelector('.q').textContent=q;items[id].el.classList.toggle('in',q>0)});
 var s=totals(),b=$('#cart-n');
 $('#bar').hidden=!s.n||open();$('#bar-n').textContent=s.n+(s.n===1?' item':' items');$('#bar-t').textContent=fmt(s.t);
 b.textContent=s.n;b.hidden=!s.n;$('#sheet-t').textContent=fmt(s.t);
 if(open())sync();if(!s.n)close()}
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
 $('#review').hidden=false;$('#scrim').hidden=false;document.body.classList.add('lock');$('#err').textContent='';draw();$('#close').focus()}
function close(){if(!open())return;$('#review').hidden=true;$('#scrim').hidden=true;document.body.classList.remove('lock');draw()}
document.addEventListener('click',function(e){var b=e.target.closest('button[data-d]');if(!b)return;
 var id=b.closest('[data-id]').dataset.id;cart[id]=Math.max(0,Math.min(50,(cart[id]||0)+(+b.dataset.d)));save()});
$('#go').addEventListener('click',show);$('#cartb').addEventListener('click',function(){if(totals().n)show()});
$('#close').addEventListener('click',close);$('#scrim').addEventListener('click',close);
document.addEventListener('keydown',function(e){if(e.key==='Escape')close()});
var q=$('#q'),vg=$('#vegt'),veg=false;
function filt(){var t=q?q.value.trim().toLowerCase():'',any=false;
 all('.cat').forEach(function(sec){var vis=0;all('#'+sec.id+' [data-s]').forEach(function(c){var ok=(!t||c.dataset.s.indexOf(t)>=0)&&(!veg||c.dataset.v==='1');c.hidden=!ok;if(ok)vis++});sec.hidden=!vis;if(vis)any=true});
 $('#none').hidden=any}
if(q)q.addEventListener('input',filt);
if(vg)vg.addEventListener('click',function(){veg=!veg;vg.setAttribute('aria-pressed',String(veg));filt()});
var tabs=all('.tab'),hold=0,calm=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;
function mark(id){tabs.forEach(function(c){var on=c.getAttribute('href')==='#'+id;if(on&&!c.classList.contains('on'))c.parentNode.scrollTo({left:c.offsetLeft-16,behavior:calm?'auto':'smooth'});c.classList.toggle('on',on)})}
tabs.forEach(function(c){c.addEventListener('click',function(e){var s=document.getElementById(c.getAttribute('href').slice(1));if(!s)return;e.preventDefault();mark(s.id);hold=Date.now()+1000;
 var nav=$('.tabs'),off=(nav?nav.offsetHeight:0)+4;window.scrollTo({top:s.getBoundingClientRect().top+window.pageYOffset-off,behavior:calm?'auto':'smooth'})})});
if('IntersectionObserver' in window&&tabs.length){var io=new IntersectionObserver(function(es){if(Date.now()<hold)return;es.forEach(function(e){if(e.isIntersecting)mark(e.target.id)})},{rootMargin:'-70px 0px -70% 0px'});
 all('.cat').forEach(function(s){io.observe(s)})}
function uuid(){if(window.crypto&&crypto.randomUUID)return crypto.randomUUID();var a=new Uint8Array(16);crypto.getRandomValues(a);
 a[6]=a[6]&15|64;a[8]=a[8]&63|128;var h=Array.prototype.map.call(a,function(x){return(x+256).toString(16).slice(1)}).join('');
 return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20)}
$('#send').addEventListener('click',function(){var btn=$('#send'),err=$('#err');btn.disabled=true;btn.textContent='Sending\\u2026';err.textContent='';
 var ref=sessionStorage.getItem(R);if(!ref){ref=uuid();sessionStorage.setItem(R,ref)}
 var body={client_ref:ref,items:Object.keys(cart).map(function(id){var n=(notes[id]||'').trim();return n?{item_id:id,qty:cart[id],note:n}:{item_id:id,qty:cart[id]}})};
 function done(){btn.disabled=false;btn.textContent='Send order to kitchen'}
 fetch(location.pathname+'/orders',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
 .then(function(r){return r.json().then(function(j){return{r:r,j:j}})})
 .then(function(x){if(x.r.ok){[K,R,N].forEach(function(k){sessionStorage.removeItem(k)});location.href=x.j.status_url;return}
  if(x.r.status<500)sessionStorage.removeItem(R);err.textContent=(x.j.error&&x.j.error.message)||'The order was not sent. Tap send again.';done()})
 .catch(function(){err.textContent='No connection. Tap send again: the order will not be sent twice.';done()})});
draw()})();`;
