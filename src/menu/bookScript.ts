/**
 * The menu as a book: each section is one page, turned by a swipe, a section chip or the buttons at
 * the foot of the page (D-27). The full menu is still in the HTML, so search and guests without
 * JavaScript see every dish; this script only hides the pages that are not open.
 *
 * The turn animates one element the size of the screen with transform and opacity only, so the
 * phone's compositor runs it without re-laying out the page. A swiping hand shows on each page load
 * for a guest's first four visits (counted in localStorage); a tap or a turn hides it for that visit.
 *
 * A menu with many sections also has a section picker (picker.ts): pictures of every section above the
 * first page, and the same pictures in a sheet from the button pinned to the tab bar. On a long menu
 * with both, Food and Drinks are two sides of it, and the chips show only the side that is open.
 *
 * Talks to the cart script only through the "menu:filter" event it fires after search or "Veg only".
 */
const HAND = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 14a8 8 0 0 1-8 8"/><path d="M18 11v-1a2 2 0 0 0-4 0"/><path d="M14 10V9a2 2 0 0 0-4 0v1"/><path d="M10 9.5V4a2 2 0 0 0-4 0v10"/><path d="M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/></svg>`;

export const BOOK_SCRIPT = `(function(){
var book=document.getElementById('book');if(!book)return;
var secs=[].slice.call(book.querySelectorAll('.cat'));if(secs.length<2)return;
var de=document.documentElement,nav=document.querySelector('.tabs'),tabs=[].slice.call(document.querySelectorAll('.tab')),q=document.getElementById('q'),live=document.getElementById('pg-live');
var calm=!!(window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches),cur=0,busy=false,flat=false,hold=0,K='menu:hint-shown',SHOWS=4,counted=false,hint=null,g='',loaded=document.readyState==='complete';
// The page on screen gets the connection first; its neighbours' photos follow.
if(!loaded)window.addEventListener('load',function(){loaded=true;idle(warm)});
function title(s){return s.querySelector('h2').textContent}
function pages(){return secs.filter(function(s){return !s.hidden})}
function navBottom(){return nav?Math.max(0,nav.getBoundingClientRect().bottom):0}
function topY(){return book.getBoundingClientRect().top+window.pageYOffset-(nav?nav.offsetHeight:0)}
function jump(y){var b=de.style.scrollBehavior;de.style.scrollBehavior='auto';window.scrollTo(0,y);de.style.scrollBehavior=b}
function glide(y){window.scrollTo({top:y,behavior:calm?'auto':'smooth'})}
function mark(i){tabs.forEach(function(t,j){var on=j===i;if(on&&!t.classList.contains('on')&&t.parentNode.scrollTo)t.parentNode.scrollTo({left:t.offsetLeft-t.parentNode.offsetLeft-16,behavior:calm?'auto':'smooth'});t.classList.toggle('on',on)})}
function idle(f){(window.requestIdleCallback||function(g){setTimeout(g,300)})(f)}
// Fetch and decode the first photos of the pages either side, so a turned page arrives with its
// pictures ready and the turn does not stall while the phone unpacks them.
function warm(){var v=pages(),k=v.indexOf(secs[cur]);[v[k-1],v[k+1]].forEach(function(s){if(s)[].slice.call(s.querySelectorAll('img[loading="lazy"]'),0,4).forEach(function(im){im.fetchPriority='low';im.loading='eager';if(im.decode)im.decode().catch(function(){})})})}
// The section picker. side(i) is "f" or "d" on a menu split into food and drinks, else "".
var idx=document.getElementById('idx'),box=idx&&idx.parentNode,all=document.getElementById('all'),tiles=idx?[].slice.call(idx.querySelectorAll('.ix')):[],sides=idx?[].slice.call(idx.querySelectorAll('.ixs button')):[],veil=null;
function side(i){return sides.length&&tiles[i]?tiles[i].dataset.g:''}
function first(x){for(var i=0;i<secs.length;i++)if(!secs[i].hidden&&side(i)===x)return i;return -1}
function paint(){tabs.forEach(function(t,j){t.hidden=secs[j].hidden||(!flat&&side(j)!==g)});
 tiles.forEach(function(t,j){t.hidden=secs[j].hidden||side(j)!==g;if(j===cur&&!flat)t.setAttribute('aria-current','true');else t.removeAttribute('aria-current')});
 sides.forEach(function(b){b.setAttribute('aria-pressed',String(b.dataset.g===g));b.disabled=first(b.dataset.g)<0})}
function unpick(keep){if(!veil)return;veil.remove();veil=null;idx.classList.remove('up');idx.removeAttribute('role');idx.removeAttribute('aria-modal');box.style.height='';document.body.classList.remove('lock');box.hidden=flat;g=side(cur);paint();if(!keep)all.focus({preventScroll:true})}
function pick(){if(veil||busy)return;seen();box.hidden=false;box.style.height=flat?'0':box.offsetHeight+'px';veil=document.createElement('div');veil.className='ix-veil';veil.addEventListener('click',function(){unpick()});document.body.appendChild(veil);
 idx.classList.add('up');idx.setAttribute('role','dialog');idx.setAttribute('aria-modal','true');document.body.classList.add('lock');idx.querySelector('.close').focus({preventScroll:true})}
if(idx){all.hidden=false;all.addEventListener('click',pick);idx.querySelector('.close').addEventListener('click',function(){unpick()});
 sides.forEach(function(b){b.addEventListener('click',function(){var i=first(b.dataset.g);if(b.dataset.g===g||i<0)return;g=b.dataset.g;if(veil)paint();else show(i)})});
 tiles.forEach(function(t,j){t.addEventListener('click',function(e){e.preventDefault();unpick(true);go(j)})});
 document.addEventListener('keydown',function(e){if(!veil)return;if(e.key==='Escape'){unpick();return}if(e.key!=='Tab')return;
  var f=[].slice.call(idx.querySelectorAll('button,a')).filter(function(x){return !x.disabled&&x.offsetParent}),a=f[0],z=f[f.length-1];
  if(e.shiftKey&&document.activeElement===a){e.preventDefault();z.focus()}else if(!e.shiftKey&&document.activeElement===z){e.preventDefault();a.focus()}})}
function show(i){cur=i;g=side(i);paint();secs.forEach(function(s,j){s.classList.toggle('cur',j===i)});mark(i);
 var v=pages();if(live)live.textContent=title(secs[i])+', page '+(v.indexOf(secs[i])+1)+' of '+v.length;if(loaded)idle(warm)}
// Page footers: previous and next page by name, and where you are.
function btn(cls,lab){var b=document.createElement('button'),t=document.createElement('span');b.type='button';b.className='pg '+cls;b.appendChild(t);
 b.addEventListener('click',function(){if(b._to!=null)turn(b._to)});return b}
secs.forEach(function(s){var f=document.createElement('div'),c=document.createElement('span');f.className='pgnav';c.className='pgc';
 s._p=btn('prev');s._n=btn('next');s._c=c;f.appendChild(s._p);f.appendChild(c);f.appendChild(s._n);s.appendChild(f)});
function foot(){var v=pages();v.forEach(function(s,k){var pv=v[k-1],nx=v[k+1];s._c.textContent=(k+1)+' / '+v.length;
 [[s._p,pv,'Previous page: '],[s._n,nx,'Next page: ']].forEach(function(x){var b=x[0],to=x[1];b.classList.toggle('none',!to);b.disabled=!to;
  if(to){b._to=secs.indexOf(to);b.firstChild.textContent=title(to);b.setAttribute('aria-label',x[2]+title(to))}else b._to=null})})}
function seen(){if(hint){var h=hint;hint=null;h.classList.add('out');setTimeout(function(){h.remove()},320)}}
function layer(cls,t,l,w,h){var d=document.createElement('div');d.className=cls;d.style.cssText='top:'+t+'px;left:'+l+'px;width:'+w+'px;height:'+h+'px';document.body.appendChild(d);return d}
function turn(i){
 if(busy||flat||i===cur||!secs[i]||secs[i].hidden)return;
 seen();var from=secs[cur],to=secs[i],fwd=pages().indexOf(to)>pages().indexOf(from),top=topY(),deep=window.pageYOffset>top;
 var r=from.getBoundingClientRect(),vh=window.innerHeight,gt=Math.max(r.top,navBottom()),gb=Math.min(r.bottom,vh);
 if(calm||!from.animate||gb-gt<60){show(i);if(deep)jump(topY());return}
 busy=true;
 // Freeze the open page where it is on screen, as a fixed sheet only as tall as the screen.
 from.classList.add('ghost');from.style.cssText='top:'+gt+'px;left:'+r.left+'px;width:'+r.width+'px;height:'+(gb-gt)+'px';
 show(i);from.scrollTop=gt-r.top;if(deep)jump(topY()); // again: the picker above may have changed height
 var P='perspective('+Math.round(Math.max(2800,r.width*9))+'px) ',A=P+'rotateY(0deg)',B=P+'rotateY(-92deg)',D=480,E='cubic-bezier(.45,.05,.3,1)',moving,shade,under,an=[],t2,undo;
 if(fwd){
  // The open page lifts from its left edge and turns away, uncovering the next one.
  moving=from;from.style.zIndex=4;
  under=layer('flip-under',gt,r.left,r.width,gb-gt);shade=layer('flip-shade',gt,r.left,r.width,gb-gt);
  an.push(from.animate([{transform:A},{transform:B}],{duration:D,easing:E,fill:'forwards'}));
  an.push(shade.animate([{transform:A,opacity:0},{transform:B,opacity:1}],{duration:D,easing:E,fill:'forwards'}));
  an.push(under.animate([{opacity:1},{opacity:0}],{duration:D,easing:'ease-out',fill:'forwards'}));
 }else{
  // The previous page swings back over the open one and settles flat.
  var tr=to.getBoundingClientRect(),h=Math.max(60,Math.min(vh-tr.top,tr.height));moving=to;from.style.zIndex=3;
  to.classList.add('lift');to.style.cssText='height:'+h+'px;min-height:0;max-height:'+h+'px';
  under=layer('flip-under back',gt,r.left,r.width,gb-gt);shade=layer('flip-shade',Math.max(tr.top,0),tr.left,tr.width,Math.min(h,vh));
  an.push(to.animate([{transform:B},{transform:A}],{duration:D,easing:E,fill:'forwards'}));
  an.push(shade.animate([{transform:B,opacity:1},{transform:A,opacity:0}],{duration:D,easing:E,fill:'forwards'}));
  an.push(under.animate([{opacity:0},{opacity:1}],{duration:D,easing:'ease-in',fill:'forwards'}));
 }
 undo=function(){if(!busy)return;clearTimeout(t2);from.classList.remove('ghost');from.style.cssText='';from.scrollTop=0;to.classList.remove('lift');to.style.cssText='';
  shade.remove();under.remove();an.forEach(function(a){a.cancel()});busy=false};
 an[0].onfinish=undo;t2=setTimeout(undo,D+400)}
function step(d){var v=pages(),k=v.indexOf(secs[cur]),n=v[k+d];if(n){turn(secs.indexOf(n));return}
 // Nothing that way: a small nudge says this is the first or last page.
 if(!calm&&!busy&&secs[cur].animate)secs[cur].animate([{transform:'none'},{transform:'translateX('+(-d*14)+'px)'},{transform:'none'}],{duration:320,easing:'ease-out'})}
// Swipes: horizontal, quick, and not from the screen edge (the phone's own back gesture).
var sx=0,sy=0,st=0,ok=false;
document.addEventListener('touchstart',function(e){var t=e.touches[0],el=e.target;ok=false;if(e.touches.length!==1||flat||!el.closest)return;
 if(!el.closest('#book,.swipe-hint')||el.closest('input,textarea'))return;sx=t.clientX;sy=t.clientY;st=Date.now();ok=sx>24&&sx<window.innerWidth-24},{passive:true});
document.addEventListener('touchend',function(e){if(!ok)return;ok=false;var t=e.changedTouches[0],dx=t.clientX-sx,dy=t.clientY-sy;
 if(Date.now()-st<800&&Math.abs(dx)>56&&Math.abs(dx)>Math.abs(dy)*1.6){seen();step(dx<0?1:-1)}},{passive:true});
document.addEventListener('keydown',function(e){var a=document.activeElement,rv=document.getElementById('review');
 if(flat||veil||e.altKey||e.ctrlKey||e.metaKey||(a&&/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))||(rv&&!rv.hidden))return;
 if(e.key==='ArrowRight')step(1);else if(e.key==='ArrowLeft')step(-1)});
function go(j){var s=secs[j],top=topY();if(!s)return;
 if(flat){mark(j);hold=Date.now()+1000;glide(s.getBoundingClientRect().top+window.pageYOffset-(nav?nav.offsetHeight:0)-4);return}
 if(window.pageYOffset<top-2){if(!busy){show(j);glide(topY())}}else if(j===cur){if(window.pageYOffset>top+2)glide(top)}else turn(j)}
tabs.forEach(function(t,j){t.addEventListener('click',function(e){e.preventDefault();go(j)})});
var cta=document.querySelector('.cta');if(cta)cta.addEventListener('click',function(e){e.preventDefault();glide(topY())});
// While searching, every match is shown on one long page; clearing the search opens the book again.
if('IntersectionObserver' in window){var io=new IntersectionObserver(function(es){if(!flat||Date.now()<hold)return;es.forEach(function(e){if(e.isIntersecting)mark(secs.indexOf(e.target))})},{rootMargin:'-70px 0px -70% 0px'});
 secs.forEach(function(s){io.observe(s)})}
document.addEventListener('menu:filter',function(){var f=!!(q&&q.value.trim());
 if(f!==flat){flat=f;book.classList.toggle('paged',!flat);if(box)box.hidden=flat}paint();
 if(!flat&&secs[cur].hidden){var v=pages();if(v[0])show(secs.indexOf(v[0]))}else if(!flat)mark(cur);foot()});
var m=/^#c(\\d+)$/.exec(location.hash),at=m&&secs[+m[1]]?+m[1]:0;
book.classList.add('paged');foot();show(at);
// The tip shows on each page load for a guest's first SHOWS visits on this phone, then stops.
var shown=SHOWS;try{shown=parseInt(localStorage.getItem(K)||'0',10)||0}catch(e){}
function count(){if(counted)return;counted=true;try{localStorage.setItem(K,String(shown+1))}catch(e){}}
if(shown<SHOWS){hint=document.createElement('button');hint.type='button';hint.className='swipe-hint';hint.hidden=true;
 hint.innerHTML='<span class="hand">${HAND.replace(/'/g, "\\'")}</span><span class="ht"><b>Swipe to turn the page</b><small>Tap to hide</small></span>';
 hint.setAttribute('aria-label','Swipe left or right to turn the page. Tap to hide this tip.');hint.addEventListener('click',seen);document.body.appendChild(hint);
 if('IntersectionObserver' in window){new IntersectionObserver(function(es){if(!hint)return;hint.hidden=!es[0].isIntersecting;if(!hint.hidden)count()},{rootMargin:'-30% 0px -30% 0px'}).observe(book)}else{hint.hidden=false;count()}}
})();`;

export const BOOK_CSS = `
html,body{overscroll-behavior-x:none}html{scrollbar-gutter:stable}
.pgnav{display:none}
.book.paged .cat:not(.cur):not(.ghost){display:none}
.book.paged .cat.cur{min-height:calc(100vh - 150px);display:flex;flex-direction:column}
.book.paged .cat.cur[hidden]{display:none}
.book.paged .pgnav{display:flex;align-items:center;gap:10px;margin:auto 0 0;padding-top:22px}
.pg{flex:1 1 0;min-width:0;display:flex;align-items:center;gap:6px;padding:12px 14px;border-radius:16px;border:1px solid var(--line);background:#fff;color:var(--ink);font:700 .9rem/1.2 var(--display);cursor:pointer;transition:transform .15s var(--ease)}
.pg:active{transform:scale(.97)}
.pg span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.pg.prev::before,.pg.next::after{font-size:1.35rem;line-height:.8;flex:none}
.pg.prev::before{content:"\\2039"}
.pg.next{justify-content:flex-end;background:var(--ink);border-color:var(--ink);color:#fff}.pg.next::after{content:"\\203A"}
.pg.none{visibility:hidden}
.pgc{flex:none;font-size:.8rem;font-weight:700;color:var(--muted)}
.cat.ghost{position:fixed;z-index:4;margin:0;overflow:hidden;background:#fff;transform-origin:0 50%;backface-visibility:hidden;-webkit-backface-visibility:hidden;border-radius:0 18px 18px 0;box-shadow:10px 0 28px rgba(20,20,23,.14)}
.cat.lift{position:relative;z-index:4;overflow:hidden;background:#fff;transform-origin:0 50%;backface-visibility:hidden;-webkit-backface-visibility:hidden;border-radius:0 18px 18px 0;box-shadow:10px 0 28px rgba(20,20,23,.14)}
.flip-shade,.flip-under{position:fixed;pointer-events:none;border-radius:0 18px 18px 0}
.flip-shade{z-index:5;transform-origin:0 50%;backface-visibility:hidden;-webkit-backface-visibility:hidden;background:linear-gradient(90deg,rgba(20,20,23,0) 0,rgba(20,20,23,.08) 55%,rgba(20,20,23,.32))}
.flip-under{z-index:3;background:linear-gradient(90deg,rgba(20,20,23,.22),rgba(20,20,23,.04) 60%,rgba(20,20,23,0))}
.flip-under.back{z-index:3}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.swipe-hint{position:fixed;left:50%;width:max-content;max-width:calc(100vw - 32px);bottom:calc(100px + env(safe-area-inset-bottom));z-index:15;display:flex;align-items:center;gap:12px;padding:10px 20px 10px 12px;border:0;border-radius:999px;background:rgba(20,20,23,.9);color:#fff;font:inherit;text-align:left;box-shadow:0 16px 36px rgba(20,20,23,.3);cursor:pointer;transform:translateX(-50%);animation:hint-in .45s var(--ease) both;transition:opacity .3s,transform .3s var(--ease)}
.swipe-hint[hidden]{display:none}
.swipe-hint.out{opacity:0;transform:translate(-50%,12px)}
.swipe-hint .hand{position:relative;width:58px;height:40px;flex:none;border-radius:20px;background:rgba(255,255,255,.12)}
.swipe-hint .hand::before,.swipe-hint .hand::after{position:absolute;top:50%;margin-top:-.6em;font-size:1rem;line-height:1.2;opacity:.55}
.swipe-hint .hand::before{content:"\\2039";left:7px}.swipe-hint .hand::after{content:"\\203A";right:7px}
.swipe-hint svg{position:absolute;left:17px;top:7px;width:25px;height:25px;animation:swipe 1.7s ease-in-out infinite}
.swipe-hint .ht{display:flex;flex-direction:column;line-height:1.25}.swipe-hint b{font:700 .95rem var(--display)}.swipe-hint small{font-size:.75rem;opacity:.7}
@keyframes swipe{0%,100%{transform:translateX(-9px) rotate(-14deg)}50%{transform:translateX(9px) rotate(10deg)}}
@keyframes hint-in{from{opacity:0;transform:translate(-50%,16px)}}
`;
