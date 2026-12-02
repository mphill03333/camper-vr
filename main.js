/* Camper VR viewer: reads a layout from the link (#v1:...), builds it with the planner's own
   item models (models.js), places it in a realistic outdoor scene, and lets a Quest walk or teleport around it. */
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {XRControllerModelFactory} from 'three/addons/webxr/XRControllerModelFactory.js';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
import {Sky} from 'three/addons/objects/Sky.js';

const msg=document.getElementById('msg');
const FLOOR=1000;   /* camper floor height above the ground, mm */
const T=40;         /* body wall thickness, mm */
const Y=new THREE.Vector3(0,1,0);

/* quality: High for Quest Link / PC, Light for the Quest browser alone */
const QKEY='camperVRquality';
const Q=localStorage.getItem(QKEY)||(/OculusBrowser/i.test(navigator.userAgent)?'light':'high');
const HIGH=Q==='high',SAFE=Q==='safe';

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
/* make the GL context VR-ready from the start (no GPU switch when VR starts, which can freeze Chrome on Link) */
window.addEventListener('error',e=>{msg.textContent='Error: '+e.message;});
window.addEventListener('unhandledrejection',e=>{msg.textContent='Error: '+(e.reason&&e.reason.message||e.reason);});
const cvs=document.createElement('canvas');
const ctxAttr={antialias:!SAFE,xrCompatible:true,powerPreference:'high-performance',alpha:false,depth:true,stencil:false};
const glc=cvs.getContext('webgl2',ctxAttr);
const renderer=new THREE.WebGLRenderer({canvas:cvs,context:glc});
renderer.setPixelRatio(Math.min(HIGH?2:1.25,window.devicePixelRatio));
renderer.setSize(innerWidth,innerHeight);
renderer.toneMapping=THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure=0.6;
renderer.shadowMap.enabled=!SAFE;
renderer.shadowMap.type=THREE.PCFShadowMap;
renderer.xr.enabled=true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.setFramebufferScaleFactor(1);
renderer.xr.setFoveation(HIGH?0.5:1);
document.body.appendChild(renderer.domElement);
/* own Enter VR button: asks only for what we use (no 'layers' or 'hand-tracking'), like the WebXR test page */
const vrBtn=document.createElement('button');vrBtn.id='vrBtn';vrBtn.textContent='Checking VR…';vrBtn.disabled=true;document.body.appendChild(vrBtn);
let curSes=null;
if(navigator.xr)navigator.xr.isSessionSupported('immersive-vr').then(ok=>{vrBtn.textContent=ok?'ENTER VR':'VR NOT SUPPORTED';vrBtn.disabled=!ok;}).catch(()=>{vrBtn.textContent='VR NOT SUPPORTED';});
else vrBtn.textContent='VR NOT SUPPORTED';
vrBtn.addEventListener('click',async()=>{
  if(curSes){curSes.end();return;}
  try{
    vrBtn.textContent='Starting…';vrBtn.disabled=true;
    const ses=await navigator.xr.requestSession('immersive-vr',{optionalFeatures:['local-floor','bounded-floor']});
    curSes=ses;ses.addEventListener('end',()=>{curSes=null;vrBtn.textContent='ENTER VR';vrBtn.disabled=false;});
    await renderer.xr.setSession(ses);vrBtn.textContent='EXIT VR';vrBtn.disabled=false;
  }catch(e){vrBtn.textContent='ENTER VR';vrBtn.disabled=false;msg.textContent='VR start failed: '+e.message;}
});
const ANISO=renderer.capabilities.getMaxAnisotropy();

const scene=new THREE.Scene();
scene.fog=new THREE.Fog('#c6d6e4',140,700);
const camera=new THREE.PerspectiveCamera(70,innerWidth/innerHeight,0.03,2000);
const rig=new THREE.Group();rig.add(camera);scene.add(rig);
const hemi=new THREE.HemisphereLight('#dbe9ff','#5b6b3a',0.35);scene.add(hemi);
const sun=new THREE.DirectionalLight('#fff1d6',3.2);
sun.castShadow=true;sun.shadow.mapSize.set(HIGH?2048:1024,HIGH?2048:1024);
{const c=sun.shadow.camera;c.left=-16;c.right=16;c.top=16;c.bottom=-16;c.near=1;c.far=140;}
sun.shadow.bias=-0.0004;sun.shadow.normalBias=0.02;
scene.add(sun,sun.target);

/* ---------- small noise helpers (used for textures and terrain) ---------- */
function rng(seed){return ()=>{seed=(seed*16807)%2147483647;return (seed-1)/2147483646;};}
function hash(x,y){let h=(Math.imul(x,374761393)+Math.imul(y,668265263))|0;h=Math.imul(h^(h>>>13),1274126177);return ((h^(h>>>16))>>>0)/4294967296;}
function vnoise(x,y){
  const xi=Math.floor(x),yi=Math.floor(y),xf=x-xi,yf=y-yi,u=xf*xf*(3-2*xf),v=yf*yf*(3-2*yf);
  const a=hash(xi,yi),b=hash(xi+1,yi),c=hash(xi,yi+1),d=hash(xi+1,yi+1);
  return a+(b-a)*u+(c-a)*v+(a-b-c+d)*u*v;
}
function fbm(x,y){let s=0,a=0.5,f=1;for(let i=0;i<4;i++){s+=a*vnoise(x*f,y*f);f*=2.03;a*=0.5;}return s/0.9375;}
const sstep=(a,b,x)=>{const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t);};

/* ---------- procedural textures (drawn once on canvases, so nothing extra to download) ---------- */
function canvasTex(size,draw,srgb){
  const c=document.createElement('canvas');c.width=c.height=size;draw(c.getContext('2d'),size);
  const t=new THREE.CanvasTexture(c);t.wrapS=t.wrapT=THREE.RepeatWrapping;t.anisotropy=ANISO;
  if(srgb!==false)t.colorSpace=THREE.SRGBColorSpace;return t;
}
function noisePix(g,s,base,amt,seed){
  const im=g.getImageData(0,0,s,s),d=im.data,r=rng(seed);
  for(let i=0;i<d.length;i+=4){const n=(r()-0.5)*amt;d[i]=Math.max(0,Math.min(255,d[i]+n));d[i+1]=Math.max(0,Math.min(255,d[i+1]+n));d[i+2]=Math.max(0,Math.min(255,d[i+2]+n));}
  g.putImageData(im,0,0);
}
function grain(g,s,seed,planks){
  g.fillStyle='#f5f5f5';g.fillRect(0,0,s,s);
  const r=rng(seed);
  for(let i=0;i<170;i++){
    const y0=r()*s,a=0.03+r()*0.1,amp=1.5+r()*6,fr=(1+Math.floor(r()*3))*2*Math.PI/s,ph=r()*6.3;
    g.strokeStyle='rgba(80,50,20,'+a.toFixed(3)+')';g.lineWidth=0.5+r()*2.4;
    [-s,0,s].forEach(off=>{g.beginPath();for(let x=0;x<=s;x+=8){const y=y0+off+Math.sin(x*fr+ph)*amp;if(x)g.lineTo(x,y);else g.moveTo(x,y);}g.stroke();});
  }
  for(let k=0;k<3;k++){
    const kx=s*0.15+r()*s*0.7,ky=s*0.15+r()*s*0.7;
    for(let j=6;j>0;j--){g.strokeStyle='rgba(70,40,15,'+(0.05+0.03*j/6).toFixed(3)+')';g.lineWidth=1.5;g.beginPath();g.ellipse(kx,ky,j*7,j*2.6,0,0,Math.PI*2);g.stroke();}
    g.fillStyle='rgba(60,35,12,.35)';g.beginPath();g.ellipse(kx,ky,6,2.5,0,0,Math.PI*2);g.fill();
  }
  if(planks){
    const n=7,ph=s/n;
    for(let i=0;i<n;i++){
      g.fillStyle='rgba(0,0,0,'+(0.03+r()*0.06).toFixed(3)+')';g.fillRect(0,i*ph,s,ph);
      g.fillStyle='rgba(40,25,10,.45)';g.fillRect(0,i*ph,s,2);
      const jx=(i*0.37%1)*s;g.fillRect(jx,i*ph,2,ph);
    }
  }
  noisePix(g,s,0,10,seed+1);
}
const TEXDEF={
  wood:g=>grain(g,512,11,false),
  plank:g=>grain(g,1024,23,true),
  fabric:(g,s)=>{g.fillStyle='#eeeeee';g.fillRect(0,0,s,s);noisePix(g,s,0,26,5);
    for(let y=0;y<s;y+=3){g.fillStyle='rgba(0,0,0,.07)';g.fillRect(0,y,s,1);}
    for(let x=0;x<s;x+=3){g.fillStyle='rgba(255,255,255,.06)';g.fillRect(x,0,1,s);}},
  paint:(g,s)=>{g.fillStyle='#f6f6f6';g.fillRect(0,0,s,s);noisePix(g,s,0,7,9);},
  metal:(g,s)=>{g.fillStyle='#e6e6e6';g.fillRect(0,0,s,s);const r=rng(3);
    for(let i=0;i<900;i++){const y=r()*s;g.fillStyle=(r()<0.5?'rgba(255,255,255,':'rgba(0,0,0,')+(0.03+r()*0.05).toFixed(3)+')';g.fillRect(0,y,s,0.6+r());}},
};
const TEX={};
function texFor(kind){
  if(!TEX[kind]){
    const size=kind==='plank'?1024:512;
    const map=canvasTex(size,TEXDEF[kind]);
    const bump=new THREE.CanvasTexture(map.image);bump.wrapS=bump.wrapT=THREE.RepeatWrapping;bump.anisotropy=ANISO;
    TEX[kind]={map,bump};
  }
  return TEX[kind];
}

/* ---------- materials and merged geometry buckets (few draw calls = smooth frame rate) ---------- */
const mats=new Map(),allMats=[];
let into='body';const buckets={body:new Map(),shell:new Map()};
const GLASS=/^#(bfe3f5)$/i,GLOW=/^#(fde047|fef08a)$/i;
const FABRIC=new Set(['#3a6845','#44774f','#2b4d31','#7c8b5c','#5f8f69','#f8fafc','#fafcfc','#f6f7f8','#fafafa']);
const METAL=new Set(['#cfd6dc','#9ca3af','#94a3b8','#64748b','#475569','#6b7280','#4b5563','#d4d8dc','#cbd5e1','#d1d5db']);
function kindOf(col){
  const k=String(col).toLowerCase();
  if(TIMBER[k])return 'wood';
  if(FABRIC.has(k))return 'fabric';
  if(METAL.has(k))return 'metal';
  const c=rgbOf(k);return (0.3*c[0]+0.59*c[1]+0.11*c[2])/255<0.22?'dark':'paint';
}
/* [roughness, metalness, texture, bump strength] */
const LOOK={wood:[0.55,0,'wood',0.6],plank:[0.5,0,'plank',0.9],fabric:[0.95,0,'fabric',0.8],metal:[0.32,0.75,'metal',0.15],
  dark:[0.42,0,'paint',0.2],paint:[0.6,0,'paint',0.25],wall:[0.85,0,'paint',0.4],rubber:[0.9,0,null,0]};
function mat(col,op,kind){
  op=op===undefined?1:op;kind=kind||kindOf(col);
  const key=col+'|'+op+'|'+kind;
  if(mats.has(key))return mats.get(key);
  const glass=GLASS.test(col),glow=GLOW.test(col),o=glass?Math.min(op,0.3):op,L=LOOK[kind]||LOOK.paint;
  const p={color:new THREE.Color(timberize(col)),transparent:o<1,opacity:o,depthWrite:o>=1,roughness:L[0],metalness:L[1]};
  if(L[2]&&!glass){const t=texFor(L[2]);p.map=t.map;p.bumpMap=t.bump;p.bumpScale=L[3];}
  if(glass){p.roughness=0.05;p.metalness=0;}
  if(glow){p.emissive=new THREE.Color(col);p.emissiveIntensity=2;}
  const m=new THREE.MeshStandardMaterial(p);m.userData.glow=glow;
  mats.set(key,m);allMats.push(m);return m;
}
/* texture coordinates from position (1 tile = 1 m), picked per face direction, so grain lines up across parts */
function worldUV(geo){
  const p=geo.attributes.position,n=geo.attributes.normal,uv=new Float32Array(p.count*2);
  for(let i=0;i<p.count;i++){
    const ax=Math.abs(n.getX(i)),ay=Math.abs(n.getY(i)),az=Math.abs(n.getZ(i));let u,v;
    if(ax>=ay&&ax>=az){u=p.getZ(i);v=p.getY(i);}else if(ay>=az){u=p.getX(i);v=p.getZ(i);}else{u=p.getX(i);v=p.getY(i);}
    uv[2*i]=u/1000;uv[2*i+1]=v/1000;
  }
  geo.setAttribute('uv',new THREE.BufferAttribute(uv,2));
}
function put(geo,col,op,kind){
  /* a mirrored item turns its triangles inside out: swap the winding back */
  if(tmpM.determinant()<0&&geo.index){const a=geo.index.array;for(let i=0;i<a.length;i+=3){const t=a[i+1];a[i+1]=a[i+2];a[i+2]=t;}}
  worldUV(geo);
  const m=mat(col,op,kind),b=buckets[into];if(!b.has(m))b.set(m,[]);b.get(m).push(geo);
}
const boxGeo=new THREE.BoxGeometry(1,1,1),cylGeo=new THREE.CylinderGeometry(1,1,1,24);
const tmpM=new THREE.Matrix4(),tmpQ=new THREE.Quaternion(),tmpP=new THREE.Vector3(),tmpS=new THREE.Vector3();
/* planner coordinates (mm): x = along body from cab wall, y = across, z = up.  three: X=x, Y=z, Z=y */
function boxAt(base,x0,x1,y0,y1,z0,z1,col,op,kind){
  tmpP.set((x0+x1)/2,(z0+z1)/2,(y0+y1)/2);tmpS.set(Math.max(1,Math.abs(x1-x0)),Math.max(1,Math.abs(z1-z0)),Math.max(1,Math.abs(y1-y0)));
  tmpM.compose(tmpP,tmpQ.identity(),tmpS);if(base)tmpM.premultiply(base);
  put(boxGeo.clone().applyMatrix4(tmpM),col,op,kind);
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
  const geo=new THREE.ExtrudeGeometry(sh,{depth:T,bevelEnabled:false});worldUV(geo);
  const m=new THREE.Mesh(geo,mat(col,1,'wall'));m.castShadow=m.receiveShadow=true;return m;
}

/* ---------- outdoor scene: sky, terrain, trees, rocks, grass, campfire ---------- */
let CX=2.1,CZ=1.05;  /* camper centre on the ground, metres (set when the layout loads) */
function hgt(x,z){
  const d=Math.hypot(x-CX,z-CZ);
  return sstep(16,70,d)*(fbm(x*0.008+3,z*0.008+7)*32+fbm(x*0.05,z*0.05)*2.5)
        +sstep(5,14,d)*(fbm(x*0.45,z*0.45)-0.5)*0.18
        +sstep(300,480,d)*80;
}
const sky=new Sky();sky.scale.setScalar(1500);scene.add(sky);
const su=sky.material.uniforms;
su.turbidity.value=3.5;su.rayleigh.value=1.3;su.mieCoefficient.value=0.004;su.mieDirectionalG.value=0.85;
const sunDir=new THREE.Vector3().setFromSphericalCoords(1,THREE.MathUtils.degToRad(90-38),THREE.MathUtils.degToRad(145));
const moonDir=new THREE.Vector3().setFromSphericalCoords(1,THREE.MathUtils.degToRad(90-50),THREE.MathUtils.degToRad(-60));
su.sunPosition.value.copy(sunDir);
let dayEnv=null,stars=null,fireLight=null,emberMat=null;
function buildEnv(){
  const pm=new THREE.PMREMGenerator(renderer),env=new THREE.Scene(),s2=new Sky();
  s2.scale.setScalar(1500);Object.keys(su).forEach(k=>{s2.material.uniforms[k].value=su[k].value;});
  const gd=new THREE.Mesh(new THREE.CircleGeometry(1200,32).rotateX(-Math.PI/2),new THREE.MeshBasicMaterial({color:'#3f4c2c'}));gd.position.y=-2;
  env.add(s2,gd);dayEnv=pm.fromScene(env,0,0.1,3000).texture;pm.dispose();
}
function buildOutdoors(){
  const r=rng(7);
  /* terrain */
  const seg=HIGH?240:120,tg=new THREE.PlaneGeometry(1000,1000,seg,seg).rotateX(-Math.PI/2);tg.translate(CX,0,CZ);
  const p=tg.attributes.position,cols=[],c=new THREE.Color(),lush=new THREE.Color(0.86,1,0.8),dry=new THREE.Color(1,0.93,0.66),rock=new THREE.Color(0.78,0.78,0.74);
  for(let i=0;i<p.count;i++){
    const x=p.getX(i),z=p.getZ(i),y=hgt(x,z);p.setY(i,y);
    c.copy(lush).lerp(dry,sstep(0.35,0.7,fbm(x*0.02,z*0.02))).lerp(rock,sstep(28,50,y));cols.push(c.r,c.g,c.b);
  }
  tg.setAttribute('color',new THREE.Float32BufferAttribute(cols,3));tg.computeVertexNormals();
  const uv=tg.attributes.uv;for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i)*250,uv.getY(i)*250);
  const grassTex=canvasTex(512,(g,s)=>{
    const rr=rng(17),im=g.createImageData(s,s),d=im.data;
    for(let i=0;i<d.length;i+=4){const v=rr();d[i]=70+v*40;d[i+1]=105+v*55;d[i+2]=40+v*25;d[i+3]=255;}
    g.putImageData(im,0,0);
    for(let i=0;i<5000;i++){const x=rr()*s,y=rr()*s,l=4+rr()*10,a=(rr()-0.5)*0.8,t=rr();
      g.strokeStyle=t<0.15?'rgba(190,170,100,.55)':t<0.6?'rgba(60,100,30,.55)':'rgba(120,160,60,.5)';g.lineWidth=1;
      [[0,0],[-s,0],[0,-s],[s,0],[0,s]].forEach(o=>{g.beginPath();g.moveTo(x+o[0],y+o[1]);g.lineTo(x+o[0]+Math.sin(a)*l,y+o[1]-Math.cos(a)*l);g.stroke();});}
  });
  const gm=new THREE.MeshStandardMaterial({map:grassTex,vertexColors:true,roughness:0.95});allMats.push(gm);
  const ground=new THREE.Mesh(tg,gm);ground.receiveShadow=true;scene.add(ground);
  /* dirt pad under the camper */
  const dirt=canvasTex(512,(g,s)=>{
    const rr=rng(29),im=g.createImageData(s,s),d=im.data;
    for(let i=0;i<d.length;i+=4){const v=rr()*0.5+0.5*vnoise((i/4%s)/18,Math.floor(i/4/s)/18);d[i]=120+v*60;d[i+1]=95+v*50;d[i+2]=65+v*40;d[i+3]=255;}
    g.putImageData(im,0,0);
    for(let i=0;i<500;i++){g.fillStyle='rgba('+(rr()<0.5?'90,80,70':'200,190,175')+',.7)';g.beginPath();g.arc(rr()*s,rr()*s,0.8+rr()*2.5,0,7);g.fill();}
    g.globalCompositeOperation='destination-in';
    const gr=g.createRadialGradient(s/2,s/2,s*0.25,s/2,s/2,s/2);gr.addColorStop(0,'rgba(0,0,0,1)');gr.addColorStop(1,'rgba(0,0,0,0)');
    g.fillStyle=gr;g.fillRect(0,0,s,s);
  });
  dirt.wrapS=dirt.wrapT=THREE.ClampToEdgeWrapping;
  const pm=new THREE.MeshStandardMaterial({map:dirt,transparent:true,depthWrite:false,roughness:1,polygonOffset:true,polygonOffsetFactor:-2});allMats.push(pm);
  const pad=new THREE.Mesh(new THREE.CircleGeometry(9,48).rotateX(-Math.PI/2),pm);
  pad.position.set(CX,0.02,CZ);pad.scale.set(1.5,1,1);pad.receiveShadow=true;scene.add(pad);

  /* campfire behind the camper, with two log seats */
  const FX=S.L/1000+4.2,FZ=CZ,near=(x,z,rad)=>Math.hypot(x-FX,z-FZ)<rad||(x>-4&&x<S.L/1000+1.5&&z>-1.5&&z<S.W/1000+1.5);
  const stoneM=new THREE.MeshStandardMaterial({color:'#8a8780',roughness:0.9,flatShading:true});allMats.push(stoneM);
  for(let i=0;i<11;i++){const a=i/11*Math.PI*2,s=new THREE.Mesh(new THREE.DodecahedronGeometry(0.16,0),stoneM);
    s.position.set(FX+Math.cos(a)*0.55,0.07,FZ+Math.sin(a)*0.55);s.rotation.set(r()*3,r()*3,r()*3);s.scale.set(1,0.7,1);s.castShadow=true;scene.add(s);}
  const logM=new THREE.MeshStandardMaterial({color:'#6b4a2f',roughness:0.9,map:texFor('wood').map});allMats.push(logM);
  for(let i=0;i<4;i++){const l=new THREE.Mesh(new THREE.CylinderGeometry(0.06,0.07,0.8,10),logM);
    l.position.set(FX,0.2,FZ);l.rotation.set(0.9,i*Math.PI/2+0.3,0);l.castShadow=true;scene.add(l);}
  emberMat=new THREE.MeshStandardMaterial({color:'#331a0a',emissive:'#ff6a1a',emissiveIntensity:0.2,roughness:1});allMats.push(emberMat);
  const em=new THREE.Mesh(new THREE.ConeGeometry(0.28,0.25,9),emberMat);em.position.set(FX,0.1,FZ);scene.add(em);
  [[-1.6,0.3],[1.6,-0.2]].forEach(o=>{const s=new THREE.Mesh(new THREE.CylinderGeometry(0.2,0.22,1.4,14),logM);
    s.rotation.set(0,0,Math.PI/2);s.rotation.y=o[1];s.position.set(FX+o[0]*0.2,0.2,FZ+o[0]);s.castShadow=s.receiveShadow=true;scene.add(s);});
  fireLight=new THREE.PointLight('#ff8a3d',0,14,2);fireLight.position.set(FX,0.55,FZ);fireLight.userData.I=9;scene.add(fireLight);

  /* trees: gum trees (pale trunk, clumpy canopy) and pines, in patches */
  const N=SAFE?30:HIGH?220:90,gum=[],pine=[];
  for(let t=0;t<N*6&&gum.length+pine.length<N;t++){
    const a=r()*Math.PI*2,d=15+Math.pow(r(),0.8)*330,x=CX+Math.cos(a)*d,z=CZ+Math.sin(a)*d;
    if(fbm(x*0.015,z*0.015)<0.48&&r()>0.18)continue;
    if(near(x,z,6))continue;
    (r()<0.62?gum:pine).push([x,hgt(x,z)-0.2,z,r()]);
  }
  const m=new THREE.Matrix4(),q=new THREE.Quaternion(),e=new THREE.Euler();
  const jitter=(geo,amt,seed)=>{const pp=geo.attributes.position;for(let i=0;i<pp.count;i++){const k=Math.round(pp.getX(i)*97)*7+Math.round(pp.getY(i)*89)*13+Math.round(pp.getZ(i)*83)+seed,f=1+(hash(k,seed)-0.5)*amt;pp.setXYZ(i,pp.getX(i)*f,pp.getY(i)*f,pp.getZ(i)*f);}geo.computeVertexNormals();return geo;};
  const barkM=new THREE.MeshStandardMaterial({color:'#d8ccb8',roughness:0.85,map:texFor('wood').map});allMats.push(barkM);
  const leafM=new THREE.MeshStandardMaterial({color:'#ffffff',roughness:0.9,flatShading:true});allMats.push(leafM);
  const gT=new THREE.InstancedMesh(new THREE.CylinderGeometry(0.12,0.3,1,8).translate(0,0.5,0),barkM,gum.length);
  const gC=new THREE.InstancedMesh(jitter(new THREE.IcosahedronGeometry(1,1),0.45,3),leafM,gum.length*4);
  gum.forEach((g,i)=>{
    const h=7+g[3]*9;q.setFromEuler(e.set((g[3]-0.5)*0.15,g[3]*6,(g[3]-0.5)*0.15));
    m.compose(tmpP.set(g[0],g[1],g[2]),q,tmpS.set(1+g[3]*0.4,h,1+g[3]*0.4));gT.setMatrixAt(i,m);
    for(let j=0;j<4;j++){const rr=hash(i,j),ang=j*1.7+rr*2,off=j?1.2+rr*1.2:0,sz=(j?1.5:2.2)+rr*1.3;
      q.setFromEuler(e.set(rr*3,rr*5,0));
      m.compose(tmpP.set(g[0]+Math.cos(ang)*off,g[1]+h*(0.82+rr*0.15)+(j?-0.6:0.4),g[2]+Math.sin(ang)*off),q,tmpS.set(sz,sz*0.62,sz));
      gC.setMatrixAt(i*4+j,m);gC.setColorAt(i*4+j,new THREE.Color().setHSL(0.24+rr*0.06,0.28+rr*0.12,0.24+rr*0.08));}
  });
  const pineBark=new THREE.MeshStandardMaterial({color:'#5a4030',roughness:0.9});allMats.push(pineBark);
  const pT=new THREE.InstancedMesh(new THREE.CylinderGeometry(0.1,0.2,1,7).translate(0,0.5,0),pineBark,pine.length);
  const pC=new THREE.InstancedMesh(jitter(new THREE.ConeGeometry(1,1,9,2),0.18,5),leafM,pine.length*3);
  pine.forEach((g,i)=>{
    const h=6+g[3]*8,w=1.6+g[3]*1.2;
    m.compose(tmpP.set(g[0],g[1],g[2]),q.identity(),tmpS.set(1,h*0.5,1));pT.setMatrixAt(i,m);
    for(let j=0;j<3;j++){const s=1-j*0.28;q.setFromAxisAngle(Y,hash(i,j)*6);
      m.compose(tmpP.set(g[0],g[1]+h*(0.38+j*0.22),g[2]),q,tmpS.set(w*s,h*0.42*s+0.6,w*s));pC.setMatrixAt(i*3+j,m);
      pC.setColorAt(i*3+j,new THREE.Color().setHSL(0.33+g[3]*0.04,0.35,0.17+g[3]*0.06));}
  });
  [gT,gC,pT,pC].forEach(o=>{o.castShadow=true;o.receiveShadow=true;scene.add(o);});

  /* rocks and boulders */
  const RN=HIGH?220:80,rk=new THREE.InstancedMesh(jitter(new THREE.DodecahedronGeometry(1,1),0.5,9),stoneM,RN);
  for(let i=0;i<RN;i++){
    let x,z;do{const a=r()*Math.PI*2,d=7+Math.pow(r(),1.6)*200;x=CX+Math.cos(a)*d;z=CZ+Math.sin(a)*d;}while(near(x,z,2));
    const s=r()<0.08?1.2+r()*1.6:0.12+r()*0.5;
    q.setFromEuler(e.set(r()*3,r()*3,r()*3));m.compose(tmpP.set(x,hgt(x,z)-s*0.3,z),q,tmpS.set(s,s*(0.55+r()*0.3),s*(0.8+r()*0.4)));
    rk.setMatrixAt(i,m);rk.setColorAt(i,new THREE.Color().setHSL(0.08,0.06,0.42+r()*0.18));
  }
  rk.castShadow=rk.receiveShadow=true;scene.add(rk);

  /* grass tufts close by (high quality only) */
  if(HIGH){
    const blades=[],br=rng(31);
    for(let b=0;b<6;b++){const a=br()*Math.PI*2,lean=0.08+br()*0.1,h=0.22+br()*0.22,w=0.018,cx=Math.cos(a),cz=Math.sin(a);
      blades.push(-w*cz,0,w*cx, w*cz,0,-w*cx, cx*lean,h,cz*lean);}
    const tuft=new THREE.BufferGeometry();tuft.setAttribute('position',new THREE.Float32BufferAttribute(blades,3));tuft.computeVertexNormals();
    const tm=new THREE.MeshStandardMaterial({color:'#ffffff',roughness:0.9,side:THREE.DoubleSide});allMats.push(tm);
    const GN=6000,gi=new THREE.InstancedMesh(tuft,tm,GN);
    for(let i=0;i<GN;i++){
      let x,z;do{const a=r()*Math.PI*2,d=3+Math.pow(r(),1.3)*60;x=CX+Math.cos(a)*d;z=CZ+Math.sin(a)*d;}while(near(x,z,1.3)||(Math.hypot((x-CX)/1.5,z-CZ)<7&&r()<0.85));
      const s=0.6+r()*1.1;q.setFromAxisAngle(Y,r()*6.3);m.compose(tmpP.set(x,hgt(x,z),z),q,tmpS.set(s,s,s));
      gi.setMatrixAt(i,m);gi.setColorAt(i,new THREE.Color().setHSL(0.2+r()*0.08,0.45,0.22+r()*0.14));
    }
    gi.receiveShadow=true;scene.add(gi);
  }

  /* stars for night */
  const sp=[],sr=rng(41);
  for(let i=0;i<2500;i++){const v=new THREE.Vector3(sr()*2-1,sr()*0.95+0.05,sr()*2-1).normalize().multiplyScalar(1200);sp.push(v.x,v.y,v.z);}
  const sg=new THREE.BufferGeometry();sg.setAttribute('position',new THREE.Float32BufferAttribute(sp,3));
  stars=new THREE.Points(sg,new THREE.PointsMaterial({color:'#ffffff',size:1.8,sizeAttenuation:false,fog:false}));stars.visible=false;scene.add(stars);
}

/* ---------- the camper: body, cab, wheels, items, lights ---------- */
const body=new THREE.Group();body.scale.setScalar(0.001);body.position.y=FLOOR/1000;scene.add(body);
const shell=new THREE.Group();body.add(shell);
const roomLights=[];
function flush(){
  [['body',body],['shell',shell]].forEach(([k,grp])=>{
    buckets[k].forEach((geos,material)=>{
      for(let i=0;i<geos.length;i+=4000){
        const mesh=new THREE.Mesh(mergeGeometries(geos.slice(i,i+4000),false),material);
        mesh.castShadow=!material.transparent;mesh.receiveShadow=true;grp.add(mesh);
      }
    });
  });
}
function buildCamper(){
  const L=S.L,W=S.W,H=S.H,hasOver=S.items.some(i=>i.l==='over');
  /* floor slab and timber plank floor */
  boxAt(null,-T,L+T,-T,W+T,-120,0,'#8d8f91',1,'paint');
  boxAt(null,0,L,0,W,0,2,'#d4c19a',1,'plank');
  /* body walls: inner skin in the chosen wall colour, outer skin stays white */
  const IN=S.wallc||'#efece4',OUT='#f2efe7',SK=12;
  const both=(u0,u1,hgt_,side,place)=>{
    const inner=wallMesh(u0,u1,hgt_,openingsFor(side),IN),outer=wallMesh(u0,u1,hgt_,openingsFor(side),OUT);
    inner.scale.z=SK/T;outer.scale.z=(T-SK)/T;place(inner,outer);shell.add(inner,outer);
  };
  both(-T,L+T,H,'left',(i,o)=>{i.position.z=-SK;o.position.z=-T;});
  both(-T,L+T,H,'right',(i,o)=>{i.position.z=W;o.position.z=W+SK;});
  const fh=hasOver?CABH:H;
  both(0,W,fh,'front',(i,o)=>{i.rotation.y=o.rotation.y=-Math.PI/2;o.position.x=-SK;});
  both(0,W,H,'rear',(i,o)=>{i.rotation.y=o.rotation.y=-Math.PI/2;i.position.x=L+SK;o.position.x=L+T;});
  into='shell';
  boxAt(null,-T,L+T,-T,W+T,H,H+T,'#e9e6de',1,'wall');
  if(hasOver){
    const px=-1150,sb=(x0,x1,y0,y1,z0,z1)=>boxAt(null,x0,x1,y0,y1,z0,z1,'#e9e6de',1,'wall');
    sb(px,0,-T,W+T,H,H+T);sb(px,0,-T,W+T,CABH-T,CABH);sb(px,0,-T,0,CABH,H);sb(px,0,W,W+T,CABH,H);sb(px-T,px,-T,W+T,CABH-T,H+T);
  }
  into='body';
  /* cab, chassis and wheels (cab sits lower than the body floor) */
  const cy0=(W-CABW)/2,cy1=cy0+CABW,drop=-FLOOR+380;
  boxAt(null,-CAB,0,cy0,cy1,drop,800,'#e8eaec',1,'paint');
  boxAt(null,-CAB+250,-120,cy0+60,cy1-60,800,CABH,'#e1e4e7',1,'paint');
  boxAt(null,-CAB+420,-300,cy0+54,cy0+60,900,CABH-90,'#1e293b',1);boxAt(null,-CAB+420,-300,cy1-60,cy1-54,900,CABH-90,'#1e293b',1);
  boxAt(null,-CAB+244,-CAB+250,cy0+150,cy1-150,900,CABH-90,'#1e293b',1);
  boxAt(null,-CAB-30,-CAB,cy0+40,cy1-40,drop+40,drop+260,'#2f3438',1,'dark');
  [W/2-375,W/2+375].forEach(y=>boxAt(null,-CAB,L,y-40,y+40,-260,-120,'#2f3438',1,'metal'));
  /* same wheel layout as the planner: front axle under the cab, rear one wheelbase behind, single or dual rear */
  const TW=215,TR=360,wz=-FLOOR+TR,fx=-CAB/2,rx=fx+(S.wb||3400),wheels=[];
  [-1,1].forEach(s=>{
    wheels.push([fx,W/2+s*832]);
    if(S.rw==='single')wheels.push([rx,W/2+s*780]);
    else{wheels.push([rx,W/2+s*(780-TW/2-8)]);wheels.push([rx,W/2+s*(780+TW/2+8)]);}
  });
  [fx,rx].forEach(ax=>boxAt(null,ax-40,ax+40,W/2-820,W/2+820,wz-40,wz+40,'#374151',1,'metal'));
  wheels.forEach(w=>{
    tmpM.compose(tmpP.set(w[0],wz,w[1]),tmpQ.setFromAxisAngle(new THREE.Vector3(1,0,0),Math.PI/2),tmpS.set(TR,TW,TR));
    put(cylGeo.clone().applyMatrix4(tmpM),'#1f2326',1,'rubber');
    tmpM.compose(tmpP.set(w[0],wz,w[1]),tmpQ,tmpS.set(190,TW+10,190));
    put(cylGeo.clone().applyMatrix4(tmpM),'#b8bec6',1,'metal');
  });
  /* items */
  S.items.forEach(it=>{try{buildItem(it);}catch(e){console.warn('item',it.k,e);}});
  flush();
  /* the camper's own lights really light the room: downlights for ceiling fittings, point lights for lamps */
  const list=S.items.filter(i=>LIGHTW[i.k]).sort((a,b)=>LIGHTW[b.k]-LIGHTW[a.k]).slice(0,SAFE?0:HIGH?6:3);
  let total=0;
  list.forEach(it=>{
    const h=itemH(it),z=itemZ(it,h),wx=it.x/1000,wz2=it.y/1000,I=Math.min(16,3+LIGHTW[it.k]*1.2);let l;
    if(CEIL[it.k]){
      l=new THREE.SpotLight('#ffe2b8',0,0,1.25,0.9,2);l.userData.I=I*1.6;
      l.position.set(wx,(FLOOR+z-15)/1000,wz2);l.target.position.set(wx,FLOOR/1000-1,wz2);scene.add(l.target);
    }else{l=new THREE.PointLight('#ffd9a6',0,0,2);l.userData.I=I;l.position.set(wx,(FLOOR+z+h*0.7)/1000,wz2);}
    scene.add(l);roomLights.push(l);total+=I;
  });
  /* soft bounce light so walls are not black next to the downlights */
  if(list.length){const b=new THREE.PointLight('#ffe7c4',0,0,2);b.userData.I=Math.min(10,total*0.18);b.position.set(S.L/2000,(FLOOR+S.H*0.55)/1000,S.W/2000);scene.add(b);roomLights.push(b);}
}

/* ---------- day / night and lights on / off ---------- */
let night=false,lightsOn=true;
const hud=document.getElementById('modes');
function applyMode(){
  sky.visible=!night;if(stars)stars.visible=night;
  scene.background=night?new THREE.Color('#050913'):null;
  scene.environment=dayEnv;
  scene.fog.color.set(night?'#070c18':'#c6d6e4');scene.fog.near=night?40:140;scene.fog.far=night?320:700;
  const dir=night?moonDir:sunDir;
  sun.position.set(CX,0,CZ).addScaledVector(dir,60);sun.target.position.set(CX,0,CZ);
  sun.color.set(night?'#9fb3ff':'#fff1d6');sun.intensity=night?0.25:3.2;
  hemi.color.set(night?'#3a4a7a':'#dbe9ff');hemi.groundColor.set(night?'#0b0d10':'#5b6b3a');hemi.intensity=night?0.12:0.35;
  renderer.toneMappingExposure=night?1.15:0.6;
  allMats.forEach(m=>{m.envMapIntensity=night?0.03:0.85;if(m.userData.glow)m.emissiveIntensity=lightsOn?(night?4:2):0.05;});
  roomLights.forEach(l=>{l.intensity=lightsOn?l.userData.I:0;});
  if(fireLight){fireLight.intensity=night?fireLight.userData.I:0;emberMat.emissiveIntensity=night?3:0.2;}
  if(hud)hud.textContent=(night?'Night':'Day')+' · lights '+(lightsOn?'on':'off')+' · quality '+(HIGH?'High':SAFE?'Safe':'Light');
}
function toggleNight(){night=!night;applyMode();}
function toggleLights(){lightsOn=!lightsOn;applyMode();}
function toggleQuality(){localStorage.setItem(QKEY,HIGH?'light':SAFE?'high':'safe');location.reload();}
const btn=(id,f)=>{const b=document.getElementById(id);if(b)b.addEventListener('click',f);};
btn('bNight',toggleNight);btn('bLights',toggleLights);btn('bQuality',toggleQuality);
addEventListener('keydown',e=>{if(e.key==='n'||e.key==='N')toggleNight();if(e.key==='l'||e.key==='L')toggleLights();});

/* ---------- moving around ---------- */
let inVR=false,placeIn=0,snapReady=true,prev={},inside=true,last=performance.now();
const controls=new OrbitControls(camera,renderer.domElement);
controls.maxPolarAngle=Math.PI*0.495;
function deskView(){
  rig.position.set(0,0,0);rig.rotation.set(0,0,0);
  camera.position.set(S.L/1000+4.5,3.6,S.W/1000+5);
  controls.target.set(S.L/2000,1.6,S.W/2000);controls.update();
}
function headLocal(){return camera.position.clone();}
function onBodyAt(x,z){return x>0&&x<S.L/1000&&z>0&&z<S.W/1000;}
function placeHead(x,z,yaw){
  rig.rotation.set(0,yaw,0);rig.updateMatrixWorld(true);
  const off=headLocal();off.y=0;off.applyQuaternion(rig.quaternion);
  rig.position.x=x-off.x;rig.position.z=z-off.z;
}
function goInside(){inside=true;placeHead((S.L-600)/1000,S.W/2000,Math.PI/2);rig.position.y=FLOOR/1000;}
function goOutside(){
  inside=false;const x=S.L/1000+3.2,z=S.W/1000+2.6,dx=S.L/2000-x,dz=S.W/2000-z;
  placeHead(x,z,Math.atan2(-dx,-dz));rig.position.y=hgt(x,z);
}
renderer.xr.addEventListener('sessionstart',()=>{inVR=true;controls.enabled=false;placeIn=3;});
renderer.xr.addEventListener('sessionend',()=>{inVR=false;controls.enabled=true;deskView();});
const factory=new XRControllerModelFactory();
for(let i=0;i<2;i++){const g=renderer.xr.getControllerGrip(i);g.add(factory.createControllerModel(g));rig.add(g);}

/* teleport: hold a trigger, aim the arc, let go to jump there */
const ARCN=70,arcGeo=new THREE.BufferGeometry();arcGeo.setAttribute('position',new THREE.Float32BufferAttribute(new Float32Array(ARCN*3),3));
const arc=new THREE.Line(arcGeo,new THREE.LineBasicMaterial({color:'#5eead4',fog:false}));arc.frustumCulled=false;arc.visible=false;scene.add(arc);
const ring=new THREE.Mesh(new THREE.RingGeometry(0.2,0.3,40).rotateX(-Math.PI/2),new THREE.MeshBasicMaterial({color:'#5eead4',transparent:true,opacity:0.9,depthTest:false,fog:false}));
ring.renderOrder=10;ring.visible=false;scene.add(ring);
let aimCtl=null,aimHit=null;
function surfaceAt(x,z,y){return onBodyAt(x,z)&&y>FLOOR/1000-0.3?FLOOR/1000:hgt(x,z);}
function updateArc(){
  const o=new THREE.Vector3(),q=new THREE.Quaternion();aimCtl.getWorldPosition(o);aimCtl.getWorldQuaternion(q);
  const v=new THREE.Vector3(0,0,-1).applyQuaternion(q).multiplyScalar(9),pa=arcGeo.attributes.position,p=o.clone();
  let n=0,hit=null;
  for(let i=0;i<ARCN;i++){
    pa.setXYZ(i,p.x,p.y,p.z);n=i+1;
    const s=surfaceAt(p.x,p.z,p.y);if(i>0&&p.y<=s){hit=new THREE.Vector3(p.x,s,p.z);break;}
    p.addScaledVector(v,0.03);v.y-=9.8*0.03;
  }
  for(let i=n;i<ARCN;i++)pa.setXYZ(i,p.x,p.y,p.z);
  pa.needsUpdate=true;arc.visible=true;aimHit=hit;ring.visible=!!hit;
  if(hit){ring.position.set(hit.x,hit.y+0.02,hit.z);}
  arc.material.color.set(hit?'#5eead4':'#f87171');
}
for(let i=0;i<2;i++){
  const c=renderer.xr.getController(i);rig.add(c);
  c.addEventListener('selectstart',()=>{aimCtl=c;});
  c.addEventListener('selectend',()=>{
    if(aimCtl!==c)return;
    if(aimHit){placeHead(aimHit.x,aimHit.z,rig.rotation.y);rig.position.y=aimHit.y;inside=onBodyAt(aimHit.x,aimHit.z);}
    aimCtl=null;aimHit=null;arc.visible=ring.visible=false;
  });
}
const pressed=(gp,i)=>!!(gp.buttons[i]&&gp.buttons[i].pressed);
function edge(key,now){const was=prev[key];prev[key]=now;return now&&!was;}

function vrInput(dt){
  const ses=renderer.xr.getSession();if(!ses)return;
  for(const src of ses.inputSources){
    const gp=src.gamepad;if(!gp)continue;
    const ax=gp.axes.length>=4?[gp.axes[2],gp.axes[3]]:[gp.axes[0]||0,gp.axes[1]||0];
    if(src.handedness==='left'){
      if(Math.hypot(ax[0],ax[1])>0.15){
        const q=new THREE.Quaternion();camera.getWorldQuaternion(q);
        const f=new THREE.Vector3(0,0,-1).applyQuaternion(q);f.y=0;f.normalize();
        const rt=new THREE.Vector3(-f.z,0,f.x),sp=(pressed(gp,1)?3.2:1.6)*dt;  /* hold left grip to walk faster */
        rig.position.addScaledVector(f,-ax[1]*sp).addScaledVector(rt,ax[0]*sp);
      }
      if(edge('X',pressed(gp,4)))toggleNight();
      if(edge('Yb',pressed(gp,5)))toggleLights();
    }else if(src.handedness==='right'){
      if(Math.abs(ax[0])>0.7&&snapReady){
        snapReady=false;
        const p=rig.localToWorld(headLocal()),ang=-Math.sign(ax[0])*Math.PI/6;
        p.y=rig.position.y;
        const off=rig.position.clone().sub(p).applyAxisAngle(Y,ang);
        rig.position.copy(p).add(off);rig.rotation.y+=ang;
      }else if(Math.abs(ax[0])<0.3)snapReady=true;
      if(edge('A',pressed(gp,4))){if(inside)goOutside();else goInside();}
      if(edge('B',pressed(gp,5)))shell.visible=!shell.visible;
    }
  }
  if(aimCtl)updateArc();
  /* stand on the camper floor when inside the body, on the ground (hills too) outside */
  const hp=rig.localToWorld(headLocal());
  const onB=onBodyAt(hp.x,hp.z)&&rig.position.y>FLOOR/1000-0.4;
  const target=onB?FLOOR/1000:hgt(hp.x,hp.z);
  rig.position.y+=(target-rig.position.y)*Math.min(1,dt*10);
}

renderer.setAnimationLoop(()=>{
  const now=performance.now(),dt=Math.min(0.1,(now-last)/1000);last=now;
  if(inVR){
    if(placeIn>0&&--placeIn===0)goInside();
    vrInput(dt);
  }else controls.update();
  if(night&&fireLight)fireLight.intensity=fireLight.userData.I*(0.8+0.25*Math.sin(now*0.017)+0.15*Math.sin(now*0.041+1));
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
  CX=S.L/2000;CZ=S.W/2000;
  if(!SAFE)try{buildEnv();}catch(e){console.warn('env',e);}
  buildOutdoors();buildCamper();applyMode();deskView();
  msg.textContent+=' Preparing graphics…';
  try{await renderer.compileAsync(scene,camera);}catch(e){console.warn('compile',e);}
  msg.textContent=msg.textContent.replace(' Preparing graphics…',' Ready: press Enter VR.');
})();
