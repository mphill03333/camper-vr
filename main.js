/* Camper VR viewer: reads a layout from the link (#v1:...), builds it with the planner's own
   item models (models.js), places it in a simple outdoor scene, and lets a Quest walk around it. */
import * as THREE from 'three';
import {VRButton} from 'three/addons/webxr/VRButton.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {XRControllerModelFactory} from 'three/addons/webxr/XRControllerModelFactory.js';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';

const msg=document.getElementById('msg');
const FLOOR=1000;   /* camper floor height above the ground, mm */
const T=40;         /* body wall thickness, mm */
const Y=new THREE.Vector3(0,1,0);

/* ---------- read the layout from the link ---------- */
async function decode(){
  const h=decodeURIComponent(location.hash.slice(1));
  const m=/^(v[01]):(.+)$/.exec(h);
  if(!m)return null;
  const b64=m[2].replace(/-/g,'+').replace(/_/g,'/');
  let bytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0));
  if(m[1]==='v1'){
    const ds=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    bytes=new Uint8Array(await new Response(ds).arrayBuffer());
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}
function clean(o){
  const LAY=['floor','wall','high','roof','under','over'];
  const num=(v,d)=>isFinite(+v)&&v!==null&&v!==''?+v:d;
  return {
    wb:Math.max(2000,Math.min(5500,num(o.wb,3400))),rw:o.rw==='single'?'single':'dual',
    timber:/^#[0-9a-f]{6}$/i.test(o.timber||'')?o.timber:'#c9a36a',
    wallc:/^#[0-9a-f]{6}$/i.test(o.wallc||'')?o.wallc:'#efece4',
    L:Math.max(1500,Math.min(8000,num(o.L,4200))),W:Math.max(1200,Math.min(2500,num(o.W,2100))),H:Math.max(1500,Math.min(2600,num(o.H,1900))),
    items:(Array.isArray(o.items)?o.items:[]).filter(i=>i&&isFinite(i.x)&&isFinite(i.y)&&i.w>0&&i.d>0).slice(0,500).map(i=>({
      k:String(i.k||'custom').slice(0,20),w:Math.min(20000,+i.w),d:Math.min(20000,+i.d),h:i.h>0?Math.min(5000,+i.h):undefined,
      x:+i.x,y:+i.y,rot:num(i.rot,0),l:LAY.includes(i.l)?i.l:'floor',
      c:/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(i.c||'')?i.c:'#e5e7eb',
      shape:['rect','circle','door'].includes(i.shape)?i.shape:'rect',
      nc:!!i.nc,ext:!!i.ext,z:isFinite(i.z)&&i.z!==null?+i.z:undefined,open:!!i.open,mir:!!i.mir
    }))
  };
}

/* ---------- renderer, scene, camera ---------- */
const renderer=new THREE.WebGLRenderer({antialias:true});
renderer.setPixelRatio(Math.min(2,window.devicePixelRatio));
renderer.setSize(innerWidth,innerHeight);
renderer.xr.enabled=true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.setFoveation(1);
document.body.appendChild(renderer.domElement);
document.body.appendChild(VRButton.createButton(renderer));

const scene=new THREE.Scene();
scene.background=new THREE.Color('#a9cdea');
scene.fog=new THREE.Fog('#bcd6ea',70,330);
const camera=new THREE.PerspectiveCamera(70,innerWidth/innerHeight,0.03,700);
const rig=new THREE.Group();rig.add(camera);scene.add(rig);
scene.add(new THREE.HemisphereLight('#e4f1ff','#6f8f4a',1.25));
const sun=new THREE.DirectionalLight('#fff3dc',1.7);sun.position.set(30,45,20);scene.add(sun);

/* ---------- materials and merged geometry buckets (few draw calls = smooth on a Quest) ---------- */
const mats=new Map(),buckets=new Map();
const GLASS=/^#(bfe3f5)$/i,GLOW=/^#(fde047|fef08a)$/i;
function mat(col,op){
  const key=col+'|'+op;
  if(!mats.has(key)){
    const o=GLASS.test(col)?Math.min(op,0.35):op;
    const p={color:timberize(col),transparent:o<1,opacity:o,depthWrite:o>=1};
    if(GLOW.test(col)){p.emissive=col;p.emissiveIntensity=0.8;}
    mats.set(key,new THREE.MeshLambertMaterial(p));
  }
  return mats.get(key);
}
function put(geo,col,op){
  /* a mirrored item turns its triangles inside out: swap the winding back */
  if(tmpM.determinant()<0&&geo.index){const a=geo.index.array;for(let i=0;i<a.length;i+=3){const t=a[i+1];a[i+1]=a[i+2];a[i+2]=t;}}
  const m=mat(col,op);if(!buckets.has(m))buckets.set(m,[]);buckets.get(m).push(geo);}
const boxGeo=new THREE.BoxGeometry(1,1,1),cylGeo=new THREE.CylinderGeometry(1,1,1,18);
const tmpM=new THREE.Matrix4(),tmpQ=new THREE.Quaternion(),tmpP=new THREE.Vector3(),tmpS=new THREE.Vector3();
/* planner coordinates (mm): x = along body from cab wall, y = across, z = up.  three: X=x, Y=z, Z=y */
function boxAt(base,x0,x1,y0,y1,z0,z1,col,op){
  tmpP.set((x0+x1)/2,(z0+z1)/2,(y0+y1)/2);tmpS.set(Math.max(1,Math.abs(x1-x0)),Math.max(1,Math.abs(z1-z0)),Math.max(1,Math.abs(y1-y0)));
  tmpM.compose(tmpP,tmpQ.identity(),tmpS);if(base)tmpM.premultiply(base);
  put(boxGeo.clone().applyMatrix4(tmpM),col,op);
}
function cylAt(base,cx,cy,rx,ry,z0,z1,col,op){
  tmpP.set(cx,(z0+z1)/2,cy);tmpS.set(Math.max(1,rx),Math.max(1,Math.abs(z1-z0)),Math.max(1,ry));
  tmpM.compose(tmpP,tmpQ.identity(),tmpS);if(base)tmpM.premultiply(base);
  put(cylGeo.clone().applyMatrix4(tmpM),col,op);
}

/* ---------- one planner item, drawn with the planner's own model code ---------- */
function buildItem(it){
  const h=itemH(it),zb=itemZ(it,h);
  const base=new THREE.Matrix4().compose(new THREE.Vector3(it.x,zb,it.y),new THREE.Quaternion().setFromAxisAngle(Y,-it.rot*Math.PI/180),new THREE.Vector3(it.mir?-1:1,1,1));
  const op=(it.k==='door'||it.k==='walk')?0.38:1;
  const B=(x0,x1,y0,y1,z0,z1,col)=>boxAt(base,x0,x1,y0,y1,z0,z1,col,op);
  const Cy=(cx,cy,rx,ry,z0,z1,col)=>cylAt(base,cx,cy,rx,ry,z0,z1,col,op);
  const Tp=(x0,x1,y0,y1,z0,z1,col)=>boxAt(base,x0,x1,y0,y1,z1,z1+3,col,0.35);
  if(it.shape==='door'||it.k==='walk'){Tp(-it.w/2,it.w/2,-it.d/2,it.d/2,0,3,it.c);return;}
  modelFor(it,B,Cy,Tp);
  if(zb>60&&it.l==='floor'&&!it.nc&&!BEDK[it.k]&&it.k!=='platform'&&it.k!=='laptop'&&it.k!=='monitor'){
    const px=it.w/2-30,py=it.d/2-30,pc=Math.min(it.w,it.d)>400?'#a8845c':'#6b4f2a';
    [[-1,-1],[1,-1],[-1,1],[1,1]].forEach(s=>B(s[0]*px-25,s[0]*px+25,s[1]*py-25,s[1]*py+25,-zb,0,pc));
  }
}

/* ---------- body shell: walls with real openings for windows and outside doors ---------- */
function openingsFor(side){
  const L=S.L,W=S.W,out=[];
  S.items.forEach(o=>{
    if(!isDoor(o))return;
    const r=((Math.round(o.rot/90)*90)%360+360)%360,alongX=(r===0||r===180);
    let s=null;
    if(alongX&&Math.abs(o.y)<150)s='left';else if(alongX&&Math.abs(o.y-W)<150)s='right';
    else if(!alongX&&Math.abs(o.x)<150)s='front';else if(!alongX&&Math.abs(o.x-L)<150)s='rear';
    if(s!==side)return;
    const h=itemH(o),z0=Math.max(0,itemZ(o,h)),c=(side==='left'||side==='right')?o.x:o.y;
    out.push([c-o.w/2,c+o.w/2,z0,Math.min(S.H-20,z0+h)]);
  });
  out.sort((a,b)=>a[0]-b[0]);
  const keep=[];let end=-1e9;
  out.forEach(o=>{if(o[0]>end+20){keep.push(o);end=o[1];}});
  return keep;
}
function wallMesh(u0,u1,hgt,holes,col){
  const sh=new THREE.Shape();sh.moveTo(u0,0);sh.lineTo(u1,0);sh.lineTo(u1,hgt);sh.lineTo(u0,hgt);sh.lineTo(u0,0);
  holes.forEach(o=>{
    const a=Math.max(u0+30,o[0]),b=Math.min(u1-30,o[1]),z0=Math.max(o[2],0)+(o[2]<=0?2:0),z1=Math.min(hgt-30,o[3]);
    if(b-a<50||z1-z0<50)return;
    const p=new THREE.Path();p.moveTo(a,z0<=2?2:z0);p.lineTo(a,z1);p.lineTo(b,z1);p.lineTo(b,z0<=2?2:z0);p.lineTo(a,z0<=2?2:z0);sh.holes.push(p);
  });
  return new THREE.Mesh(new THREE.ExtrudeGeometry(sh,{depth:T,bevelEnabled:false}),mat(col,1));
}

/* ---------- outdoor scene ---------- */
function rng(seed){return ()=>{seed=(seed*16807)%2147483647;return (seed-1)/2147483646;};}
function buildOutdoors(){
  const sky=new THREE.SphereGeometry(600,32,16),col=[],top=new THREE.Color('#5d9be0'),hor=new THREE.Color('#dcebf5'),c=new THREE.Color();
  const pos=sky.attributes.position;
  for(let i=0;i<pos.count;i++){const t=Math.max(0,pos.getY(i)/600);c.copy(hor).lerp(top,Math.pow(t,0.6));col.push(c.r,c.g,c.b);}
  sky.setAttribute('color',new THREE.Float32BufferAttribute(col,3));
  scene.add(new THREE.Mesh(sky,new THREE.MeshBasicMaterial({vertexColors:true,side:THREE.BackSide,fog:false})));
  const ground=new THREE.Mesh(new THREE.CircleGeometry(500,48),new THREE.MeshLambertMaterial({color:'#86a95c'}));
  ground.rotation.x=-Math.PI/2;scene.add(ground);
  const pad=new THREE.Mesh(new THREE.CircleGeometry(9,40),new THREE.MeshLambertMaterial({color:'#c4ab7f'}));
  pad.rotation.x=-Math.PI/2;pad.position.set(S.L/2000,0.01,S.W/2000);pad.scale.set(1.4,1,1);scene.add(pad);
  const r=rng(7),N=70;
  const trunk=new THREE.InstancedMesh(new THREE.CylinderGeometry(0.12,0.18,1,8),new THREE.MeshLambertMaterial({color:'#6b4f2a'}),N);
  const leaf=new THREE.InstancedMesh(new THREE.ConeGeometry(1,1,9),new THREE.MeshLambertMaterial({color:'#3f6f3a'}),N);
  const m=new THREE.Matrix4(),q=new THREE.Quaternion();
  for(let i=0;i<N;i++){
    const a=r()*Math.PI*2,d=16+r()*110,x=S.L/2000+Math.cos(a)*d,z=S.W/2000+Math.sin(a)*d,h=3+r()*5,w=1.2+r()*1.4;
    m.compose(new THREE.Vector3(x,h*0.2,z),q,new THREE.Vector3(1,h*0.4,1));trunk.setMatrixAt(i,m);
    m.compose(new THREE.Vector3(x,h*0.4+h*0.35,z),q,new THREE.Vector3(w,h*0.75,w));leaf.setMatrixAt(i,m);
    leaf.setColorAt(i,new THREE.Color().setHSL(0.27+r()*0.06,0.35,0.26+r()*0.1));
  }
  scene.add(trunk,leaf);
  const hill=new THREE.MeshLambertMaterial({color:'#8ea3b5'});
  for(let i=0;i<14;i++){
    const a=i/14*Math.PI*2+r()*0.3,d=280+r()*60,hh=40+r()*70,ww=60+r()*60;
    const mt=new THREE.Mesh(new THREE.ConeGeometry(ww,hh,7),hill);mt.position.set(Math.cos(a)*d,hh/2-2,Math.sin(a)*d);scene.add(mt);
  }
}

/* ---------- the camper: body, cab, wheels, items ---------- */
const body=new THREE.Group();body.scale.setScalar(0.001);body.position.y=FLOOR/1000;scene.add(body);
const shell=new THREE.Group();body.add(shell);
function buildCamper(){
  const L=S.L,W=S.W,H=S.H,hasOver=S.items.some(i=>i.l==='over');
  /* floor planks and floor slab */
  boxAt(null,-T,L+T,-T,W+T,-120,0,'#8d8f91',1);
  for(let y=0,i=0;y<W;y+=300,i++)boxAt(null,0,L,y,Math.min(W,y+300),0,2,i%2?'#c9b48b':'#d4c19a',1);
  /* walls */
  /* body walls: inner skin in the chosen wall colour, outer skin stays white */
  const IN=S.wallc||'#efece4',OUT='#f2efe7',SK=12;
  const both=(u0,u1,hgt,side,place)=>{
    const inner=wallMesh(u0,u1,hgt,openingsFor(side),IN),outer=wallMesh(u0,u1,hgt,openingsFor(side),OUT);
    inner.scale.z=SK/T;outer.scale.z=(T-SK)/T;place(inner,outer);shell.add(inner,outer);
  };
  /* left wall: inner at z -SK..0, outer -T..-SK.  right: inner W..W+SK, outer W+SK..W+T */
  both(-T,L+T,H,'left',(i,o)=>{i.position.z=-SK;o.position.z=-T;});
  both(-T,L+T,H,'right',(i,o)=>{i.position.z=W;o.position.z=W+SK;});
  const fh=hasOver?CABH:H;
  /* end walls are turned so their depth runs toward -x */
  both(0,W,fh,'front',(i,o)=>{i.rotation.y=o.rotation.y=-Math.PI/2;o.position.x=-SK;});
  both(0,W,H,'rear',(i,o)=>{i.rotation.y=o.rotation.y=-Math.PI/2;i.position.x=L+SK;o.position.x=L+T;});
  const roof=new THREE.Mesh(boxGeo,mat('#e9e6de',1));roof.scale.set(L+2*T,T,W+2*T);roof.position.set(L/2,H+T/2,W/2);shell.add(roof);
  if(hasOver){
    const px=-1150,sb=(x0,x1,y0,y1,z0,z1)=>{const b=new THREE.Mesh(boxGeo,mat('#e9e6de',1));b.scale.set(x1-x0,z1-z0,y1-y0);b.position.set((x0+x1)/2,(z0+z1)/2,(y0+y1)/2);shell.add(b);};
    sb(px,0,-T,W+T,H,H+T);sb(px,0,-T,W+T,CABH-T,CABH);sb(px,0,-T,0,CABH,H);sb(px,0,W,W+T,CABH,H);sb(px-T,px,-T,W+T,CABH-T,H+T);
  }
  /* cab, chassis and wheels (cab sits lower than the body floor) */
  const cy0=(W-CABW)/2,cy1=cy0+CABW,drop=-FLOOR+380;
  boxAt(null,-CAB,0,cy0,cy1,drop,800,'#9aa5ad',1);
  boxAt(null,-CAB+250,-120,cy0+60,cy1-60,800,CABH,'#8d98a1',1);
  boxAt(null,-CAB+420,-300,cy0+54,cy0+60,900,CABH-90,'#1e293b',1);boxAt(null,-CAB+420,-300,cy1-60,cy1-54,900,CABH-90,'#1e293b',1);
  boxAt(null,-CAB+244,-CAB+250,cy0+150,cy1-150,900,CABH-90,'#1e293b',1);
  [W/2-375,W/2+375].forEach(y=>boxAt(null,-CAB,L,y-40,y+40,-260,-120,'#2f3438',1));
  /* same wheel layout as the planner: front axle under the cab, rear one wheelbase behind, single or dual rear */
  const TW=215,TR=360,wz=-FLOOR+TR,fx=-CAB/2,rx=fx+(S.wb||3400),wheels=[];
  [-1,1].forEach(s=>{
    wheels.push([fx,W/2+s*832]);
    if(S.rw==='single')wheels.push([rx,W/2+s*780]);
    else{wheels.push([rx,W/2+s*(780-TW/2-8)]);wheels.push([rx,W/2+s*(780+TW/2+8)]);}
  });
  [fx,rx].forEach(ax=>boxAt(null,ax-40,ax+40,W/2-820,W/2+820,wz-40,wz+40,'#374151',1));
  wheels.forEach(w=>{
    tmpM.compose(tmpP.set(w[0],wz,w[1]),tmpQ.setFromAxisAngle(new THREE.Vector3(1,0,0),Math.PI/2),tmpS.set(TR,TW,TR));
    put(cylGeo.clone().applyMatrix4(tmpM),'#1f2326',1);
    tmpM.compose(tmpP.set(w[0],wz,w[1]),tmpQ,tmpS.set(170,TW+10,170));
    put(cylGeo.clone().applyMatrix4(tmpM),'#9ca3af',1);
  });
  /* items */
  S.items.forEach(it=>{try{buildItem(it);}catch(e){console.warn('item',it.k,e);}});
  buckets.forEach((geos,material)=>{
    for(let i=0;i<geos.length;i+=4000){
      const mesh=new THREE.Mesh(mergeGeometries(geos.slice(i,i+4000),false),material);
      body.add(mesh);
    }
  });
}

/* ---------- moving around ---------- */
let inVR=false,placeIn=0,snapReady=true,prevA=false,prevB=false,inside=true,last=performance.now();
const controls=new OrbitControls(camera,renderer.domElement);
function deskView(){
  rig.position.set(0,0,0);rig.rotation.set(0,0,0);
  camera.position.set(S.L/1000+4.5,3.6,S.W/1000+5);
  controls.target.set(S.L/2000,1.6,S.W/2000);controls.update();
}
function headLocal(){return camera.position.clone();}
function placeHead(x,z,yaw){
  rig.rotation.set(0,yaw,0);rig.updateMatrixWorld(true);
  const off=headLocal();off.y=0;off.applyQuaternion(rig.quaternion);
  rig.position.x=x-off.x;rig.position.z=z-off.z;
}
function goInside(){inside=true;placeHead((S.L-600)/1000,S.W/2000,Math.PI/2);}
function goOutside(){
  inside=false;const x=S.L/1000+3.2,z=S.W/1000+2.6,dx=S.L/2000-x,dz=S.W/2000-z;
  placeHead(x,z,Math.atan2(-dx,-dz));
}
renderer.xr.addEventListener('sessionstart',()=>{inVR=true;controls.enabled=false;placeIn=3;});
renderer.xr.addEventListener('sessionend',()=>{inVR=false;controls.enabled=true;deskView();});
const factory=new XRControllerModelFactory();
for(let i=0;i<2;i++){const g=renderer.xr.getControllerGrip(i);g.add(factory.createControllerModel(g));rig.add(g);}

function vrInput(dt){
  const ses=renderer.xr.getSession();if(!ses)return;
  for(const src of ses.inputSources){
    const gp=src.gamepad;if(!gp)continue;
    const ax=gp.axes.length>=4?[gp.axes[2],gp.axes[3]]:[gp.axes[0]||0,gp.axes[1]||0];
    if(src.handedness==='left'){
      if(Math.hypot(ax[0],ax[1])>0.15){
        const q=new THREE.Quaternion();camera.getWorldQuaternion(q);
        const f=new THREE.Vector3(0,0,-1).applyQuaternion(q);f.y=0;f.normalize();
        const rt=new THREE.Vector3(-f.z,0,f.x),sp=1.6*dt;
        rig.position.addScaledVector(f,-ax[1]*sp).addScaledVector(rt,ax[0]*sp);
      }
    }else if(src.handedness==='right'){
      if(Math.abs(ax[0])>0.7&&snapReady){
        snapReady=false;
        const p=rig.localToWorld(headLocal()),ang=-Math.sign(ax[0])*Math.PI/6;
        p.y=rig.position.y;
        const off=rig.position.clone().sub(p).applyAxisAngle(Y,ang);
        rig.position.copy(p).add(off);rig.rotation.y+=ang;
      }else if(Math.abs(ax[0])<0.3)snapReady=true;
      const a=!!(gp.buttons[4]&&gp.buttons[4].pressed),b=!!(gp.buttons[5]&&gp.buttons[5].pressed);
      if(a&&!prevA){if(inside)goOutside();else goInside();}
      if(b&&!prevB)shell.visible=!shell.visible;
      prevA=a;prevB=b;
    }
  }
  /* stand on the camper floor when inside the body, on the ground outside */
  const hp=rig.localToWorld(headLocal());
  const onBody=hp.x>0&&hp.x<S.L/1000&&hp.z>0&&hp.z<S.W/1000;
  const target=onBody?FLOOR/1000:0;
  rig.position.y+=(target-rig.position.y)*Math.min(1,dt*10);
}

renderer.setAnimationLoop(()=>{
  const now=performance.now(),dt=Math.min(0.1,(now-last)/1000);last=now;
  if(inVR){
    if(placeIn>0&&--placeIn===0){rig.position.y=FLOOR/1000;goInside();}
    vrInput(dt);
  }else controls.update();
  renderer.render(scene,camera);
});
addEventListener('resize',()=>{camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();renderer.setSize(innerWidth,innerHeight);});

/* ---------- start ---------- */
(async()=>{
  let data=null;
  try{data=await decode();}catch(e){msg.textContent='This link is damaged. Make a new one with the VR button in the planner.';}
  if(data){
    const c=clean(data);S.L=c.L;S.W=c.W;S.H=c.H;S.wb=c.wb;S.rw=c.rw;S.timber=c.timber;S.wallc=c.wallc;S.items=c.items;
    msg.textContent='Layout loaded: '+(S.L/1000).toFixed(1)+' × '+(S.W/1000).toFixed(1)+' m body, '+S.items.length+' items.';
  }else if(!msg.textContent.startsWith('This link')){
    msg.textContent='No layout in this link, so the body is empty. In the planner, press 🥽 View in VR to make a link with your layout.';
  }
  buildOutdoors();buildCamper();deskView();
})();
