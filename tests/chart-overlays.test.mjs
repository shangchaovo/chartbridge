import test from 'node:test';
import assert from 'node:assert/strict';
import {registerChartOverlays,isChannelOverlay,expandChannelPoints,channelDragSnapshot,channelApplyDrag} from '../src/chart-overlays.js';

const templates={};
registerChartOverlays(template=>{templates[template.name]=template;});
const figuresOf=(name,coordinates,overlay)=>templates[name].createPointFigures({coordinates,overlay:{styles:{line:{color:'#089981',size:2}},...overlay},bounding:{width:800,height:600}});

test('channel tools are registered with the six-handle data model',()=>{
  for(const name of ['parallelStraightLine','priceChannelLine']){
    assert.ok(templates[name]);
    assert.equal(isChannelOverlay(name),true);
  }
  assert.equal(isChannelOverlay('segment'),false);
});
test('expandChannelPoints derives six handles; bottom line passes through the width click',()=>{
  const overlay={name:'parallelStraightLine',points:[
    {timestamp:1000,value:100},{timestamp:3000,value:200},{timestamp:2000,value:50},
  ]};
  assert.equal(expandChannelPoints(overlay),true);
  assert.equal(overlay.points.length,6);
  const [ts,te,bs,be,tm,bm]=overlay.points;
  // On-base value at t=2000 is 150; clicked 50 → width offset -100.
  assert.deepEqual(ts,{timestamp:1000,value:100});
  assert.deepEqual(te,{timestamp:3000,value:200});
  assert.deepEqual(bs,{timestamp:1000,value:0});
  assert.deepEqual(be,{timestamp:3000,value:100});
  assert.deepEqual(tm,{timestamp:2000,value:150});
  assert.deepEqual(bm,{timestamp:2000,value:50});
  assert.equal(expandChannelPoints(overlay),false,'already expanded');
  assert.equal(expandChannelPoints({name:'segment',points:[{timestamp:1,value:1},{timestamp:2,value:2},{timestamp:3,value:3}]}),false);
});
test('six-handle figures render band, boundaries and dashed median',()=>{
  const coordinates=[
    {x:100,y:100},{x:300,y:200},{x:100,y:0},{x:300,y:100},{x:200,y:150},{x:200,y:50},
  ];
  const figures=figuresOf('parallelStraightLine',coordinates);
  const polygons=figures.filter(f=>f.type==='polygon'),lines=figures.filter(f=>f.type==='line');
  assert.equal(polygons.length,1);
  assert.deepEqual(polygons[0].attrs.coordinates,[
    {x:100,y:100},{x:300,y:200},{x:300,y:100},{x:100,y:0},
  ]);
  assert.equal(polygons[0].styles.color,'#08998133');
  assert.deepEqual(lines[0].attrs.coordinates,[coordinates[0],coordinates[1]]);
  assert.deepEqual(lines[1].attrs.coordinates,[coordinates[2],coordinates[3]]);
  assert.deepEqual(lines[2].attrs.coordinates,[{x:100,y:50},{x:300,y:150}], 'dashed rail follows the channel direction');
  assert.equal(lines[2].styles.style,'dashed');
});
test('mid-draw shows base line plus live parallel through the width anchor',()=>{
  const figures=figuresOf('parallelStraightLine',[{x:100,y:400},{x:300,y:200},{x:200,y:100}]);
  const lines=figures.filter(f=>f.type==='line');
  assert.equal(lines.length,2);
  // k=-1, yAt(200)=300, oy=100-300=-200 → parallel sits 200px above the base.
  assert.deepEqual(lines[1].attrs.coordinates,[{x:100,y:200},{x:300,y:0}]);
});
test('every drag keeps the band a parallelogram',()=>{
  const snapshot=[
    {timestamp:1000,value:100},{timestamp:3000,value:200},
    {timestamp:1000,value:0},{timestamp:3000,value:100},
    {timestamp:2000,value:150},{timestamp:2000,value:50},
  ];
  const assertParallelogram=points=>{
    const slopeTop=(points[1].value-points[0].value)/(points[1].timestamp-points[0].timestamp);
    const slopeBottom=(points[3].value-points[2].value)/(points[3].timestamp-points[2].timestamp);
    assert.equal(Math.abs(slopeTop-slopeBottom)<1e-9,true,'edges parallel');
    assert.equal(points[2].timestamp,points[0].timestamp,'left cap vertical');
    assert.equal(points[3].timestamp,points[1].timestamp,'right cap vertical');
    assert.equal(Math.abs((points[2].value-points[0].value)-(points[3].value-points[1].value))<1e-9,true,'constant width');
  };
  // Corner drag: band re-forms, stays a parallelogram.
  const points=structuredClone(snapshot);
  channelApplyDrag({snapshot,points,performPointIndex:1,performPoint:{timestamp:3400,value:150}});
  assert.deepEqual(points[1],{timestamp:3400,value:150});
  assertParallelogram(points);
  // Width grips resize; the far edge stays frozen.
  const points2=structuredClone(snapshot);
  channelApplyDrag({snapshot,points:points2,performPointIndex:4,performPoint:{timestamp:2500,value:120}});
  assert.deepEqual(points2[2],{timestamp:1000,value:0},'bottom frozen under top grip');
  assert.deepEqual(points2[3],{timestamp:3000,value:100});
  assert.equal(points2[0].value,70,'top edge moves by the midpoint delta, without a corner jump');
  assert.equal(points2[1].value,170);
  assertParallelogram(points2);
  const points3=structuredClone(snapshot);
  channelApplyDrag({snapshot,points:points3,performPointIndex:5,performPoint:{timestamp:1800,value:-40}});
  assert.deepEqual(points3[0],{timestamp:1000,value:100},'top frozen under bottom grip');
  assert.deepEqual(points3[1],{timestamp:3000,value:200});
  assert.equal(points3[2].value,-90,'bottom edge moves by its own midpoint delta');
  assert.equal(points3[3].value,10);
  assertParallelogram(points3);
  for(const grip of [4,5]){
    const parked=structuredClone(snapshot);
    channelApplyDrag({snapshot,points:parked,performPointIndex:grip,performPoint:structuredClone(snapshot[grip])});
    assert.deepEqual(parked,snapshot,`pressing width grip ${grip} does not jump`);
  }
  // Idempotent under a parked pointer.
  for(let frame=0;frame<3;frame++){
    channelApplyDrag({snapshot,points:points2,performPointIndex:4,performPoint:{timestamp:2500,value:120}});
  }
  assertParallelogram(points2);
});
test('body drag translates the whole band; corners and grips all follow',()=>{
  const snapshot=[
    {timestamp:1000,value:100},{timestamp:3000,value:200},
    {timestamp:1000,value:0},{timestamp:3000,value:100},
    {timestamp:2000,value:150},{timestamp:2000,value:50},
  ];
  snapshot.bodyTime=1500;snapshot.bodyValue=75;
  const points=structuredClone(snapshot);
  const ok=channelApplyDrag({snapshot,points,performPointIndex:-1,performPoint:{timestamp:3500,value:125}});
  assert.equal(ok,true);
  // Delta: dt=+2000, dv=+50 — every point shifts by exactly that.
  assert.deepEqual(points[0],{timestamp:3000,value:150});
  assert.deepEqual(points[1],{timestamp:5000,value:250});
  assert.deepEqual(points[2],{timestamp:3000,value:50});
  assert.deepEqual(points[3],{timestamp:5000,value:150});
  assert.deepEqual(points[4],{timestamp:4000,value:200});
  assert.deepEqual(points[5],{timestamp:4000,value:100});
  // Shape untouched: width and spans identical.
  assert.equal(points[2].value-points[0].value,-100);
  assert.equal(points[1].timestamp-points[0].timestamp,2000);
  // Idempotent while parked.
  for(let frame=0;frame<3;frame++){
    channelApplyDrag({snapshot,points,performPointIndex:-1,performPoint:{timestamp:3500,value:125}});
  }
  assert.deepEqual(points[0],{timestamp:3000,value:150});
});
test('vertical base channel renders without dividing by zero',()=>{
  const coordinates=[{x:200,y:100},{x:200,y:300},{x:200,y:0},{x:200,y:200},{x:200,y:50},{x:200,y:150}];
  const figures=figuresOf('parallelStraightLine',coordinates);
  const polygons=figures.filter(f=>f.type==='polygon');
  assert.equal(polygons.length,1);
  assert.deepEqual(polygons[0].attrs.coordinates,[{x:200,y:100},{x:200,y:300},{x:200,y:200},{x:200,y:0}]);
});
test('three-point mid-draw on a vertical base does not crash',()=>{
  const figures=figuresOf('parallelStraightLine',[{x:200,y:100},{x:200,y:300},{x:260,y:200}]);
  assert.equal(figures.length,1);
  assert.equal(figures[0].type,'line');
});
