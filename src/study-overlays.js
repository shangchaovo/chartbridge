import {anchoredVwap,regressionChannel,candleVolumeProfile,studyIndexRange} from './drawing-studies.js';
import {pointsSpan,collapsedDotFigure,minimumSpanSegment,clipSegmentToBounds,lineHitRibbonFigure} from './drawing-labels.js';
import {resolvePointBarIndex} from './drawing-state.js';

const line=(coordinates,color='#2962ff',style='solid',size=1.3)=>({type:'line',attrs:{coordinates},styles:{color,size,style}});
const text=(x,y,value,color='#2962ff')=>({type:'text',attrs:{x,y,text:value,baseline:'bottom'},styles:{color,size:10,backgroundColor:'rgba(19,23,34,.82)',paddingLeft:4,paddingRight:4},ignoreEvent:true});
const fmt=value=>Number(value.toFixed(5)).toLocaleString('en-US',{maximumFractionDigits:5});

function clipHuge(a,b,bounding){
  if(!bounding||!Number.isFinite(bounding.width)||!Number.isFinite(bounding.height))return [a,b];
  const pad=2000;
  if(a.x>=-pad&&a.x<=bounding.width+pad&&a.y>=-pad&&a.y<=bounding.height+pad&&
     b.x>=-pad&&b.x<=bounding.width+pad&&b.y>=-pad&&b.y<=bounding.height+pad)return [a,b];
  return clipSegmentToBounds(a,b,bounding,200);
}

export function registerStudyOverlays(register,context={}) {
  const resolveIdx=(point,args)=>resolvePointBarIndex(point,{
    candles:context.candles?.(),
    xAxis:args?.xAxis,
    chartStore:args?.chartStore,
    timeScale:args?.timeScale,
  });

  register({name:'infoLine',totalStep:3,needDefaultPointFigure:true,createPointFigures:args=>{
    const {coordinates,overlay,bounding}=args;
    if(coordinates.length<2)return [];
    const [a,b]=coordinates,[p,q]=overlay.points,change=q.value-p.value,percent=p.value?change/Math.abs(p.value)*100:null;
    const i0=resolveIdx(p,args),i1=resolveIdx(q,args);
    const bars=Number.isFinite(i0)&&Number.isFinite(i1)?Math.round(Math.abs(i1-i0)):null;
    const color=overlay?.styles?.line?.color||'#2962ff',size=overlay?.styles?.line?.size||1.3;
    const dist=Math.hypot(b.x-a.x,b.y-a.y);
    const seg=dist<2?minimumSpanSegment(a,b,2):(clipHuge(a,b,bounding)||[a,b]);
    const figures=[line(seg,color,'solid',size)];
    if(dist<2)figures.push(collapsedDotFigure((a.x+b.x)/2,(a.y+b.y)/2,color,size));
    else{const ribbon=lineHitRibbonFigure(seg[0],seg[1],6);if(ribbon)figures.push(ribbon);}
    figures.push(text((a.x+b.x)/2,Math.min(a.y,b.y)-8,`${change>=0?'+':''}${fmt(change)} · ${percent===null?'—':fmt(percent)+'%'}${bars!==null?' · '+bars+' 根间隔':''}`,color));
    return figures;
  }});

  register({name:'localEllipse',totalStep:3,needDefaultPointFigure:true,createPointFigures:({coordinates,overlay})=>{
    if(coordinates.length<2)return [];
    const [a,b]=coordinates,cx=(a.x+b.x)/2,cy=(a.y+b.y)/2,rx=Math.abs(b.x-a.x)/2,ry=Math.abs(b.y-a.y)/2;
    const color=overlay?.styles?.line?.color||'#2962ff',size=overlay?.styles?.line?.size||1.3,style=overlay?.styles?.line?.style||'solid';
    if(rx<1&&ry<1){
      return [{type:'circle',attrs:{x:cx,y:cy,r:2.5},styles:{style:'stroke_fill',borderColor:color,borderSize:Math.max(size,1.5),color:`${color}22`}}];
    }
    if(rx<1)return [line([{x:cx,y:cy-ry},{x:cx,y:cy+ry}],color,style,Math.max(size,1.5))];
    if(ry<1)return [line([{x:cx-rx,y:cy},{x:cx+rx,y:cy}],color,style,Math.max(size,1.5))];
    return [line(Array.from({length:65},(_,i)=>({x:cx+rx*Math.cos(i*Math.PI/32),y:cy+ry*Math.sin(i*Math.PI/32)})),color,style,size)];
  }});

  register({name:'fibTimeZones',totalStep:3,needDefaultPointFigure:true,createPointFigures:args=>{
    const {coordinates,overlay,bounding,xAxis}=args;
    if(coordinates.length<2)return [];
    const [a,b]=coordinates,[p,q]=overlay.points;
    const i0=resolveIdx(p,args),i1=resolveIdx(q,args);
    const hasResolved=Boolean(xAxis)&&Number.isFinite(i0)&&Number.isFinite(i1);
    const d=hasResolved?i1-i0:0;
    const color=overlay?.styles?.line?.color||'#2962ff';
    const hasW=Number.isFinite(bounding?.width)&&bounding.width>0;
    return [0,1,2,3,5,8,13,21].flatMap(factor=>{
      const x=hasResolved?xAxis.convertToPixel(i0+d*factor):a.x+(b.x-a.x)*factor;
      if(!Number.isFinite(x))return [];
      if(hasW&&(x<-200||x>bounding.width+200))return [];
      return [line([{x,y:0},{x,y:bounding.height}],color,'dashed'),text(x+3,16,String(factor),color)];
    });
  }});

  register({name:'anchoredVWAP',totalStep:2,needDefaultPointFigure:true,createPointFigures:({overlay,xAxis,yAxis})=>{
    const candles=context.candles?.()||[],range=studyIndexRange(candles,overlay.points);if(!range||!xAxis||!yAxis)return [];
    const values=anchoredVwap(candles,range[0]);if(!values.length)return [text(xAxis.convertToPixel(range[0]),30,'锚定 VWAP：缺少成交量')];
    const coordinates=values.map(p=>({x:xAxis.convertToPixel(p.index),y:yAxis.convertToPixel(p.value)})),end=coordinates.at(-1);
    const figures=[];
    if(coordinates.length>1)figures.push(line(coordinates,'#2962ff'));
    const span=pointsSpan(coordinates);
    if(coordinates.length===1||(span&&span.width<2&&span.height<2)){
      figures.push(collapsedDotFigure(end.x,end.y,'#2962ff',2));
    }
    figures.push(text(end.x-130,end.y-5,`锚定 VWAP ${fmt(values.at(-1).value)}`,'#2962ff'));
    return figures;
  }});

  register({name:'regressionChannel',totalStep:3,needDefaultPointFigure:true,createPointFigures:({overlay,xAxis,yAxis,bounding})=>{
    const candles=context.candles?.()||[],range=studyIndexRange(candles,overlay.points);if(!range||overlay.points.length<2||!xAxis||!yAxis)return [];
    const r=regressionChannel(candles,...range);if(!r)return [];
    const x1=xAxis.convertToPixel(range[0]),x2=xAxis.convertToPixel(range[1]);
    const figures=[];
    const ys=[];
    for(const factor of [0,-2,2]){
      const y1=yAxis.convertToPixel(r.start+factor*r.deviation),y2=yAxis.convertToPixel(r.end+factor*r.deviation);
      ys.push(y1,y2);
      const seg=clipHuge({x:x1,y:y1},{x:x2,y:y2},bounding);
      if(seg)figures.push(line(seg,factor?'#787b86':'#2962ff',factor?'dashed':'solid'));
    }
    const minY=Math.min(...ys),maxY=Math.max(...ys),cx=(x1+x2)/2,cy=(minY+maxY)/2;
    if(Math.abs(x2-x1)<2){
      if(Math.abs(maxY-minY)>=2)figures.push(line([{x:cx,y:minY},{x:cx,y:maxY}],'#2962ff','solid',2));
      else figures.push(collapsedDotFigure(cx,cy,'#2962ff',2));
    }
    figures.push(text(x1,Math.min(yAxis.convertToPixel(r.start),yAxis.convertToPixel(r.end))-8,`回归通道 ±2σ · R² ${r.rSquared.toFixed(3)} · ${r.count} 根`));
    return figures;
  }});

  register({name:'fixedVolumeProfile',totalStep:3,needDefaultPointFigure:true,createPointFigures:({overlay,xAxis,yAxis})=>{
    const candles=context.candles?.()||[],range=studyIndexRange(candles,overlay.points);if(!range||overlay.points.length<2||!xAxis||!yAxis)return [];
    const p=candleVolumeProfile(candles.slice(range[0],range[1]+1));if(!p)return [text(xAxis.convertToPixel(range[0]),30,'区间量能分布：缺少成交量')];
    const x1=xAxis.convertToPixel(range[0]),x2=xAxis.convertToPixel(range[1]),right=Math.max(x1,x2),maxWidth=Math.max(30,Math.abs(x2-x1)*.4);
    const figures=p.bins.map((bin,index)=>{
      const y1=yAxis.convertToPixel(bin.low),y2=yAxis.convertToPixel(bin.high);
      const width=bin.volume>0?Math.max(2,bin.volume/p.max*maxWidth):0;
      return {type:'rect',attrs:{x:right-width,y:Math.min(y1,y2),width,height:Math.max(1.5,Math.abs(y2-y1)-1)},styles:{style:'fill',color:index===p.poc?'#2962ff':'#2962ff55'}};
    });
    const py=yAxis.convertToPixel(p.pocPrice),pocLeft=Math.min(x1,x2,right-maxWidth);
    figures.push(line([{x:pocLeft,y:py},{x:right,y:py}]),text(pocLeft,py-5,`POC ${fmt(p.pocPrice)} · K线估算`));
    figures.push(text(pocLeft,Math.min(yAxis.convertToPixel(p.vah),yAxis.convertToPixel(p.val))-12,`70% 价值区 ${fmt(p.val)} — ${fmt(p.vah)}`));
    return figures;
  }});
}
