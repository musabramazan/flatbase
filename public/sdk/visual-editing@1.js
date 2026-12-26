var m=1;function q(n){let u=[`collection:${encodeURIComponent(n.collection)}`,`item:${encodeURIComponent(String(n.item))}`];return n.fields&&n.fields.length>0&&u.push(`fields:${n.fields.map(a=>encodeURIComponent(a)).join(",")}`),n.mode&&u.push(`mode:${encodeURIComponent(n.mode)}`),n.label&&u.push(`label:${encodeURIComponent(n.label)}`),u.join(";")}function A(n){if(!n||typeof n!="string")return null;let u="",a="",r,s,c;for(let p of n.split(";")){let i=p.trim();if(!i)continue;let d=i.indexOf(":");if(d<=0)continue;let o=i.slice(0,d).trim(),f=i.slice(d+1).trim();try{if(o==="collection")u=decodeURIComponent(f);else if(o==="item")a=decodeURIComponent(f);else if(o==="fields"){let g=f.split(",").map(E=>decodeURIComponent(E.trim())).filter(Boolean);g.length>0&&(r=g)}else o==="mode"&&decodeURIComponent(f)==="drawer"?s="drawer":o==="label"&&(c=decodeURIComponent(f))}catch{return null}}return!u||!a?null:{collection:u,item:a,...r?{fields:r}:{},...s?{mode:s}:{},...c?{label:c}:{}}}function h(n){let u=Array.isArray(n)?n:[n],a=new Set;for(let r of u)try{let s=new URL(r);(s.protocol==="http:"||s.protocol==="https:")&&a.add(s.origin)}catch{}return Array.from(a)}var R={remove:()=>{},disable:()=>({enable:()=>{}}),setMode:()=>{}},J=`
:host {
  all: initial;
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483646;
  font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
.fb-box {
  position: fixed;
  pointer-events: none;
  border: 1.5px dashed rgba(215, 25, 33, 0.55);
  border-radius: 6px;
  box-sizing: border-box;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.fb-box.is-hovered {
  border-style: solid;
  border-color: #D71921;
  background: rgba(215, 25, 33, 0.06);
}
.fb-pill {
  position: absolute;
  top: -24px;
  left: -1px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  background: #12131A;
  color: #F4F4F6;
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
  letter-spacing: 0.01em;
  white-space: nowrap;
  pointer-events: auto;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22);
  opacity: 0;
  transform: translateY(2px);
  transition: opacity 120ms ease, transform 120ms ease;
}
.fb-box.is-hovered .fb-pill {
  opacity: 1;
  transform: translateY(0);
}
.fb-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #D71921;
  flex-shrink: 0;
}
`;function K(n){if(typeof window>"u"||typeof document>"u"||window.parent===window)return R;let u=h(n.flatbaseUrl);if(u.length===0)return R;let a=n.attribute??"data-flatbase",r=null,s="edit",c=!1,p=!1,i=null,d=null,o=null,f=0,g=new Map,E=null,O=null;function H(){return(document.documentElement.getAttribute("dir")||document.body?.dir||"ltr").toLowerCase()==="rtl"?"rtl":"ltr"}function k(){return`${window.location.pathname}${window.location.search}${window.location.hash}`}function T(e){if(!p){if(r){window.parent.postMessage(e,r);return}for(let t of u)window.parent.postMessage(e,t)}}function _(e){!r||s!=="edit"||c||T({type:"flatbase:edit",v:1,target:e})}function W(){if(i||p)return;i=document.createElement("div"),i.setAttribute("data-flatbase-overlay-host","true"),d=i.attachShadow({mode:"open"});let e=document.createElement("style");e.textContent=J,d.appendChild(e),document.documentElement.appendChild(i)}function I(){for(let{box:e}of g.values())e.remove();g.clear()}function M(e,t){let l=e.getBoundingClientRect();if(l.width===0&&l.height===0){t.style.display="none";return}t.style.display="block",t.style.top=`${l.top}px`,t.style.left=`${l.left}px`,t.style.width=`${l.width}px`,t.style.height=`${l.height}px`,t.classList.toggle("is-hovered",e===o)}function S(){f||p||(f=window.requestAnimationFrame(()=>{if(f=0,!(p||c||s!=="edit"||!r))for(let[e,t]of g.entries()){if(!e.isConnected){t.box.remove(),g.delete(e);continue}M(e,t.box)}}))}function v(){if(p||!r)return;if(c||s!=="edit"){I();return}if(W(),!d)return;let e=new Set;document.querySelectorAll(`[${a}]`).forEach(l=>{let y=A(l.getAttribute(a));if(!y)return;e.add(l);let C=g.get(l);if(C){C.target=y,M(l,C.box);return}let w=document.createElement("div");w.className="fb-box";let b=document.createElement("button");b.type="button",b.className="fb-pill";let G=document.createElement("span");G.className="fb-dot";let F=document.createElement("span");F.textContent=y.label||(y.fields&&y.fields.length>0?`${y.collection} \xB7 ${y.fields.join(", ")}`:y.collection),b.appendChild(G),b.appendChild(F),b.addEventListener("click",B=>{B.preventDefault(),B.stopPropagation();let j=g.get(l);j&&_(j.target)}),w.appendChild(b),d.appendChild(w),g.set(l,{box:w,target:y}),O?.observe(l),M(l,w)});for(let[l,y]of g.entries())e.has(l)||(O?.unobserve(l),y.box.remove(),g.delete(l))}function N(e){if(!(e instanceof Element))return null;let t=e.closest(`[${a}]`);return t instanceof HTMLElement?t:null}function P(e){if(c||s!=="edit"||!r)return;let t=N(e.target);t!==o&&(o=t,S())}function D(e){if(c||s!=="edit"||!r)return;let t=N(e.target);if(!t)return;let l=g.get(t);l&&(e.preventDefault(),e.stopPropagation(),_(l.target))}function x(){S()}function U(e){if(e.source!==window.parent||!u.includes(e.origin))return;let t=e.data;if(!(!t||typeof t!="object"||t.v!==1)){if(t.type==="flatbase:init")r=e.origin,s=t.mode??"edit",n.onModeChange?.(s),t.token&&n.onPreviewToken?.(t.token,t.expiresAt),Y(),v();else if(t.type==="flatbase:mode"){if(r&&e.origin!==r)return;s=t.mode,o=null,n.onModeChange?.(s),v()}else if(t.type==="flatbase:token-refresh"){if(r&&e.origin!==r)return;n.onPreviewToken?.(t.token,t.expiresAt)}else if(t.type==="flatbase:saved"){if(r&&e.origin!==r)return;n.onSaved?.({collection:t.collection,item:t.item,fields:t.fields})}}}function Y(){E||(E=new MutationObserver(()=>{v()}),E.observe(document.documentElement,{childList:!0,subtree:!0,attributes:!0,attributeFilter:[a,"dir"]}),typeof ResizeObserver<"u"&&(O=new ResizeObserver(()=>S())))}let L=k();function V(){let e=k();e!==L&&(L=e,T({type:"flatbase:navigate",v:1,path:e,dir:H()}),v())}let $=window.history.pushState.bind(window.history),z=window.history.replaceState.bind(window.history);return window.history.pushState=function(...t){$(...t),V()},window.history.replaceState=function(...t){z(...t),V()},window.addEventListener("popstate",V),window.addEventListener("message",U),window.addEventListener("pointermove",P,{passive:!0}),window.addEventListener("click",D,{capture:!0}),window.addEventListener("scroll",x,{capture:!0,passive:!0}),window.addEventListener("resize",x,{passive:!0}),T({type:"flatbase:hello",v:1,path:L,dir:H()}),{setMode(e){s=e,o=null,v()},disable(){return c=!0,o=null,I(),{enable(){p||(c=!1,v())}}},remove(){p||(p=!0,f&&window.cancelAnimationFrame(f),E?.disconnect(),O?.disconnect(),I(),i?.remove(),i=null,d=null,window.history.pushState=$,window.history.replaceState=z,window.removeEventListener("popstate",V),window.removeEventListener("message",U),window.removeEventListener("pointermove",P),window.removeEventListener("click",D,{capture:!0}),window.removeEventListener("scroll",x,{capture:!0}),window.removeEventListener("resize",x))}}}function Q(n){let u=new Set(h(n.allowedOrigins)),a=null,r=n.initialMode??"edit",s=!1;function c(i){if(s||!a)return;let d=n.getIframe();d?.contentWindow&&d.contentWindow.postMessage(i,a)}async function p(i){if(s)return;let d=n.getIframe();if(!d?.contentWindow||i.source!==d.contentWindow||!u.has(i.origin))return;let o=i.data;if(!(!o||typeof o!="object"||o.v!==1)){if(o.type==="flatbase:hello"){a=i.origin;let f=n.getPreviewToken?await n.getPreviewToken():null;if(s)return;c({type:"flatbase:init",v:1,mode:r,...n.siteId?{siteId:n.siteId}:{},...f?.token?{token:f.token}:{},...f?.expiresAt?{expiresAt:f.expiresAt}:{}}),n.onReady?.({origin:i.origin,path:o.path||"/",dir:o.dir==="rtl"?"rtl":"ltr"})}else if(o.type==="flatbase:edit"){if(a&&i.origin!==a||!o.target?.collection||!o.target?.item)return;n.onEdit(o.target)}else if(o.type==="flatbase:navigate"){if(a&&i.origin!==a)return;n.onNavigate?.({path:o.path||"/",dir:o.dir==="rtl"?"rtl":"ltr"})}}}return window.addEventListener("message",p),{setMode(i){r=i,c({type:"flatbase:mode",v:1,mode:i})},notifySaved(i){c({type:"flatbase:saved",v:1,collection:String(i.collection),item:String(i.item),...Array.isArray(i.fields)?{fields:Array.from(i.fields,String)}:{}})},sendToken(i,d){c({type:"flatbase:token-refresh",v:1,token:i,...d?{expiresAt:d}:{}})},destroy(){s=!0,window.removeEventListener("message",p)}}}export{m as VISUAL_EDITING_PROTOCOL_VERSION,K as apply,Q as createVisualEditorHost,h as normalizeOrigins,A as parseAttr,q as setAttr};
