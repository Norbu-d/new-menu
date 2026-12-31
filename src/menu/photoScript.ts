/**
 * Tap a dish photo to see it large: pinch, double-tap or the mouse wheel zooms, a drag moves it while
 * zoomed. The photo already on the page is reused, so opening it costs no extra download. Zoom is
 * capped by the photo's own size: a small picture is not blown up into a blur.
 *
 * Closes with the button, a tap on the dark area, Escape, or the phone's Back button: opening adds one
 * history entry, so Back leaves the photo and not the menu. Dishes with only a coloured tile do not open.
 * Taps are read from "click", which a swipe never fires, so turning the page from a photo still works.
 */
export const PHOTO_SCRIPT = `(function(){
var tiles=[].slice.call(document.querySelectorAll('.tile.ph'));if(!tiles.length||!window.PointerEvent)return;
function el(t,c,p){var e=document.createElement(t);if(c)e.className=c;if(p)p.appendChild(e);return e}
var box=el('div','pv'),img=el('img','pv-i',box),cap=el('div','pv-c',box),nm=el('b',null,cap),pr=el('span',null,cap),x=el('button','pv-x',box);
box.id='photo';box.hidden=true;box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');box.setAttribute('aria-labelledby','pv-n');
nm.id='pv-n';img.alt='';img.draggable=false;x.type='button';x.textContent='\\u00d7';x.setAttribute('aria-label','Close photo');document.body.appendChild(box);
var s=1,tx=0,ty=0,max=2,pts={},moved=false,start=null,last=null,from=null,leaving=false;
if(history.state&&history.state.photo)history.replaceState(null,'');
function n(){return Object.keys(pts).length}
function clamp(v,m){return Math.max(-m,Math.min(m,v))}
function draw(){tx=clamp(tx,Math.max(0,(img.offsetWidth*s-box.clientWidth)/2));ty=clamp(ty,Math.max(0,(img.offsetHeight*s-box.clientHeight)/2));
 img.style.transform='translate('+tx+'px,'+ty+'px) scale('+s+')';box.classList.toggle('z',s>1)}
// Zoom to k, keeping the spot at (cx,cy) under the finger. fx,fy: where that spot was before the move.
function zoom(k,cx,cy,fx,fy){k=Math.max(1,Math.min(max,k));var ox=img.offsetLeft+img.offsetWidth/2,oy=img.offsetTop+img.offsetHeight/2;if(fx==null){fx=cx;fy=cy}
 tx=cx-ox-(fx-ox-tx)*k/s;ty=cy-oy-(fy-oy-ty)*k/s;s=k;draw()}
function mid(){var a=Object.keys(pts).map(function(i){return pts[i]}),p=a[0],q=a[1];return{x:(p.x+q.x)/2,y:(p.y+q.y)/2,d:Math.max(1,Math.hypot(p.x-q.x,p.y-q.y))}}
function open(t){if(!box.hidden||leaving)return;var c=t.closest('.it'),i=t.querySelector('img');from=t;img.src=i.currentSrc||i.src;
 nm.textContent=c.querySelector('.nm').firstChild.textContent;pr.textContent=c.querySelector('.pr').textContent;
 box.hidden=false;document.body.classList.add('lock');s=1;tx=ty=0;pts={};last=null;draw();
 max=Math.max(2,Math.min(3,(i.naturalWidth||0)*2.5/(img.offsetWidth||1)));history.pushState({photo:1},'');x.focus()}
function hide(){if(box.hidden)return;box.hidden=true;document.body.classList.remove('lock');if(from)from.focus({preventScroll:true})}
function close(){if(box.hidden)return;hide();leaving=true;setTimeout(function(){leaving=false},600);history.back()}
window.addEventListener('popstate',function(){if(leaving){leaving=false;return}hide()});
tiles.forEach(function(t){t.tabIndex=0;t.setAttribute('role','button');t.setAttribute('aria-label','Open photo of '+t.closest('.it').querySelector('.nm').firstChild.textContent);
 t.addEventListener('click',function(){open(t)});
 t.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();open(t)}})});
box.addEventListener('click',function(e){if(e.target===x||(e.target===box&&!moved))close()});
box.addEventListener('pointerdown',function(e){if(e.target===x||(e.pointerType==='mouse'&&e.button))return;if(!n())moved=false;pts[e.pointerId]={x:e.clientX,y:e.clientY};start={x:e.clientX,y:e.clientY};if(n()>1)moved=true});
box.addEventListener('pointermove',function(e){var p=pts[e.pointerId];if(!p)return;var k=n(),a=k===2?mid():null,dx=e.clientX-p.x,dy=e.clientY-p.y;
 if(!moved&&Math.hypot(e.clientX-start.x,e.clientY-start.y)>8)moved=true;p.x=e.clientX;p.y=e.clientY;if(!moved)return;box.classList.add('mv');
 if(a){var b=mid();zoom(s*b.d/a.d,b.x,b.y,a.x,a.y)}else if(k===1&&s>1){tx+=dx;ty+=dy;draw()}});
function up(e){if(!pts[e.pointerId])return;delete pts[e.pointerId];if(n())return;box.classList.remove('mv');
 if(moved||e.type!=='pointerup'||e.target!==img){last=null;return}
 if(last&&Date.now()-last.t<320&&Math.hypot(e.clientX-last.x,e.clientY-last.y)<40){last=null;zoom(s>1?1:max,e.clientX,e.clientY)}else last={t:Date.now(),x:e.clientX,y:e.clientY}}
window.addEventListener('pointerup',up);window.addEventListener('pointercancel',up);
box.addEventListener('wheel',function(e){e.preventDefault();zoom(s*(e.deltaY<0?1.2:1/1.2),e.clientX,e.clientY)},{passive:false});
window.addEventListener('resize',function(){if(!box.hidden)draw()});
// While the photo is open its keys stay here: arrows must not turn the page behind it.
window.addEventListener('keydown',function(e){if(box.hidden)return;var k=e.key;if(e.ctrlKey||e.metaKey||e.altKey)return;
 if(k==='Escape')close();else if(k==='Tab')x.focus();else if(k==='+'||k==='='||k==='-')zoom(k==='-'?s/1.4:s*1.4,box.clientWidth/2,box.clientHeight/2);else if(!/^Arrow/.test(k))return;
 e.preventDefault();e.stopImmediatePropagation()},true);
})();`;

export const PHOTO_CSS = `
.tile.ph[role=button]{cursor:zoom-in;-webkit-tap-highlight-color:transparent}.tile.ph:focus-visible{outline:3px solid var(--red);outline-offset:2px}.bdg{pointer-events:none}
.pv{position:fixed;inset:0;z-index:40;background:rgba(12,12,15,.94);display:flex;align-items:center;justify-content:center;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none;animation:fade .2s ease-out}
.pv[hidden]{display:none}
.pv-i{width:min(100vw,720px,96vh);height:auto;max-height:78vh;object-fit:contain;cursor:zoom-in;transition:transform .2s var(--ease);-webkit-touch-callout:none}
.pv.z .pv-i{cursor:grab}.pv.mv .pv-i{transition:none}
.pv-c{position:absolute;left:0;right:0;bottom:0;padding:40px 20px max(22px,env(safe-area-inset-bottom));display:flex;justify-content:space-between;align-items:baseline;gap:14px;color:#fff;background:linear-gradient(0deg,rgba(12,12,15,.9),rgba(12,12,15,0));pointer-events:none}
.pv-c b{font:italic 900 1.2rem/1.2 var(--display);min-width:0}.pv-c span{font:800 1.1rem var(--display);white-space:nowrap}
.pv-x{position:absolute;top:max(12px,env(safe-area-inset-top));right:12px;width:48px;height:48px;border:0;border-radius:14px;background:#fff;color:#141417;font-size:1.6rem;line-height:1;cursor:pointer}
`;
