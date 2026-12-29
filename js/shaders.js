// All GLSL. Pipeline per frame:
//   ripples -> light probes -> G-buffer -> ray-traced lighting -> temporal upscale -> shots -> bloom -> tone map
const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D;
`;
export const FULL = HEAD + `
out vec2 vUv;
void main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); vUv=p; gl_Position=vec4(p*2.-1.,0.,1.); }`;

// Brightness squeezed into 0..1 and split from colour, so blending and clamping frames behaves.
const ENC = `
vec3 enc(vec3 c){c=c/(1.+max(c.r,max(c.g,c.b)));return vec3(dot(c,vec3(.25,.5,.25)),dot(c,vec3(.5,0,-.5)),dot(c,vec3(-.25,.5,-.25)));}
`, DEC = `
vec3 sane(vec3 y){y.x=clamp(y.x,0.,1.);return y.x>0.?vec3(y.x,clamp(y.yz,-.5,.5)):vec3(0.);} // a broken pixel becomes black for one frame, never for good
vec3 dec(vec3 y){float t=y.x-y.z;vec3 c=vec3(t+y.y,y.x+y.z,t-y.y);c=clamp(c,0.,.999);return c/(1.-max(c.r,max(c.g,c.b)));}
`;

const CAM = `
uniform vec3 uCam,uR,uU,uF; uniform vec4 uP; uniform vec2 uJit,uRes;
uniform vec3 uPCam,uPR,uPU,uPF; uniform vec2 uPP;
uniform float uTime; uniform int uFrame,uQ;
float away(float w){return abs(w)<1e-3?1e-3:w;} // a surface touching the lens must not divide by zero
vec2 curUV(vec3 p){vec3 d=p-uCam;return vec2(dot(d,uR)*uP.x,dot(d,uU)*uP.y)/away(dot(d,uF))*.5+.5;}
vec2 prevUV(vec3 p){vec3 d=p-uPCam;return vec2(dot(d,uPR)*uPP.x,dot(d,uPU)*uPP.y)/away(dot(d,uPF))*.5+.5;}
float depthOf(vec3 p){float w=max(dot(p-uCam,uF),1e-3);return (uP.z+uP.w/w)*.5+.5;}
float hash(vec3 p){p=fract(p*vec3(.1031,.1030,.0973));p+=dot(p,p.yxz+33.33);return fract((p.x+p.y)*p.z);}
`;

const TRACE = `
uniform sampler3D uVox,uFar; uniform sampler2D uPal; uniform vec4 uWin; uniform float uTop; // window centre, near and far half widths
const float WLY=9.72;
float gT; vec3 gN; ivec3 gV; int gM,gS;
vec3 nz(vec3 d){return vec3(abs(d.x)<1e-5?1e-5:d.x,abs(d.y)<1e-5?1e-5:d.y,abs(d.z)<1e-5?1e-5:d.z);}
float vox(int s,ivec3 c,int L){return s==0?texelFetch(uVox,ivec3(c.x&511,c.y,c.z&511)>>L,L).r:texelFetch(uFar,ivec3(c.x&511,c.y,c.z&511)>>L,L).r;}
bool nearBy(vec3 p){vec2 a=abs(p.xz-uWin.xy);return max(a.x,a.y)<uWin.z;}
// One walk through the voxel grid: fine cells near you, then 4x coarser ones out to the horizon.
// Coarse copies of both let it jump over empty blocks.
bool traceV(vec3 ro,vec3 rd,float tmax,int steps,float jit,float t0){ // t0: known to be clear up to here
  rd=nz(rd); vec3 inv=1./rd,sg=sign(rd)*2e-3,pz=step(0.,rd),mask=vec3(0.),pq=vec3(0.); float t=0.;
  vec2 a=uWin.xy-ro.xz,h0=vec2(uWin.z+jit),e0=(a+sign(rd.xz)*h0)*inv.xz,e1=(a+sign(rd.xz)*uWin.w)*inv.xz;
  float te=all(lessThan(abs(a),h0))?min(e0.x,e0.y):0.; tmax=min(tmax,min(e1.x,e1.y));
  if(ro.y>=uTop){ if(rd.y>0.)return false; t=(uTop-ro.y)*inv.y; mask.y=1.; }
  if(rd.y>0.)tmax=min(tmax,(uTop-ro.y)*inv.y); // nothing stands above uTop
  if(t0>t){t=t0;mask=vec3(0.);}
  if(t>tmax)return false;
  bool far=t>=te,up=false; int L=t0>0.?2:3,mL=far?3:5; float u=far?4.:1.,z=(t0>0.?4.:8.)*u; // z is the size of the block being looked at
  for(int i=0;i<steps;i++){
    vec3 q=floor((ro+rd*t+sg*mask*u)/z);
    if(up&&L<mL&&floor(q*.5)!=floor(pq*.5)){ L++; z*=2.; q=floor(q*.5); } // climb only on leaving a block already known to hold something
    up=false; ivec3 c=ivec3(q);
    if(c.y<0){gT=t;gN=vec3(0,1,0);gV=c;gM=1;gS=far?1:0;return true;}
    ivec3 g=ivec3(c.x&(511>>L),c.y,c.z&(511>>L)); float o=far?texelFetch(uFar,g,L).r:texelFetch(uVox,g,L).r;
    if(o>0.){
      if(L==0){gT=t;gN=-sign(rd)*(mask.y>0.?vec3(0,1,0):mask.x>0.?vec3(1,0,0):vec3(0,0,1));gV=c;gM=int(o*255.+.5);gS=far?1:0;return true;}
      L--; z*=.5; continue;
    }
    vec3 tt=((q+pz)*z-ro)*inv; float n=min(min(tt.x,tt.y),tt.z);
    if(!far&&n>te){ t=te; far=true; u=4.; mL=3; L=1; z=8.; mask=vec3(0.); if(t>tmax)return false; continue; }
    mask=step(tt,vec3(n)); t=max(t,n); pq=q; up=true;
    if(t>tmax)return false;
  }
  return false;
}
vec3 palC(int m){vec3 a=texelFetch(uPal,ivec2(m,0),0).rgb;return a*a;}
float palE(int m){float e=texelFetch(uPal,ivec2(m,1),0).r;return e*e*40.;}
`;

const OBJ = `
uniform sampler3D uMod; uniform sampler2D uObj; uniform int uObjN; uniform vec4 uOS[48]; uniform vec3 uOA,uOB; // spheres, and the box that holds them all
vec3 qr(vec4 q,vec3 v){return v+2.*cross(q.xyz,cross(q.xyz,v)+q.w*v);}
vec4 qc(vec4 q){return vec4(-q.xyz,q.w);}
float mT; vec3 mN; ivec3 mC; int mM;
// Walk through one ship's own little voxel grid.
bool traceM(vec3 lo,vec3 ld,ivec3 base,vec3 dim,float tmax){
  ld=nz(ld); vec3 inv=1./ld,sg=sign(ld),pz=step(0.,ld);
  vec3 a=-lo*inv,b=(dim-lo)*inv,mn=min(a,b),mx=max(a,b);
  float t0=max(max(mn.x,mn.y),mn.z),t1=min(min(mx.x,mx.y),mx.z);
  if(t1<=max(t0,0.)||t0>tmax)return false;
  float t=max(t0,0.); vec3 mask=t0>0.?step(vec3(t0),mn):vec3(0.);
  ivec3 c=ivec3(clamp(floor(lo+ld*t+sg*mask*1e-3),vec3(0.),dim-1.));
  vec3 tn=(vec3(c)+pz-lo)*inv,dt=abs(inv); ivec3 isg=ivec3(sg),id=ivec3(dim);
  for(int i=0;i<112;i++){
    float o=texelFetch(uMod,base+c,0).r;
    if(o>0.){mT=t;mN=mask.y>0.?vec3(0,-sg.y,0):mask.x>0.?vec3(-sg.x,0,0):vec3(0,0,-sg.z);mC=c;mM=int(o*255.+.5);return true;}
    if(tn.x<tn.y&&tn.x<tn.z){t=tn.x;tn.x+=dt.x;c.x+=isg.x;mask=vec3(1,0,0);if(c.x<0||c.x>=id.x)return false;}
    else if(tn.y<tn.z){t=tn.y;tn.y+=dt.y;c.y+=isg.y;mask=vec3(0,1,0);if(c.y<0||c.y>=id.y)return false;}
    else{t=tn.z;tn.z+=dt.z;c.z+=isg.z;mask=vec3(0,0,1);if(c.z<0||c.z>=id.z)return false;}
    if(t>tmax)return false;
  }
  return false;
}
// Any ray against every ship: the box around them all, then each one's sphere, then its voxels.
bool traceO(vec3 ro,vec3 rd,float tmax,bool any){
  vec3 iv=1./nz(rd),A=(uOA-ro)*iv,B=(uOB-ro)*iv,mn=min(A,B),mx=max(A,B); if(min(min(mx.x,mx.y),min(mx.z,tmax))<max(max(mn.x,mn.y),max(mn.z,0.)))return false;
  bool hit=false; float best=tmax; vec3 bn; ivec3 bc; int bm=0;
  for(int i=0;i<uObjN;i++){
    vec4 a=uOS[i]; vec3 oc=a.xyz-ro; float b=dot(oc,rd);
    if(b<-a.w||dot(oc,oc)-b*b>a.w*a.w||b-a.w>best)continue;
    vec4 q=qc(texelFetch(uObj,ivec2(1,i),0)),s=texelFetch(uObj,ivec2(2,i),0),d=texelFetch(uObj,ivec2(3,i),0),c=texelFetch(uObj,ivec2(4,i),0);
    vec3 lo=qr(q,-oc)/s.w+c.xyz,ld=qr(q,rd);
    if(traceM(lo,ld,ivec3(s.xyz),d.xyz,best/s.w)){
      hit=true; if(any)return true; best=mT*s.w; q=qc(q); bn=qr(q,mN); bc=mC; bm=mM;
    }
  }
  if(hit){mT=best;mN=bn;mC=bc;mM=bm;}
  return hit;
}
`;

const SKY = `
uniform vec3 uSunD,uSunC,uSkyZ,uSkyH; uniform vec4 uSky2; // cloud threshold, stars, cosine of the disc's radius, its brightness
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  float a=hash(vec3(i,1.)),b=hash(vec3(i+vec2(1,0),1.)),c=hash(vec3(i+vec2(0,1),1.)),d=hash(vec3(i+1.,1.));
  return mix(mix(a,b,f.x),mix(c,d,f.x),f.y);}
uniform sampler2D uCloud; const float CB=330.,CU=8.; // cloud base and block size
vec2 drift(){return uTime*vec2(1.4,.6);}
float cloudAt(vec2 p){return textureLod(uCloud,(p+drift())/(256.*CU),0.).r-uSky2.x;}
vec3 haze(vec3 d){ // air colour along a direction, sun side brighter
  float s=max(dot(d,uSunD),0.),h=max(d.y,0.); vec3 c=mix(uSkyH,uSkyZ,1.-exp(-h*5.2)); return c+uSunC*(pow(s,8.)*.03+pow(s,64.)*.07)*exp(-h*2.);
}
vec3 sky(vec3 d){ // quick version, for reflections and bounced light
  vec3 c=haze(vec3(d.x,max(d.y,0.),d.z)); float s=max(dot(d,uSunD),0.); c+=uSunC*pow(s,900.)*6.;
  if(d.y>.04&&uSky2.x<1.)c=mix(c,uSunC*.2+uSkyH*.7,smoothstep(0.,.05,cloudAt(uCam.xz+d.xz*(CB-uCam.y)/d.y))*.8*smoothstep(.04,.2,d.y));
  return c;
}
// Clouds are blocks too: a walk through a map of thicknesses. Thin ones let the sun through.
vec4 clouds(vec3 ro,vec3 d){
  if(uSky2.x>=1.||d.y<.025||ro.y>CB)return vec4(0.);
  ro.xz+=drift(); d=vec3(abs(d.x)<1e-4?1e-4:d.x,d.y,abs(d.z)<1e-4?1e-4:d.z); float t=(CB-3.*CU-ro.y)/d.y,te=min((CB+8.*CU-ro.y)/d.y,3600.);
  vec2 inv=1./d.xz,sg=sign(d.xz),pz=step(0.,d.xz),m=vec2(0.); vec3 n=vec3(0,-1,0);
  for(int i=0;i<90;i++){
    vec2 q=floor((ro.xz+d.xz*t)/CU+sg*m*1e-3); ivec2 c=ivec2(q); float z=CU,k=texelFetch(uCloud,(c>>2)&63,2).r-uSky2.x;
    if(k<=0.){z=CU*4.;q=floor(q*.25);}else k=texelFetch(uCloud,c&255,0).r-uSky2.x;
    vec2 tn=((q+pz)*z-ro.xz)*inv; float tx=min(tn.x,tn.y);
    if(k>0.){ float up=CB+(1.+floor(k*26.))*CU,dn=CB-floor(k*11.)*CU,y0=ro.y+d.y*t,y1=ro.y+d.y*min(tx,te);
      if(y0<up&&y1>dn){ if(y0<dn){t=(dn-ro.y)/d.y;n=vec3(0,-1,0);}
        float s=max(dot(d,uSunD),0.); vec3 a=mix(uSkyH,uSkyZ,.35)*.85+uSunC*.03, l=n.y<0.?a*1.12+uSunC*(.12+.30*exp(-k*13.)):a*1.2+uSunC*(.20+.46*max(dot(n,uSunD),0.));
        return vec4(l+uSunC*pow(s,10.)*.5*exp(-k*14.),exp(-t*t/2.6e6)*smoothstep(.025,.09,d.y)); } }
    if(tx>te)break; t=max(t,tx); if(tn.x<tn.y){m=vec2(1,0);n=vec3(-sg.x,0,0);}else{m=vec2(0,1);n=vec3(0,0,-sg.y);}
  }
  return vec4(0.);
}
vec3 skyFull(vec3 d){ // the one you look at: a gradient, a sun and a few clouds
  vec3 c=haze(d); float s=dot(d,uSunD);
  if(uSky2.y>0.&&d.y>0.){vec3 g=d*150.,f=fract(g)-.5; c+=step(.9985,hash(floor(g)))*smoothstep(.22,.05,length(f))*uSky2.y*smoothstep(.05,.5,d.y);}
  c+=uSunC*smoothstep(uSky2.z-.00025,uSky2.z+.00012,s)*uSky2.w; vec4 k=clouds(uCam,d); return mix(c,k.rgb,k.a);
}
`;

// ------------------------------------------------------------- G-buffer
const GOUT = `
layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; layout(location=2) out vec4 o2;`;
const AO = (name, occ) => `
float ${name}(ivec3 v,vec3 n,vec3 f){ // smooth corner occlusion from the eight neighbours
  ivec3 N=ivec3(n),A=n.x!=0.?ivec3(0,1,0):ivec3(1,0,0),B=n.z!=0.?ivec3(0,1,0):ivec3(0,0,1); if(n.x!=0.)B=ivec3(0,0,1);
  float u=dot(f,vec3(A)),w=dot(f,vec3(B)); ivec3 c=v+N;
  float a0=${occ}(c-A),a1=${occ}(c+A),b0=${occ}(c-B),b1=${occ}(c+B);
  float c00=max(${occ}(c-A-B),a0*b0),c10=max(${occ}(c+A-B),a1*b0),c01=max(${occ}(c-A+B),a0*b1),c11=max(${occ}(c+A+B),a1*b1);
  vec4 k=vec4(a0+b0+c00,a1+b0+c10,a0+b1+c01,a1+b1+c11);
  float s=mix(mix(k.x,k.y,u),mix(k.z,k.w,u),w)/3.; return 1.-.55*s;
}`;
// First, how far can each 8 x 8 tile of pixels look before anything might be in the way? The whole tile
// is moved forward as one widening box, tested against the coarse copies, so nothing can be missed.
export const BEAM = HEAD + CAM + TRACE + `
out vec4 o;
bool any8(bool far,int L,vec3 a){
  ivec3 c=ivec3(a); int m=511>>L,top=(far?24:96)>>L;
  for(int i=0;i<8;i++){ ivec3 g=c+ivec3(i&1,(i>>1)&1,i>>2); if(g.y<0)return true; if(g.y>=top)continue; g.x&=m; g.z&=m; if((far?texelFetch(uFar,g,L).r:texelFetch(uVox,g,L).r)>0.)return true; }
  return false;
}
void main(){
  vec2 c=(floor(gl_FragCoord.xy)*8.+4.)/uRes*2.-1.,h=11./(uRes*uP.xy); // half a tile, the frame's jitter and a little to spare
  vec3 rd=uF+uR*c.x/uP.x+uU*c.y/uP.y,e=abs(uR)*h.x+abs(uU)*h.y,ad=abs(rd)+e; float t=0.,end=1100./length(rd);
  if(uCam.y>=uTop){ float v=rd.y-e.y; if(v>=0.){o=vec4(1e4);return;} t=(uTop-uCam.y)/v; }
  vec2 a=sign(rd.xz)*(uWin.xy-uCam.xz),n=(a+uWin.z-12.)/ad.xz,f=(a+uWin.w-8.)/ad.xz; float te=min(n.x,n.y); end=min(end,min(f.x,f.y)); int L=4;
  for(int i=0;i<72;i++){
    if(t>=end)break; if(uCam.y+t*(rd.y-e.y)>=uTop&&rd.y>=e.y){o=vec4(1e4);return;}
    bool far=t>=te; if(far)L=min(L,3); float z=(far?4.:1.)*float(1<<L); vec3 s=(z-2.*e*t)/(abs(rd)+2.*e); float dt=min(s.x,min(s.y,s.z));
    if(dt<z*.3)break; if(!far&&t+dt>te)dt=te-t+1e-3;
    vec3 lo=min(uCam+(rd-e)*t,uCam+(rd-e)*(t+dt)); lo=min(lo,min(uCam+rd*t-e*t,uCam+rd*(t+dt)-e*(t+dt)));
    if(any8(far,L,floor(lo/z))){ if(L==1)break; L--; }else{ t+=dt; L=min(L+1,far?3:5); }
  }
  o=vec4(max(0.,t-max(.5,t*.002)));
}`;
export const G_TERRAIN = HEAD + CAM + TRACE + GOUT + `
in vec2 vUv; uniform sampler2D uBeam;
int oS; float occV(ivec3 c){return c.y>=(oS==0?96:24)?0.:step(.001,vox(oS,ivec3(c.x,max(c.y,0),c.z),0));}
${AO('aoV', 'occV')}
void main(){
  vec2 ndc=vUv*2.-1.+uJit; vec3 rd=uF+uR*ndc.x/uP.x+uU*ndc.y/uP.y; float len=length(rd);
  float r=fract(52.9829189*fract(dot(gl_FragCoord.xy+5.588238*float(uFrame&63),vec2(.06711056,.00583715))));
  float t0=texelFetch(uBeam,ivec2(gl_FragCoord.xy)>>3,0).r; bool h=t0<9e3&&traceV(uCam,rd,1100./len,uQ==0?150:210,(r-.5)*22.,t0);
  float tw=(WLY-uCam.y)/rd.y;
  if(rd.y<0.&&(!h||tw<gT)&&tw*len<1100.){
    vec3 p=uCam+rd*tw; o0=vec4(0.); o1=vec4(.5,1.,.5,0.); o2=vec4(curUV(p)-prevUV(p),0.,2.); gl_FragDepth=depthOf(p); return;
  }
  if(!h){vec3 p=uCam+rd*4000.;o0=vec4(0.);o1=vec4(.5,1.,.5,0.);o2=vec4(curUV(p)-prevUV(p),0.,3.);gl_FragDepth=1.;return;}
  vec3 p=uCam+rd*gT,f=clamp(p/(gS==0?1.:4.)-vec3(gV),0.,1.),n=gN,w=vec3(gV)*(gS==0?1.:4.); oS=gS;
  if(gS==0&&gT*len<140.){ // nearby blocks have a fine chamfer that catches the light
    vec3 e=(f-.5)*2.,b=vec3(0.); ivec3 N=ivec3(gN); for(int k=0;k<3;k++){ if(N[k]!=0)continue; ivec3 o=ivec3(0); o[k]=e[k]>0.?1:-1; if(occV(gV+o)+occV(gV+o+N)<.5)b[k]=sign(e[k])*smoothstep(.72,1.,abs(e[k])); }
    n=normalize(n+b*.6*smoothstep(140.,50.,gT*len));
  }
  float tone=1.+.045*sin(w.x*.061+1.7*sin(w.z*.037))*sin(w.z*.053+w.y*.08); // colour drifts slowly over whole hillsides
  o0=vec4(sqrt(palC(gM)*tone),aoV(gV,gN,f));
  o1=vec4(n*.5+.5,float(gM)/255.); o2=vec4(curUV(p)-prevUV(p),palE(gM),0.); gl_FragDepth=depthOf(p);
}`;
export const G_OBJ_VS = HEAD + CAM + `
uniform sampler2D uObj; flat out int vI; out vec3 vW;
vec3 qr(vec4 q,vec3 v){return v+2.*cross(q.xyz,cross(q.xyz,v)+q.w*v);}
void main(){
  int i=gl_InstanceID,k=gl_VertexID; // 36 corners of a box
  int f=k/6,j=k%6; vec2 q=j==0?vec2(0):j==1||j==3?vec2(1,0):j==2||j==5?vec2(0,1):vec2(1);
  if((f<2||f>3)==((f&1)==0))q=q.yx; // same winding on every face
  float s=float(f&1); vec3 c=f<2?vec3(s,q):f<4?vec3(q.x,s,q.y):vec3(q,s);
  vec4 a=texelFetch(uObj,ivec2(0,i),0),r=texelFetch(uObj,ivec2(1,i),0),b=texelFetch(uObj,ivec2(2,i),0),d=texelFetch(uObj,ivec2(3,i),0),m=texelFetch(uObj,ivec2(4,i),0);
  vec3 p=a.xyz+qr(r,(c*d.xyz-m.xyz)*b.w); vW=p; vI=i;
  vec3 v=p-uCam; float w=dot(v,uF); gl_Position=vec4(dot(v,uR)*uP.x-uJit.x*w,dot(v,uU)*uP.y-uJit.y*w,uP.z*w+uP.w,w);
}`;
export const G_OBJ = HEAD + CAM + TRACE + OBJ + GOUT + `
flat in int vI; in vec3 vW;
ivec3 gB,gD;
float occM(ivec3 c){return any(lessThan(c,ivec3(0)))||any(greaterThanEqual(c,gD))?0.:step(.001,texelFetch(uMod,gB+c,0).r);}
${AO('aoM', 'occM')}
void main(){
  vec4 a=texelFetch(uObj,ivec2(0,vI),0),q=texelFetch(uObj,ivec2(1,vI),0),s=texelFetch(uObj,ivec2(2,vI),0),d=texelFetch(uObj,ivec2(3,vI),0),c=texelFetch(uObj,ivec2(4,vI),0);
  vec4 iq=qc(q); vec3 rd=vW-uCam,lo=qr(iq,uCam-a.xyz)/s.w+c.xyz,ld=qr(iq,rd)/s.w;
  gB=ivec3(s.xyz); gD=ivec3(d.xyz);
  if(!traceM(lo,ld,gB,d.xyz,1e9))discard;
  vec3 l=lo+ld*mT,f=clamp(l-vec3(mC),0.,1.),n=mN;
  float ao=aoM(mC,n,f);
  // soften the outer edges of each hull so they catch the light
  vec3 e=(f-.5)*2.,b=vec3(0.); ivec3 N=ivec3(n);
  for(int k=0;k<3;k++){ if(N[k]!=0)continue; ivec3 o=ivec3(0); o[k]=e[k]>0.?1:-1; if(occM(mC+o)<.5)b[k]=sign(e[k])*smoothstep(.45,1.,abs(e[k])); }
  n=normalize(n+b*.75);
  vec3 p=uCam+rd*mT, col=palC(mM); float em=palE(mM);
  vec4 pp=texelFetch(uObj,ivec2(5,vI),0),pq=texelFetch(uObj,ivec2(6,vI),0);
  vec3 old=pp.xyz+qr(pq,(l-c.xyz)*s.w);
  float fl=d.w; col=mix(col,vec3(1.),fl*.8); em=mix(em,3.,fl); em*=c.w;
  o0=vec4(sqrt(col),ao); o1=vec4(qr(q,n)*.5+.5,float(mM)/255.); o2=vec4(curUV(p)-prevUV(old),em,1.); gl_FragDepth=depthOf(p);
}`;
export const G_CUBE_VS = HEAD + CAM + `
layout(location=0) in vec4 aP; layout(location=1) in vec4 aQ; layout(location=2) in vec4 aC; layout(location=3) in vec4 aV;
out vec3 vN; flat out vec4 vC; out vec3 vW; flat out vec3 vV; flat out float vA;
vec3 qr(vec4 q,vec3 v){return v+2.*cross(q.xyz,cross(q.xyz,v)+q.w*v);}
void main(){
  int k=gl_VertexID,f=k/6,j=k%6; vec2 q=j==0?vec2(0):j==1||j==3?vec2(1,0):j==2||j==5?vec2(0,1):vec2(1);
  if((f<2||f>3)==((f&1)==0))q=q.yx; // same winding on every face
  float s=float(f&1); vec3 c=f<2?vec3(s,q):f<4?vec3(q.x,s,q.y):vec3(q,s); c-=.5;
  vec3 n=vec3(0.); n[f/2]=s*2.-1.;
  vec3 sz=vec3(aP.w*smoothstep(5.,20.,length(aP.xyz-uCam))); if(aV.w>0.)sz.z*=aV.w;
  vec3 p=aP.xyz+qr(aQ,c*sz); vN=qr(aQ,n); vC=aC; vA=aV.w<0.?-aV.w*smoothstep(5.,22.,length(aP.xyz-uCam)):1.; vW=p; vV=aV.xyz;
  vec3 v=p-uCam; float w=dot(v,uF); gl_Position=vec4(dot(v,uR)*uP.x-uJit.x*w,dot(v,uU)*uP.y-uJit.y*w,uP.z*w+uP.w,w);
}`;
export const G_CUBE = HEAD + CAM + GOUT + `
in vec3 vN; flat in vec4 vC; in vec3 vW; flat in vec3 vV; flat in float vA;
void main(){ vec3 n=normalize(vN); if(dot(n,vW-uCam)>0.)discard;
  if(vA<1.&&fract(52.9829189*fract(dot(gl_FragCoord.xy+5.588238*float(uFrame&63),vec2(.06711056,.00583715))))>vA)discard; // smoke: thin out pixel by pixel, the upscaler blends it
  o0=vec4(sqrt(vC.rgb),1.); o1=vec4(n*.5+.5,1./255.); o2=vec4(curUV(vW)-prevUV(vW-vV),vC.a,1.); gl_FragDepth=depthOf(vW); }`;

// ------------------------------------------------------------- light probes
// Two nested boxes of 64 x 16 x 64 probes centred on you: one every 4 voxels, one every 16.
// Each stores the light arriving on faces that point up, right, left and back; alpha counts samples.
const GI = `
uniform vec4 uGc; // box centres, in probe cells: near xz, far xz
vec3 gStep(int k){return k==0?vec3(4,6,4):vec3(16,6,16);}
`;
export const PROBE = HEAD + CAM + TRACE + SKY + GI + `
uniform sampler2D uE0,uE1,uE2,uE3; uniform int uSeed,uStride; uniform vec4 uGp; uniform vec3 uAmb;
layout(location=0) out vec4 e0; layout(location=1) out vec4 e1; layout(location=2) out vec4 e2; layout(location=3) out vec4 e3;
void main(){
  ivec2 px=ivec2(gl_FragCoord.xy); int k=px.y>>6; ivec3 g=ivec3(px.x&63,px.x>>6,px.y&63); vec3 S=gStep(k);
  ivec2 C=ivec2(k==0?uGc.xy:uGc.zw),P=ivec2(k==0?uGp.xy:uGp.zw);
  ivec2 w=C+((g.xz-C+32)&63)-32,wp=P+((g.xz-P+32)&63)-32; vec3 o=(vec3(w.x,g.y,w.y)+.5)*S;
  vec4 p0=texelFetch(uE0,px,0); float n=w==wp?p0.a:0.;
  vec3 e=o-uCam; float ew=dot(e,uF),pad=k==0?20.:56.; bool seen=ew>-pad&&abs(dot(e,uR))*uP.x<max(ew,0.)+pad*uP.x&&abs(dot(e,uU))*uP.y<max(ew,0.)+pad*uP.y; int sd=uStride*(seen?1:3)*(n>=100.?2:1);
  if(n>=(seen?40.:12.)&&uStride>1&&(g.x+g.y*3+g.z*5+uSeed)%sd!=0){e0=p0;e1=texelFetch(uE1,px,0);e2=texelFetch(uE2,px,0);e3=texelFetch(uE3,px,0);return;}
  e0=e1=e2=e3=vec4(0.);
  int s=nearBy(o)?0:1; if(vox(s,ivec3(floor(o/(s==0?1.:4.))),0)>0.)return;
  float r1=hash(vec3(g)+.5+float(k)),r2=hash(vec3(g.zxy)+7.5); int i=n<64.?int(n):uSeed&63;
  float z=1.-2.*fract((float(i)+.5)/64.+r1),ph=6.2831853*fract(float(i)*.61803399+r2),sr=sqrt(max(0.,1.-z*z)); vec3 rd=vec3(sr*cos(ph),z,sr*sin(ph));
  vec3 L; bool h=traceV(o,rd,k==0?150.:320.,64,0.,0.);
  float tw=rd.y<0.?(WLY-o.y)/rd.y:-1.;
  if(tw>0.&&(!h||tw<gT)){ L=sky(reflect(rd,vec3(0,1,0)))*.12+uSkyZ*vec3(.03,.10,.12); }
  else if(!h)L=rd.y>-.02?min(sky(rd)*.4,vec3(12.)):uAmb*.3;
  else{
    vec3 c=palC(gM),q=o+rd*gT+gN*.08; float e=palE(gM),nl=dot(gN,uSunD);
    ivec3 b=ivec3(floor((q+gN*2.)/S)); b.y=clamp(b.y,0,15); b.xz&=63;
    vec4 a=texelFetch(uE0,ivec2(b.x+b.y*64,b.z+k*64),0); L=c*(a.a>0.?a.rgb:uAmb*.4)*(gN.y>.5?1.:.55);
    if(nl>0.&&!traceV(q,uSunD,140.,48,0.,0.))L+=c*uSunC*nl;
    L+=c*min(e,14.);
  }
  L=min(max(L,0.),vec3(10.))*4.; float al=max(1./(n+1.),1./60.); n=min(n+1.,255.);
  e0=vec4(mix(p0.rgb,L*max(rd.y,0.),al),n); e1=vec4(mix(texelFetch(uE1,px,0).rgb,L*max(rd.x,0.),al),n);
  e2=vec4(mix(texelFetch(uE2,px,0).rgb,L*max(-rd.x,0.),al),n); e3=vec4(mix(texelFetch(uE3,px,0).rgb,L*max(-rd.z,0.),al),n);
}`;

// ------------------------------------------------------------- lighting
// Sun shafts through the mist, at a quarter of the size: they are soft, so few rays do.
export const SHAFT = HEAD + CAM + TRACE + `
uniform vec3 uSunD; uniform sampler2D gD; out vec4 o;
void main(){
  ivec2 c=ivec2(gl_FragCoord.xy); float r=fract(52.9829189*fract(dot(vec2(c)+5.588238*float(uFrame&63),vec2(.06711056,.00583715)))),q=fract(r*7.13);
  ivec2 px=min(c*4+ivec2(vec2(q,fract(q*5.7))*4.),ivec2(uRes)-1); float z=texelFetch(gD,px,0).r;
  vec2 ndc=(vec2(px)+.5)/uRes*2.-1.+uJit; vec3 rv=uF+uR*ndc.x/uP.x+uU*ndc.y/uP.y; float len=length(rv); vec3 V=rv/len;
  float dist=z>=1.?4000.:uP.w/(z*2.-1.-uP.z)*len,t0=max(0.,V.y<0.?(uTop-uCam.y)/V.y:0.),seg=clamp(dist-t0,0.,200.),v=0.; int n=uQ>1?3:2;
  for(int i=0;i<n;i++)if(!traceV(uCam+V*(t0+seg*(float(i)+r)/float(n)),uSunD,190.,44,0.,0.))v+=1.;
  o=vec4(v/float(n));
}`;
export const LIGHT = HEAD + CAM + ENC + TRACE + OBJ + SKY + GI + `
uniform sampler2D g0,g1,g2,gD,uE0,uE1,uE2,uE3,uRip,uShaft; uniform vec2 uShS;
uniform vec4 uLP[12]; uniform vec3 uLC[12]; uniform int uLN;
uniform vec4 uFog; uniform vec3 uAbs,uScat,uAmb,uVeil; uniform float uSunR,uFill,uCaus,uWhite;
out vec4 oC;
float rn(vec2 p,float k){return fract(52.9829189*fract(dot(p+5.588238*float((uFrame+int(k)*17)&63),vec2(.06711056,.00583715))));}
vec4 gi(int f,ivec2 c){return f==0?texelFetch(uE0,c,0):f==1?texelFetch(uE1,c,0):f==2?texelFetch(uE2,c,0):texelFetch(uE3,c,0);}
int gBox(vec3 p,float r){vec2 a=abs(p.xz/4.-uGc.xy),b=abs(p.xz/16.-uGc.zw); return max(a.x,a.y)<25.+r*5.?0:max(b.x,b.y)<26.+r*4.?1:2;}
int gK;
vec3 giAxis(int f,vec3 p){ // eight probes around the point, skipping those buried in walls
  if(gK==2)return uAmb*(f==0?1.:.5);
  vec3 q=p/gStep(gK)-.5; ivec3 b=ivec3(floor(q)); vec3 t=fract(q); vec4 s=vec4(uAmb*.4*.004,.004);
  for(int i=0;i<8;i++){ivec3 o=ivec3(i&1,(i>>1)&1,i>>2),c=b+o; c.y=clamp(c.y,0,15); c.xz&=63;
    vec3 w=mix(1.-t,t,vec3(o)); vec4 e=gi(f,ivec2(c.x+c.y*64,c.z+gK*64)); s+=vec4(e.rgb,1.)*(min(e.a,1.)*(w.x*w.y*w.z+.002));}
  return s.rgb/s.a;
}
vec3 irr(vec3 p,vec3 n){
  vec3 a=n*n; p+=n*(gK==0?2.1:5.); vec3 c=vec3(0.);
  if(a.y>.02)c+=a.y*(n.y>0.?giAxis(0,p):giAxis(0,p-vec3(0,4,0))*.4);
  if(a.x>.02)c+=a.x*giAxis(n.x>0.?1:2,p);
  if(a.z>.02)c+=a.z*(n.z>0.?(giAxis(1,p)+giAxis(2,p))*.5:giAxis(3,p));
  return c;
}
vec3 irr1(vec3 p,vec3 n){ int k=gBox(p,.5); if(k==2)return uAmb*(n.y>.5?1.:.5); ivec3 c=ivec3(floor((p+n*2.)/gStep(k))); c.y=clamp(c.y,0,15); c.xz&=63;
  vec4 e=gi(n.y>.5?0:n.x>.5?1:n.x<-.5?2:3,ivec2(c.x+c.y*64,c.z+k*64)); return e.a>0.?e.rgb:uAmb*.3;}
float ggx(float nh,float r){float a=r*r;a*=a;float d=nh*nh*(a-1.)+1.;return a/(3.14159*d*d);}
float wave(vec2 p){return vn(p*.16+uTime*vec2(.22,.13))+.42*vn(p*.41-uTime*vec2(.17,.31))+.10*vn(p*1.07+uTime*vec2(-.4,.3));}
vec3 waterN(vec2 p,float d){
  float e=.35+d*.004,k=.46/(1.+d*.012); vec2 g=vec2(wave(p+vec2(e,0))-wave(p-vec2(e,0)),wave(p+vec2(0,e))-wave(p-vec2(0,e)))*k*.35/e;
  float f=smoothstep(120.,90.,d); if(f>0.){vec2 u=p/256.; float t=1./512.;
    g+=f*vec2(textureLod(uRip,u+vec2(t,0),0.).r-textureLod(uRip,u-vec2(t,0),0.).r,textureLod(uRip,u+vec2(0,t),0.).r-textureLod(uRip,u-vec2(0,t),0.).r)*1.5;}
  return normalize(vec3(-g.x,1.,-g.y));
}
vec3 lamps(vec3 p,vec3 n,float v1,float v2){ vec3 E=vec3(0.);
  for(int i=0;i<uLN;i++){vec3 l=uLP[i].xyz-p;float d2=dot(l,l),R=uLP[i].w;if(d2>R*R)continue; float q=1.-d2*d2/(R*R*R*R); E+=uLC[i]*(q*q/(d2+5.)*(max(dot(n,normalize(l)),0.)*.9+.1)*(i==0?v1:i==1?v2:1.));}
  return E;}
void main(){
  ivec2 px=ivec2(gl_FragCoord.xy); float z=texelFetch(gD,px,0).r;
  vec2 ndc=(vec2(px)+.5)/uRes*2.-1.+uJit; vec3 rv=uF+uR*ndc.x/uP.x+uU*ndc.y/uP.y; float len=length(rv); vec3 V=rv/len;
  vec4 a=texelFetch(g0,px,0),b=texelFetch(g1,px,0),c=texelFetch(g2,px,0);
  int type=int(c.a+.5),m=int(b.a*255.+.5); bool isSky=type==3;
  float w=isSky?0.:uP.w/(z*2.-1.-uP.z),dist=isSky?4000.:w*len; vec3 p=uCam+V*dist;
  float r0=rn(vec2(px),0.),r1=rn(vec2(px),1.),r2=rn(vec2(px),2.);
  vec3 alb=a.rgb*a.rgb,n=normalize(b.rgb*2.-1.); float ao=a.a; gK=gBox(p,r2);
  vec4 q0=texelFetch(uPal,ivec2(m,0),0),q1=texelFetch(uPal,ivec2(m,1),0); float rough=q0.a,metal=q1.g,f0=q1.b,wet=texelFetch(uPal,ivec2(m,2),0).r;
  if(type>=2){rough=.06;metal=0.;f0=0.;wet=0.;}
  bool water=type==2,close=dist<uWin.z; float off=.06+dist*.0006; vec3 N=water?waterN(p.xz,dist):n;
  if(wet>0.&&n.y>.5&&close){ // standing water collects in the low spots
    float pd=smoothstep(.42,.62,vn(p.xz*.13)*.65+vn(p.xz*.37)*.35)*wet; rough=mix(rough,.04,pd); f0=mix(f0,.09,pd); alb*=mix(1.,.55,pd);
    N=normalize(n+vec3(vn(p.xz*1.7+uTime*.8)-.5,0,vn(p.zx*1.7-uTime*.7)-.5)*.05*pd);
  }
  if(water)f0=.028;
  float nv=max(dot(N,-V),.03),fr=pow(1.-nv,5.); if(water)fr*=1./(1.+dist*.0016); vec3 F=mix(vec3(f0),alb,metal)+(1.-f0)*fr*(1.-rough)*(1.-rough)*step(.001,f0+metal);
  float fm=max(F.x,max(F.y,F.z));

  // --- mirror and refraction rays
  vec3 sp0,sp1,sn0,sn1,sa0,sa1; float se0=0.,se1=0.,st0=1e9,st1=0.; bool sh0=false,sh1=false; vec3 rdir=vec3(0,1,0);
  int ns=isSky?0:water?(dist<420.?2:1):(fm>.02&&dist<260.&&(uQ>0||wet>0.)?1:0);
  for(int k=0;k<2;k++){
    if(k>=ns)break; vec3 d;
    if(k==0){ float s=rough*rough*.9,an=6.2831853*r1; d=normalize(reflect(V,N)+s*sqrt(r0)*vec3(cos(an),sin(an),cos(an+2.))); float dn=dot(d,n); if(dn<.02)d=normalize(d+n*(.04-dn)); rdir=d; }
    else d=refract(V,N,.752);
    vec3 ro=p+(k==0?n*off:vec3(0,-off,0)); float tm=k==0?(water?420.:200.):46.;
    bool h=traceV(ro,d,tm,k==0?72:40,0.,0.); float t=h?gT:tm; vec3 hn=gN,ha=vec3(0.); float he=0.;
    if(h){ha=palC(gM);he=palE(gM);}
    if(k==0&&traceO(ro,d,t,false)){h=true;t=mT;hn=mN;ha=palC(mM);he=palE(mM);}
    if(k==0){sh0=h;sp0=ro+d*t;sn0=hn;sa0=ha;se0=he;if(h)st0=t;}else{sh1=h;sp1=ro+d*t;sn1=hn;sa1=ha;se1=he;st1=h?t:46.;}
  }

  // --- every shadow ray goes through this one loop
  float v0=0.,v1=0.,v2=0.,v3=0.,v4=0.; float nl=dot(n,uSunD);
  vec3 sd=normalize(uSunD+uSunR*(vec3(r0,r1,r2)*2.-1.)); float t0=max(0.,V.y<0.?(uTop-uCam.y)/V.y:0.),seg=clamp(dist-t0,0.,200.);
  for(int j=0;j<5;j++){ if(isSky)break;
    vec3 ro=p,rd=sd; float tm=j==0?320.:190.; bool go=false;
    if(j==0){go=nl>0.&&type<2;ro=p+n*off;}
    else if(j<3){ if(j<=min(uLN,2)&&type<2&&uQ>0){vec3 l=uLP[j-1].xyz-p;float ll=length(l);go=ll<uLP[j-1].w&&dot(l,n)>0.;rd=l/ll;tm=ll-1.5;ro=p+n*off;} }
    else if(j==3){go=sh0&&uQ>0&&dot(sn0,uSunD)>0.;ro=sp0+sn0*(off+st0*.0006);}
    else{go=sh1;ro=sp1+vec3(0,1.3,0)+sn1*.6;rd=normalize(uSunD*vec3(.75,1.25,.75));}
    if(!go)continue;
    float v=1.; if(traceV(ro,rd,tm,j==0?110:44,0.,0.))v=0.; else if(traceO(ro,rd,tm,true))v=0.;
    if(j==0)v0=v;else if(j==1)v1=v;else if(j==2)v2=v;else if(j==3)v3=v;else v4=v;
  }
  float vf=uFog.w>0.&&uQ>0?textureLod(uShaft,(vec2(px)+.5+(vec2(r0,r1)-.5)*3.)*uShS,0.).r:.6;
  if(uSky2.x<1.&&!isSky){float cs=1.-.62*smoothstep(0.,.045,cloudAt(p.xz+uSunD.xz/max(uSunD.y,.2)*(CB-p.y)));v0*=cs;v4*=cs;} // cloud shadows

  vec3 col=vec3(0.);
  if(isSky)col=skyFull(V);
  else if(!water){
    vec3 E=irr(p,n)*ao+uSunC*max(nl,0.)*v0+lamps(p,n,uQ>0?v1:1.,uQ>0?v2:1.)*(.4+.6*ao);
    if(type==1)E+=uFill*(vec3(.7)+.8*max(dot(n,normalize(-V+vec3(0,.8,0))),0.)); // keep the craft legible
    col=alb*(1.-metal)*E;
    vec3 H=normalize(uSunD-V); float sr=max(rough,.09); col+=F*uSunC*max(nl,0.)*v0*min(ggx(max(dot(N,H),0.),sr)*.25/max(nv,.2),30.);
    col+=alb*c.b;
  }
  if(ns>0){
    if(wet<=0.&&type==0)se0=min(se0,.6); vec3 rc; if(sh0)rc=sa0*(irr1(sp0,sn0)+uSunC*max(dot(sn0,uSunD),0.)*(uQ>0?v3:.6)+lamps(sp0,sn0,1.,1.)*.6+se0); else rc=min(sky(rdir),vec3(30.));
    if(sh0){float T=exp(-st0*uFog.z);rc=mix(haze(normalize(vec3(rdir.x,.02,rdir.z))),rc,T);}
    for(int i=0;i<uLN;i++){vec3 l=uLP[i].xyz-p;float tc=dot(l,rdir);if(tc<0.||tc>st0)continue;vec3 q=l-rdir*tc;rc+=uLC[i]*.05/(dot(q,q)+1.2);} // shots and fire mirrored
    if(!water)col+=(wet>0.||type==1?rc:min(rc,vec3(4.)))*F; else{
      vec3 amb=irr(p,vec3(0,1,0)),deep=uScat*(amb+uSunC*max(uSunD.y,0.)*.8); col=deep;
      if(ns>1){ float dp=max(WLY-sp1.y,0.); vec3 dn=exp(-uAbs*dp),up=exp(-uAbs*st1); float ca=1.;
        {vec2 k=sp1.xz+uSunD.xz/max(uSunD.y,.3)*dp; float q=abs(wave(k*1.7)-.76)*3.6; ca=mix(1.,.55+1.5*exp(-q*q*6.),uCaus*exp(-dp*.12)*smoothstep(260.,60.,dist));}
        vec3 bed=sa1*(amb*dn+uSunC*(.74+.26*sn1.y)*v4*ca*dn+lamps(sp1,vec3(0,1,0),1.,1.)*dn+se1);
        vec3 s=uScat*(amb+uSunC*max(uSunD.y,0.)*v4*.8+lamps(p,vec3(0,1,0),1.,1.)); vec3 near=bed*up+s*(1.-exp(-uAbs*st1*1.3-.02*st1)); col=mix(deep,near,smoothstep(420.,260.,dist)*(sh1?1.:0.)); }
      col=mix(col,rc,clamp(F,0.,1.));
      vec3 H=normalize(uSunD-V); float gr=.075+min(dist*.0005,.16); col+=uSunC*min(ggx(max(dot(N,H),0.),gr)*(F.x+.02)*1.6,30.)*(ns>1?v4:1.);
    }
  }

  // --- air: ground mist with sun shafts, then distance haze that meets the sky
  {
    float y0=max(uCam.y,0.),y1=max(p.y,0.),dy=y1-y0,hs=uFog.y; float od=abs(dy)<.5?uFog.x*exp(-y0/hs)*dist:uFog.x*hs*(exp(-y0/hs)-exp(-y1/hs))/dy*dist;
    vec3 s=vec3(0.); float sw=0.; int cnt=uQ==0?1:2;
    for(int i=0;i<cnt;i++){vec3 q=uCam+V*(t0+seg*(float(i)+r1)/float(cnt)); q+=(vec3(r0,r2,r1)-.5)*4.; int k=gBox(q,.5); if(k==2)continue; ivec3 g=ivec3(floor(q/gStep(k))); if(g.y>15)continue; g.y=max(g.y,0); g.xz&=63; ivec2 u=ivec2(g.x+g.y*64,g.z+k*64);
      vec4 e=vec4(gi(1,u).rgb+gi(2,u).rgb+gi(0,u).rgb,1.)*min(gi(0,u).a,1.); s+=e.rgb;sw+=e.a;}
    s=sw>0.?s/(3.*sw):uAmb*.5; float mu=dot(V,uSunD),ph=.45+.4*mu*mu+1.5*pow(max(mu,0.),8.),T=exp(-min(od,8.)),D=exp(-pow(dist*uFog.z,1.6)); vec3 hz=haze(normalize(vec3(V.x,max(V.y,.015),V.z)));
    col=col*T+mix(hz,s*.85+uSunC*vf*ph*uFog.w,D)*(1.-T); if(!isSky)col=mix(hz,col,D);
  }
  col=mix(col,uVeil,uWhite);
  col=min(max(col,0.),vec3(4e3)); oC=vec4(enc(col),1.);
}`;

// ------------------------------------------------------------- water surface simulation
export const RIPPLE = HEAD + `
in vec2 vUv; out vec4 o; uniform sampler2D uT; uniform vec4 uDrop[14]; uniform int uN; uniform vec2 uClear;
void main(){ float t=1./512.; vec4 c=texture(uT,vUv);
  float s=texture(uT,vUv+vec2(t,0)).r+texture(uT,vUv-vec2(t,0)).r+texture(uT,vUv+vec2(0,t)).r+texture(uT,vUv-vec2(0,t)).r;
  float h=(s*.5-c.g)*.985; h=mix(h,s*.25,.04);
  for(int i=0;i<uN;i++){vec2 d=abs(vUv*256.-uDrop[i].xy); d=min(d,256.-d); float r=length(d)/uDrop[i].z; h+=uDrop[i].w*exp(-r*r*3.)*(1.-r*r*2.);}
  float zz=fract(vUv.y-uClear.x); if(zz<uClear.y)h=0.;
  o=vec4(clamp(h,-3.,3.),zz<uClear.y?0.:c.r,0.,1.); }`;

// ------------------------------------------------------------- temporal upscale
export const TAA = HEAD + DEC + `
in vec2 vUv; out vec4 o; uniform sampler2D uCur,uVel,uDep,uHist; uniform vec2 uRes,uOut,uJpx; uniform float uReset,uSharp;
vec3 hist(vec2 uv){ // 5-tap Catmull-Rom keeps history crisp while everything scrolls
  vec2 p=uv*uOut,c=floor(p-.5)+.5,f=p-c; vec2 w0=f*(-.5+f*(1.-.5*f)),w1=1.+f*f*(-2.5+1.5*f),w2=f*(.5+f*(2.-1.5*f)),w3=f*f*(-.5+.5*f);
  vec2 w12=w1+w2,t0=(c-1.)/uOut,t3=(c+2.)/uOut,t12=(c+w2/w12)/uOut;
  vec4 r=vec4(texture(uHist,vec2(t12.x,t0.y)).rgb,1.)*w12.x*w0.y+vec4(texture(uHist,vec2(t0.x,t12.y)).rgb,1.)*w0.x*w12.y+vec4(texture(uHist,t12).rgb,1.)*w12.x*w12.y
   +vec4(texture(uHist,vec2(t3.x,t12.y)).rgb,1.)*w3.x*w12.y+vec4(texture(uHist,vec2(t12.x,t3.y)).rgb,1.)*w12.x*w3.y; return r.rgb/r.a; }
void main(){
  vec2 pp=vUv*uRes; ivec2 b=ivec2(floor(pp-uJpx)); ivec2 hi=ivec2(uRes)-1;
  vec3 m1=vec3(0.),m2=vec3(0.),cs=vec3(0.),mn=vec3(9.),mx=vec3(-9.); float ws=0.,wm=0.,dz=2.; ivec2 dp=b; float sc=uRes.x/uOut.x;
  vec2 fr=pp-uJpx-vec2(b)-.5; float ek=sc<.99?2.3:2.9; vec3 wx=vec3(fr.x+1.,fr.x,fr.x-1.),wy=vec3(fr.y+1.,fr.y,fr.y-1.); wx=exp(-wx*wx*ek); wy=exp(-wy*wy*ek);
  for(int y=-1;y<2;y++)for(int x=-1;x<2;x++){ ivec2 q=clamp(b+ivec2(x,y),ivec2(0),hi); vec3 c=sane(texelFetch(uCur,q,0).rgb);
    float w=wx[x+1]*wy[y+1]; cs+=c*w; ws+=w; wm=max(wm,w); m1+=c; m2+=c*c; mn=min(mn,c); mx=max(mx,c);
    if((x+y&1)==0){float z=texelFetch(uDep,q,0).r; if(z<dz){dz=z;dp=q;}} }
  vec3 cur=cs/ws; m1/=9.; m2/=9.; vec3 sg=sqrt(max(m2-m1*m1,0.));
  vec2 vel=clamp(texelFetch(uVel,dp,0).xy,-2.,2.),hu=vUv-vel; bool out_=any(lessThan(hu,vec2(0)))||any(greaterThan(hu,vec2(1)));
  vec3 h=sane(hist(hu)); vec3 lo=max(mn,m1-sg*1.35),hh=min(mx,m1+sg*1.35);
  vec3 cen=(lo+hh)*.5,ex=(hh-lo)*.5+1e-4,dv=h-cen,ua=abs(dv/ex); float k=max(ua.x,max(ua.y,ua.z)); if(k>1.)h=cen+dv/k;
  float al=mix(.05,.16,wm)*(1.+min(length(vel*uOut)*.01,.6)); if(out_||uReset>.5)al=1.;
  o=vec4(sane(mix(h,cur,al)),1.);
}`;

// ------------------------------------------------------------- lens: edges streak at high speed
export const LENS = HEAD + DEC + `
in vec2 vUv; out vec4 o; uniform sampler2D uT; uniform vec3 uRush; // vanishing point, amount
void main(){ vec3 c=dec(texelFetch(uT,ivec2(gl_FragCoord.xy),0).rgb); vec2 d=vUv-uRush.xy; float r=dot(d,d),k=uRush.z*r; if(k<.0006){o=vec4(c,1.);return;}
  float j=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453); vec3 s=c; for(int i=1;i<8;i++)s+=dec(texture(uT,vUv-d*k*(float(i)-j)/7.).rgb); o=vec4(s/8.,1.); }`;

// ------------------------------------------------------------- shots, flames and trails, drawn sharp at full size
export const SHOT_VS = HEAD + CAM + `
layout(location=0) in vec4 a0; layout(location=1) in vec4 a1; layout(location=2) in vec4 a2; layout(location=3) in vec4 a3; uniform float uBoost;
out vec2 q; flat out vec4 c; flat out vec4 s; out float vW;
void main(){ // a0: position, half length   a1: direction, half width   a2: colour, power   a3: kind, spin
  vec2 k=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.; vec3 P=a0.xyz-uCam,v=normalize(P); float hw=a1.w,hl=a0.w; vec3 X=uR,Y=uU;
  hw=max(hw,length(P)*.0011); // never thinner than a pixel or so
  int kd=int(a3.x+.5); bool bolt=kd==0||kd==2||kd==4; if(bolt){ vec3 u=a1.xyz-v*dot(a1.xyz,v); float l=length(u); if(l>1e-3){Y=u/l;X=normalize(cross(Y,v));} hl=a0.w*l+hw; }else hl=hw;
  float pad=a3.x>3.5?1.:1.9; vec2 h=vec2(hw*pad,kd==4?hl-hw:bolt?hl+hw*(pad-1.):hw*pad); q=k*h; vec3 p=P+X*q.x+Y*q.y; s=vec4(hw,hl,a3.xy); c=vec4(a2.rgb,a2.w*uBoost);
  if(bolt)p+=v*dot(a1.xyz,v)*a0.w*k.y; float w=dot(p,uF); vW=w; gl_Position=vec4(dot(p,uR)*uP.x,dot(p,uU)*uP.y,0.,w); }`;
export const SHOT = HEAD + `
in vec2 q; flat in vec4 c; flat in vec4 s; in float vW; out vec4 o; uniform sampler2D uDep; uniform vec4 uP; uniform vec2 uOut;
void main(){ vec2 h=s.xy; int kd=int(s.z+.5); float px=fwidth(q.x)+1e-4;
  float z=texture(uDep,gl_FragCoord.xy/uOut).r,sw=z>=1.?1e6:uP.w/(z*2.-1.-uP.z),vis=smoothstep(-.4,.4,sw-vW+(kd==1?1.2:.3)); if(kd==1)vis*=smoothstep(7.,12.,vW); if(vis<=0.||vW<.6)discard;
  if(kd==2){ float y=clamp((q.y/h.y)*.5+.5,0.,1.),x=abs(q.x)/h.x; float w=mix(.1,.62,y); float f=smoothstep(w,w*.35,x)*y*y; o=vec4(c.rgb*f*c.a,0.)*vis; return; }
  if(kd==3){float r=length(q)/h.x; float f=pow(max(0.,1.-r),2.2); o=vec4(c.rgb*f*c.a,0.)*vis; return;}
  if(kd==4){float x=abs(q.x)/h.x; float a=(1.-x*x)*s.w*vis*smoothstep(5.,18.,vW); o=vec4(c.rgb*a,a*.7); return;} // vapour
  if(kd==6){float r=length(q)/h.x; float f=smoothstep(.90,.985,r)*smoothstep(1.,.99,r)+.10*smoothstep(.3,1.,r)*step(r,1.); o=vec4(c.rgb*f*c.a,0.)*vis; return;} // pulse front
  if(kd==1){ float a=s.w; vec2 p=mat2(cos(a),-sin(a),sin(a),cos(a))*q; vec2 d=abs(p)-h.x*.6; float r=length(max(d,0.))+min(max(d.x,d.y),0.)-h.x*.12;
    float body=smoothstep(px,-px,r); vec3 k=mix(c.rgb,vec3(1.,.30,.20),.5*smoothstep(-h.x*.2,-h.x*.6,r)); o=vec4(k*c.a*body,body)*vis; return; }
  vec2 d=abs(q)-(h-h.x*.6); float r=length(max(d,0.))+min(max(d.x,d.y),0.)-h.x*.6; float body=smoothstep(px,-px,r); float t=clamp(q.y/h.y*.5+.5,0.,1.);
  o=vec4(c.rgb*c.a*body*t,body*t)*vis; }`;

// ------------------------------------------------------------- bloom and final grade
export const DOWN = HEAD + `
in vec2 vUv; out vec4 o; uniform sampler2D uT; uniform vec2 uPx; uniform float uFirst;
vec3 s(vec2 d){vec3 c=min(texture(uT,vUv+d*uPx).rgb,vec3(60.));return uFirst>.5?c/(1.+max(c.r,max(c.g,c.b))*.08):c;}
void main(){vec3 c=s(vec2(0))*4.+s(vec2(-1))+s(vec2(1,-1))+s(vec2(-1,1))+s(vec2(1));o=vec4(c/8.,1.);}`;
export const UP = HEAD + `
in vec2 vUv; out vec4 o; uniform sampler2D uT; uniform vec2 uPx; uniform float uK;
vec3 s(float x,float y){return texture(uT,vUv+vec2(x,y)*uPx).rgb;}
void main(){vec3 c=(s(-2.,0.)+s(2.,0.)+s(0.,2.)+s(0.,-2.)+2.*(s(-1.,1.)+s(1.,1.)+s(1.,-1.)+s(-1.,-1.)))/12.;o=vec4(c*uK,1.);}`;
export const FINAL = HEAD + `
in vec2 vUv; out vec4 o; uniform sampler2D uT,uB; uniform vec2 uOut; uniform float uExp,uTime,uHurt,uSat,uBloom; uniform vec4 uSh[4]; uniform vec3 uTint;
vec3 agx(vec3 v){
  v=mat3(.842479062253094,.0423282422610123,.0423756549057051,.0784335999999992,.878468636469772,.0784336,.0792237451477643,.0791661274605434,.879142973793104)*v;
  v=clamp((log2(max(v,1e-10))+12.47393)/16.5,0.,1.); vec3 a=v*v,b=a*a;
  v=15.5*b*a-40.14*b*v+31.96*b-6.868*a*v+.4298*a+.1191*v-.00232;
  float l=dot(v,vec3(.2126,.7152,.0722)); v=pow(max(v,0.),vec3(1.36)); l=dot(v,vec3(.2126,.7152,.0722)); v=l+uSat*(v-l);
  return mat3(1.19687900512017,-.0528968517574562,-.0529716355144438,-.0980208811401368,1.15190312990417,-.0980434501171241,-.0990297440797205,-.0989611768448433,1.15107367264116)*v;
}
void main(){
  vec2 u=vUv; float asp=uOut.x/uOut.y; 
  for(int i=0;i<4;i++){if(uSh[i].w<=0.)continue; vec2 d=(vUv-uSh[i].xy)*vec2(asp,1.); float r=length(d),x=(r-uSh[i].z)/.045; u-=normalize(d+1e-5)*exp(-x*x)*uSh[i].w*.011/vec2(asp,1.);} // pressure waves bend the picture
  vec2 t=1./uOut; vec3 c=texture(uT,u).rgb;
  vec3 nb=(texture(uT,u+vec2(t.x,0)).rgb+texture(uT,u-vec2(t.x,0)).rgb+texture(uT,u+vec2(0,t.y)).rgb+texture(uT,u-vec2(0,t.y)).rgb)*.25;
  float lc=dot(c,vec3(.3,.6,.1)),ln=dot(nb,vec3(.3,.6,.1)); c*=clamp(1.+.18*(lc-ln)/(max(lc,ln)+.02),.88,1.12);
  c=mix(c,texture(uB,u).rgb,uBloom); vec2 q=vUv-.5; float vg=1.-dot(q*vec2(min(asp,1.),1.)*1.05,q*vec2(min(asp,1.),1.)*1.05)*.32; c*=vg*uExp*uTint;
  c=agx(c); c=mix(c,c*vec3(1.,.55,.5)+vec3(.05,0.,0.),uHurt*smoothstep(.15,.75,length(q)));
  c+=(fract(sin(dot(gl_FragCoord.xy+fract(uTime)*61.,vec2(12.9898,78.233)))*43758.5453)-.5)*.007; o=vec4(c,1.);
}`;
