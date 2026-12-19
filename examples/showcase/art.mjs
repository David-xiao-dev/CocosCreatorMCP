// Run after installing three@0.180.0 in artifacts/av-tools.
import {writeFile} from 'node:fs/promises';
import * as T from '../../artifacts/av-tools/node_modules/three/build/three.module.js';
import {mergeGeometries} from '../../artifacts/av-tools/node_modules/three/examples/jsm/utils/BufferGeometryUtils.js';
import {GLTFExporter} from '../../artifacts/av-tools/node_modules/three/examples/jsm/exporters/GLTFExporter.js';

globalThis.FileReader=class {
  async readAsArrayBuffer(blob){this.result=await blob.arrayBuffer();this.onloadend()}
};
const tau=2*Math.PI;
const parts=new Map();
function surface(name,color,metalness,roughness,glow=0){
  const material=new T.MeshStandardMaterial({name,color,metalness,roughness,emissive:color,emissiveIntensity:glow});
  parts.set(material,[]);
  return material;
}
const jade=surface('Verdigris',0x23dec0,.27,.19,.16);
const blue=surface('Lagoon',0x007990,.12,.25,.18);
const mint=surface('Ice',0x9cffe2,.16,.15,.26);
const gold=surface('Brass',0xffbd44,.46,.24,.13);
const inlay=surface('Ivory',0xffebb8,.18,.27,.31);
const dark=surface('Enamel',0x113041,.12,.42,.1);
const stone=surface('Slate',0x35616b,.06,.5,.16);
function add(m,g,x=0,y=0,z=0,rx=0,ry=0,rz=0){
  if(g.index)g=g.toNonIndexed();
  g.deleteAttribute('uv');
  g.rotateZ(rz).rotateX(rx).rotateY(ry).translate(x,y,z);
  parts.get(m).push(g);
}
function ring(m,r,t,y){add(m,new T.TorusGeometry(r,t,8,80),0,y,0,Math.PI/2)}
async function exportModel(name){
  const group=new T.Group();
  group.name=name;
  for(const [m,list] of parts){
    if(!list.length)continue;
    const mesh=new T.Mesh(mergeGeometries(list),m);
    mesh.name=m.name;
    group.add(mesh);
    list.length=0;
  }
  const data=await new GLTFExporter().parseAsync(group,{binary:true});
  await writeFile(new URL(name+'.glb',import.meta.url),new Uint8Array(data));
}
const point=(r,y,i)=>[r*Math.sin(i*tau/8),y,r*Math.cos(i*tau/8)];
function face(m,...vertices){
  const g=new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(vertices.flat(),3));
  g.computeVertexNormals();
  add(m,g);
}
for(let i=0;i<8;i++){
  const a=point(.37,.89,i),b=point(.37,.89,i+1),c=point(.76,.35,i+.5),d=point(.76,.35,i+1.5);
  const e=point(.55,-.34,i),f=point(.55,-.34,i+1);
  face(i%2?mint:jade,[0,1.06,0],a,b);
  face(i%2?jade:mint,a,c,b);
  face(i%2?blue:jade,c,d,b);
  face(i%2?jade:blue,c,e,f);
  face(i%2?blue:mint,c,f,d);
  face(i%2?blue:jade,e,[0,-.96,0],f);
}
ring(gold,.58,.055,-.35);
ring(inlay,.545,.018,-.43);
for(let i=0;i<8;i++){
  const angle=tau*i/8;
  const pos=(r,y)=>new T.Vector3(r*Math.sin(angle),y,r*Math.cos(angle));
  const curve=new T.CatmullRomCurve3([pos(.13,-.87),pos(.54,-.48),pos(.77,.01),pos(.8,i%2?.23:.49)]);
  add(gold,new T.TubeGeometry(curve,12,.032,6,false));
  const {x,y,z}=pos(.63,-.33);
  add(gold,new T.OctahedronGeometry(.122).scale(1,1.7,.56),x,y,z,0,angle);
  add(inlay,new T.OctahedronGeometry(.055),x*1.105,y,z*1.105);
}
add(gold,new T.CylinderGeometry(.16,.095,.14,8),0,-.91);
await exportModel('Tideheart');
for(const [m,r,y,h] of [[dark,2,-.34,.19],[gold,1.86,-.235,.055],[stone,1.76,-.14,.17],[dark,1.66,-.045,.09]]){
  add(m,new T.CylinderGeometry(r,r+.055,h,80),0,y);
}
ring(gold,1.61,.026,.006);
ring(gold,1.28,.012,.006);
ring(jade,.94,.017,.006);
for(let i=0;i<48;i++){
  const a=tau*i/48;
  add(i%4?gold:inlay,new T.BoxGeometry(i%4?.018:.063,.015,i%4?.09:.21),1.435*Math.sin(a),.004,1.435*Math.cos(a),0,a);
}
await exportModel('Plinth');

const rate=44100,count=Math.round(rate*.85);
const pcm=Buffer.alloc(44+count*2);
pcm.write('RIFF');pcm.writeUInt32LE(pcm.length-8,4);pcm.write('WAVEfmt ',8);
pcm.writeUInt32LE(16,16);pcm.writeUInt16LE(1,20);pcm.writeUInt16LE(1,22);
pcm.writeUInt32LE(rate,24);pcm.writeUInt32LE(rate*2,28);pcm.writeUInt16LE(2,32);
pcm.writeUInt16LE(16,34);pcm.write('data',36);pcm.writeUInt32LE(count*2,40);
for(let i=0;i<count;i++){
  const t=i/rate;
  const bell=[659.255,987.77,1318.51].reduce((v,f,j)=>{
    const s=t-j*.053;
    return s<=0?v:v+Math.sin(tau*f*s)*Math.exp(-6*s)*Math.min(1,s*125);
  },0);
  pcm.writeInt16LE(Math.round(9300*bell*Math.min(1,(count-i)/600)),44+2*i);
}
await writeFile(new URL('Chime.wav',import.meta.url),pcm);
