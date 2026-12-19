import test from 'node:test';
import assert from 'node:assert/strict';
import { fixLayout, shift, widgetMargins, spacing } from '../extension/layout-fix.cjs';

const box={x:0,y:0,width:100,height:100};
test('Correction handles opposite margins, rejects stretching and undersized containers',()=>{
  const d=shift({x:-8,y:80,width:30,height:20},box,4);
  assert.deepEqual(d,{x:12,y:-4});
  assert.equal(shift(box,box,1),null);
  const widget={isAlignLeft:true,isAlignTop:true,isAbsoluteTop:true,isAbsoluteLeft:true,left:-8,top:0};
  assert.deepEqual(widgetMargins(widget,d),{left:4,top:4});
  assert.equal(widgetMargins({...widget,isAlignRight:true},d),null);
  assert.equal(widgetMargins({...widget,isAbsoluteLeft:false},d),null);
});
test('Only reduce simple layout spacing within available space',()=>{
  const rows=Array(3).fill({bounds:{width:25,height:30}});
  const props={type:2,resizeMode:0,spacingY:12,paddingTop:2,paddingBottom:2};
  assert.deepEqual(spacing(props,rows,box,2),{spacingY:3});
  assert.equal(spacing({...props,resizeMode:2},rows,box,2),undefined);
  assert.equal(spacing({...props,type:3},rows,box,2),undefined);
  assert.equal(spacing(props,rows,box,5),undefined);
});
function fixture(){
  const state={x:-5,writes:0,points:0};
  const dispatch=async(op,p)=>{
    switch(op){
      case 'ui.measure':return {scene:'test',nodes:[p.node==='parent'?{bounds:box}:{
        uuid:'child',bounds:{x:state.x,y:20,width:10,height:10},canvas:{uuid:'parent',bounds:box},ancestors:['parent']
      }]};
      case 'node.inspect':return {parent:{value:{uuid:'parent'}},__comps__:[],position:{value:{x:state.x,y:20,z:0}}};
      case 'ui.validate':return {issues:state.writes && state.newIssue?[{node:'child',rule:'new'}]:[]};
      case 'scene.checkpoint':
        state.points++;
        if(state.race)state.x++;
        return {checkpointId:'recovery'};
      case 'property.set':
        assert.equal(state.points,1);
        state.writes++;
        state.x=p.dump.value.x;
        return;
      default:throw Error(op);
    }
  };
  return {state,run:p=>fixLayout(dispatch,{node:'child',margin:2,...p})};
}
test('Preview, revision guard, checkpoint before write and readback',async()=>{
  const {run,state}=fixture();
  const plan=await run({dryRun:true});
  assert.equal(state.points,0);
  assert.deepEqual(plan.next,{x:2,y:20,z:0});
  state.x=-6;
  await assert.rejects(run({expectedRevision:plan.revision}),/changed since preview/);
  assert.equal(state.points,0);
  state.race=true;
  await assert.rejects(run({}),/Concurrent layout/);
  assert.equal(state.writes,0);
  state.points=0;
  state.race=false;
  const result=await run({expectedRevision:plan.revision});
  assert.equal(result.checkpointId,'recovery');
  assert.equal(result.after.x,2);
  assert.equal(result.saved,false);
  assert.equal(state.writes,1);
});
test('New issues stop further corrections and identify the recovery checkpoint',async()=>{
  const {state,run}=fixture();
  state.newIssue=true;
  await assert.rejects(run({}),/scene.restore.*checkpointId=recovery/);
  assert.equal(state.writes,1);
});
