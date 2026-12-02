/**
 * Start loading lazy images well before they scroll into view.
 *
 * Browsers start a `loading="lazy"` image only shortly before it enters the
 * viewport (Safari and Firefox close to the edge), so on a fast scroll it is
 * still blank when it appears. This runtime switches each lazy image to eager
 * when it comes within two screen heights, so it has loaded by the time it is
 * scrolled in, while images further down still wait. The root is the
 * document itself, so the margin also applies inside a framed preview, where
 * an implicit root ignores it.
 *
 * Before promotion, preserve automatic responsive sizing with the rendered
 * width: native auto sizing otherwise stops applying to the eager image.
 * Resize updates keep that measurement current without changing author rules.
 *
 * Inline in every page, after the body: must stay self-contained and must
 * never contain a literal "</script".
 */
export const EARLY_IMAGE_LOADING_RUNTIME_JS = `(function(){"use strict";
if(typeof IntersectionObserver!=="function")return;
var MARGIN="200% 0px 200% 0px",seen=typeof WeakSet==="function"?new WeakSet():null,observer;
var tracked=[],dirty=[],pending=false,resizeObserver=null,states=typeof WeakMap==="function"?new WeakMap():null;
function auto(value){return typeof value==="string"&&/^\\s*auto(?:\\s*,|\\s*$)/i.test(value);}
function find(image){if(states)return states.get(image);for(var i=0;i<tracked.length;i++)if(tracked[i].image===image)return tracked[i];return null;}
function forget(state){state.active=false;state.queued=false;if(states)states.delete(state.image);if(resizeObserver)resizeObserver.unobserve(state.image);var index=tracked.indexOf(state);if(index!==-1)tracked.splice(index,1);index=dirty.indexOf(state);if(index!==-1)dirty.splice(index,1);}
function attributes(image){var nodes=[image],parent=image.parentElement,result=[];if(parent&&parent.tagName.toLowerCase()==="picture"){for(var i=0;i<parent.children.length;i++){var node=parent.children[i];if(node===image)break;if(node.tagName.toLowerCase()==="source")nodes.push(node);}}for(var j=0;j<nodes.length;j++){var value=nodes[j].getAttribute("sizes");if(auto(value))result.push({node:nodes[j],value:value});}return result;}
function belongs(item,image){if(item.node===image)return true;var parent=image.parentElement;if(!parent||parent.tagName.toLowerCase()!=="picture"||item.node.parentElement!==parent)return false;for(var i=0;i<parent.children.length;i++){if(parent.children[i]===image)return false;if(parent.children[i]===item.node)return true;}return false;}
function owned(state){state.attributes=state.attributes.filter(function(item){return belongs(item,state.image)&&item.node.getAttribute("sizes")===item.value;});return state.attributes.length>0;}
function applicable(item,image){if(item.node===image)return true;var media=item.node.getAttribute("media");if(!media)return true;try{return typeof matchMedia==="function"&&matchMedia(media).matches;}catch(_){return false;}}
function promote(image){observer.unobserve(image);if(image.getAttribute("loading")==="lazy")image.setAttribute("loading","eager");}
function size(state){var image=state.image;if(!image.isConnected){forget(state);return;}if(!owned(state)){forget(state);if(state.near&&!state.promoted)promote(image);return;}var width;try{width=image.getBoundingClientRect().width;}catch(_){return;}if(!(width>0&&isFinite(width)))return;var value=Math.ceil(width)+"px";for(var i=0;i<state.attributes.length;i++){var item=state.attributes[i];if(applicable(item,image)&&item.value!==value){item.node.setAttribute("sizes",value);item.value=value;}}if(state.near&&!state.promoted){promote(image);state.promoted=true;}}
function queue(state){if(!state.active)return;if(!state.queued){state.queued=true;dirty.push(state);}if(pending)return;pending=true;var schedule=typeof requestAnimationFrame==="function"?requestAnimationFrame:function(callback){return setTimeout(callback,16);};schedule(function(){pending=false;var batch=dirty;dirty=[];for(var i=0;i<batch.length;i++){batch[i].queued=false;if(batch[i].active)size(batch[i]);}});}
try{if(typeof ResizeObserver==="function")resizeObserver=new ResizeObserver(function(entries){for(var i=0;i<entries.length;i++){var state=find(entries[i].target);if(state)queue(state);}});}catch(_){}
function load(entries){for(var i=0;i<entries.length;i++){var entry=entries[i];if(!entry.isIntersecting){var previous=find(entry.target);if(previous)previous.near=false;continue;}var image=entry.target;if(image.getAttribute("loading")!=="lazy"){observer.unobserve(image);continue;}var state=find(image);if(!state){var owned=attributes(image);if(!owned.length){promote(image);continue;}state={image:image,attributes:owned,near:true,active:true};tracked.push(state);if(states)states.set(image,state);if(resizeObserver)resizeObserver.observe(image);}state.near=true;size(state);}}
try{observer=new IntersectionObserver(load,{root:document,rootMargin:MARGIN});}catch(_){observer=new IntersectionObserver(load,{rootMargin:MARGIN});}
function scan(){for(var j=tracked.length-1;j>=0;j--){var state=tracked[j];if(!state.image.isConnected)forget(state);else if(!owned(state)){forget(state);if(state.near&&!state.promoted)promote(state.image);}}var images=document.querySelectorAll('img[loading="lazy"]');for(var i=0;i<images.length;i++){var image=images[i];if(seen){if(seen.has(image))continue;seen.add(image);}observer.observe(image);}}
scan();
function resize(){for(var i=0;i<tracked.length;i++)queue(tracked[i]);}
addEventListener("resize",resize);addEventListener("orientationchange",resize);
if(typeof MutationObserver==="function"){var scanPending=false;var options={childList:true,subtree:true};if(!resizeObserver){options.attributes=true;options.attributeFilter=["style","class","hidden"];}new MutationObserver(function(){if(scanPending)return;scanPending=true;setTimeout(function(){scanPending=false;scan();if(!resizeObserver)resize();},100);}).observe(document.documentElement,options);}
})();`;
