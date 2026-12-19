// Small original Spine 3.8 region fixture. Strings and counts here fit one-byte varints.
export function robotBinary(){
  const data=[];
  function bytes(...v){data.push(...v)}
  function text(s){const b=Buffer.from(s);bytes(b.length+1,...b)}
  function floats(...nums){for(const n of nums){const b=Buffer.alloc(4);b.writeFloatBE(n);bytes(...b)}}
  text('mcp-sample');text('3.8.99');floats(-64,-64,128,128);bytes(0);
  bytes(2);text('robot');text('warm');
  bytes(2);
  for(const name of ['root','body']){
    text(name);if(name==='body')bytes(0);
    floats(0,0,0,1,1,0,0,0);bytes(0,0);
  }
  bytes(1);text('body-slot');bytes(1,255,255,255,255,255,255,255,255,1,0);
  bytes(0,0,0);
  function skin(g,b){
    bytes(1,0,1,1,0,0,0);
    floats(0,0,0,1,1,128,128);
    bytes(255,g,b,255);
  }
  skin(255,255);
  bytes(1,2,0,0,0,0);skin(176,128);
  bytes(0,2);
  for(const name of ['idle','hop']){
    text(name);
    bytes(0,1,1,1,name==='idle'?0:1,3);
    for(let i=0;i<3;i++){
      floats(i*.5);
      if(name==='idle')floats(i===1?15:-15);
      else floats(0,i===1?70:0);
      if(i!==2)bytes(0);
    }
    bytes(0,0,0,0,0,0);
  }
  return Buffer.from(data);
}
