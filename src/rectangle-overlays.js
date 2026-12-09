import {DEFAULT_DRAWING_COLOR} from './drawing-colors.js';
import {drawingLabelFigures, thinRectBorderFigures} from './drawing-labels.js';
import {resolveDrawingPoints} from './drawing-state.js';

// Two persisted opposite corners produce eight resize handles and a move handle.
// Side ownership is resolved at drag start, so reversed/crossed anchors work too.
export const RECTANGLE_HANDLES=Object.freeze(['nw','n','ne','w','center','e','sw','s','se']);
export const rectangleCursor=key=>({n:'ns-resize',s:'ns-resize',e:'ew-resize',w:'ew-resize',nw:'nwse-resize',se:'nwse-resize',ne:'nesw-resize',sw:'nesw-resize',center:'grab',body:'grab'})[String(key).replace('rectangle-','')]||'grab';
export function rectangleFigureStyles(styles={}){
 const rect=styles.rect || {},line=styles.line || {};
 const borderColor=rect.borderColor || line.color || DEFAULT_DRAWING_COLOR;
 const fill=rect.color || (/^#[a-f\d]{6}$/i.test(borderColor)?borderColor+'1f':`color-mix(in srgb, ${borderColor} 12%, transparent)`);
 return {style:'stroke_fill',borderColor,borderSize:line.size || rect.borderSize || 1,borderStyle:line.style || rect.borderStyle || 'solid',color:fill,
  ...(line.dashedValue?{borderDashedValue:line.dashedValue}:{})};
}
export function rectangleHandleCoordinates(coordinates){
 const [a,b]=coordinates,x=Math.min(a.x,b.x),right=Math.max(a.x,b.x),y=Math.min(a.y,b.y),bottom=Math.max(a.y,b.y),cx=(x+right)/2,cy=(y+bottom)/2;
 return {nw:{x,y},n:{x:cx,y},ne:{x:right,y},w:{x,y:cy},center:{x:cx,y:cy},e:{x:right,y:cy},sw:{x,y:bottom},s:{x:cx,y:bottom},se:{x:right,y:bottom}};
}
function setIndex(point,index,resolveTime){
 if(!Number.isFinite(index))return;
 const rounded=Math.round(index);
 if(rounded===point.dataIndex)return;
 point.dataIndex=rounded;
 const ts=typeof resolveTime==='function'?resolveTime(rounded):null;
 if(Number.isFinite(ts))point.timestamp=ts;
 else delete point.timestamp;
}
export function moveRectanglePoints(start,key,point,origin,{reverse=false,timeAt,axis}={}){
 const points=start.map(p=>({...p}));if(points.length!==2||!Number.isFinite(point?.value))return points;
 const resolveTime=typeof timeAt==='function'?timeAt:(axis&&typeof axis.timeAt==='function'?idx=>axis.timeAt(idx):null);
 const handle=String(key).replace('rectangle-','');
 const hasIdx=Number.isFinite(start[0]?.dataIndex)&&Number.isFinite(start[1]?.dataIndex);
 const hasTs=Number.isFinite(start[0]?.timestamp)&&Number.isFinite(start[1]?.timestamp);
 const left=hasIdx?(start[0].dataIndex<=start[1].dataIndex?0:1):(hasTs&&start[0].timestamp<=start[1].timestamp?0:1),right=1-left;
 const top=(reverse?start[0].value<=start[1].value:start[0].value>=start[1].value)?0:1,bottom=1-top;
 if(handle==='body'||handle==='center'){
  if(!Number.isFinite(origin?.value))return points;
  const bars=Number.isFinite(point.dataIndex)&&Number.isFinite(origin.dataIndex)?Math.round(point.dataIndex-origin.dataIndex):0,delta=point.value-origin.value;
  for(let i=0;i<2;i++){points[i].value=start[i].value+delta;if(bars&&Number.isFinite(start[i].dataIndex))setIndex(points[i],start[i].dataIndex+bars,resolveTime);}
 }else if(RECTANGLE_HANDLES.includes(handle)){
  if(handle.includes('w'))setIndex(points[left],point.dataIndex,resolveTime);
  if(handle.includes('e'))setIndex(points[right],point.dataIndex,resolveTime);
  if(handle.includes('n'))points[top].value=point.value;
  if(handle.includes('s'))points[bottom].value=point.value;
 }
 return points;
}
function handleHitAttrs(key,handles){
 const {nw,ne,sw,se}=handles,p=handles[key];
 const boxW=se.x-nw.x,boxH=se.y-nw.y;
 if(key==='n')return {x:boxW>24?nw.x+6:p.x-9,y:nw.y-6,width:Math.max(18,boxW-12),height:12};
 if(key==='s')return {x:boxW>24?sw.x+6:p.x-9,y:sw.y-6,width:Math.max(18,boxW-12),height:12};
 if(key==='w')return {x:nw.x-6,y:boxH>24?nw.y+6:p.y-9,width:12,height:Math.max(18,boxH-12)};
 if(key==='e')return {x:ne.x-6,y:boxH>24?ne.y+6:p.y-9,width:12,height:Math.max(18,boxH-12)};
 return {x:p.x-9,y:p.y-9,width:18,height:18};
}
export function registerRectangleOverlay(register,context={}){
 const drags=new WeakMap();
 register({name:'rect',totalStep:3,needDefaultPointFigure:false,needDefaultXAxisFigure:false,needDefaultYAxisFigure:false,
  onPressedMoveStart:({overlay,figureKey,...event})=>{
   if(overlay.isDrawing?.())return false;
   context.select?.(overlay);if(overlay.lock)return false;
   const axis=typeof context.axis==='function'?context.axis():context.axis;
   const timeAt=typeof context.timeAt==='function'?context.timeAt:(axis&&typeof axis.timeAt==='function'?idx=>axis.timeAt(idx):null);
   const points=context.resolvePoints?.(overlay.points)||(axis?resolveDrawingPoints(overlay.points,axis):overlay.points.map(p=>({...p})));
   drags.set(overlay,{points,key:figureKey,origin:context.point?.(event),reverse:context.reverse?.()||false,timeAt,axis});context.cursor?.(rectangleCursor(figureKey));return false;
  },
  onPressedMoving:({overlay,...event})=>{
   if(overlay.isDrawing?.())return false;
   const drag=drags.get(overlay),point=context.point?.(event);if(!drag||!point)return true;
   context.updatePoints?.(overlay.id,moveRectanglePoints(drag.points,drag.key,point,drag.origin,drag));return true;
  },
  createPointFigures:({coordinates,overlay,bounding})=>{
   const drawing=Boolean(overlay.isDrawing?.());
   const styles=rectangleFigureStyles(overlay.styles);
   if(coordinates.length===1){
    const p=coordinates[0];
    if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y))return [];
    return [
     {type:'line',attrs:{coordinates:[{x:p.x-6,y:p.y},{x:p.x+6,y:p.y}]},styles:{color:styles.borderColor,size:1,style:'solid'},ignoreEvent:true},
     {type:'line',attrs:{coordinates:[{x:p.x,y:p.y-6},{x:p.x,y:p.y+6}]},styles:{color:styles.borderColor,size:1,style:'solid'},ignoreEvent:true},
     {type:'circle',attrs:{x:p.x,y:p.y,r:3.5},styles:{style:'stroke_fill',color:'#ffffff',borderColor:styles.borderColor,borderSize:1.5},ignoreEvent:true},
    ];
   }
   if(coordinates.length<2)return [];
   const handles=rectangleHandleCoordinates(coordinates),{nw,ne,sw,se}=handles;
   const {extendLeft,extendRight,middleLine}=overlay.styles?.rect||{};
   const height=se.y-nw.y;
   const left=extendLeft===true?Math.min(0,nw.x):nw.x;
   const right=extendRight===true&&Number.isFinite(bounding?.width)?Math.max(bounding.width,se.x):se.x;
   const extended=left!==nw.x||right!==se.x;
   const hasW=Number.isFinite(bounding?.width)&&bounding.width>0;
   const pad=200;
   const clampLarge=!extended&&hasW&&(left<-pad||right>bounding.width+pad)&&right>=0&&left<=bounding.width;
   const drawLeft=clampLarge?Math.max(-pad,left):left;
   const drawRight=clampLarge?Math.min(bounding.width+pad,right):right;
   const width=drawRight-drawLeft;
   const figures=[{key:'rectangle-body',type:'rect',attrs:{x:drawLeft,y:nw.y,width,height},styles:extended?{...styles,style:'fill'}:styles,...(drawing?{ignoreEvent:true}:{})}];
   const outline={color:styles.borderColor,size:styles.borderSize,style:styles.borderStyle,
    ...(overlay.styles?.line?.dashedValue?{dashedValue:overlay.styles.line.dashedValue}:{})};
   if(extended){
    const border=(x1,y1,x2,y2)=>figures.push({type:'line',attrs:{coordinates:[{x:x1,y:y1},{x:x2,y:y2}]},styles:outline,ignoreEvent:true});
    border(drawLeft,nw.y,drawRight,nw.y);
    border(drawLeft,se.y,drawRight,se.y);
    if(!extendLeft)border(nw.x,nw.y,nw.x,se.y);
    if(!extendRight)border(se.x,nw.y,se.x,se.y);
   }
   // KLineCharts skips the stroke of filled rectangles at or below twice the pen width,
   // and sub-pixel floats (< 2px) collapse visually when zoomed out.
   if(!extended){
    figures.push(...thinRectBorderFigures(drawLeft,nw.y,width,height,outline));
   }
   if(middleLine?.visible===true)figures.push({type:'line',attrs:{coordinates:[{x:drawLeft,y:handles.center.y},{x:drawRight,y:handles.center.y}]},
    styles:{...outline,...middleLine},ignoreEvent:true});
   figures.push(...drawingLabelFigures(overlay.styles?.label,nw,se,{inside:true}));
   if(!overlay.lock&&!drawing&&(context.selected?.()===overlay.id||context.hovered?.()===overlay.id)){
    // Draw corners after full-edge side hit-ribbons, so corners always win over edges and body.
    for(const key of ['center','n','s','w','e','nw','ne','sw','se']){const p=handles[key];figures.push(
     {key:'rectangle-'+key,type:'rect',attrs:handleHitAttrs(key,handles),styles:{style:'fill',color:'transparent'}},
     {type:'rect',attrs:{x:p.x-3.5,y:p.y-3.5,width:7,height:7},styles:{style:'stroke_fill',color:'#ffffff',borderColor:'#2962ff',borderSize:1.5},ignoreEvent:true});}
   }
   return figures;
  },
 });
}
