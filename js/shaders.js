// All GLSL. Pipeline per frame:
//   ripples -> shadow maps -> panorama for reflections -> mirrored view for water -> G-buffer -> ambient occlusion, sun shafts, clouds
//   -> lighting -> water, sky and air -> temporal upscale -> shots, fire and smoke -> bloom -> tone map
import { M } from './palette.js';
const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D; precision highp sampler2DArray; precision highp sampler2DArrayShadow;
`;
export const FULL = HEAD + `
out vec2 vUv;
void main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); vUv=p; gl_Position=vec4(p*2.-1.,0.,1.); }`;
const IDS = Object.entries(M).map(([k, v]) => `#define M_${k} ${v}`).join('\n') + '\n';

// Brightness squeezed into 0..1 and split from colour, so blending and clamping frames behaves.
const ENC = `
vec3 enc(vec3 c){c=c/(1.+max(c.r,max(c.g,c.b)));return vec3(dot(c,vec3(.25,.5,.25)),dot(c,vec3(.5,0,-.5)),dot(c,vec3(-.25,.5,-.25)));}
`, DEC = `
vec3 sane(vec3 y){y.x=clamp(y.x,0.,1.);return y.x>0.?vec3(y.x,clamp(y.yz,-.5,.5)):vec3(0.);} // a broken pixel becomes black for one frame, never for good
vec3 dec(vec3 y){float t=y.x-y.z;vec3 c=vec3(t+y.y,y.x+y.z,t-y.y);c=clamp(c,0.,.999);return c/(1.-max(c.r,max(c.g,c.b)));}
`;

const CAM = `
uniform vec3 uCam,uR,uU,uF; uniform vec4 uP; uniform vec2 uJit,uRes,uOrg;
uniform vec3 uPCam,uPR,uPU,uPF; uniform vec2 uPP;
uniform float uTime; uniform int uFrame,uQ,uBiome; uniform mat4 uVP;
const float WLY=9.72;
float away(float w){return abs(w)<1e-3?1e-3:w;} // a surface touching the lens must not divide by zero
vec2 curUV(vec3 p){vec3 d=p-uCam;return vec2(dot(d,uR)*uP.x,dot(d,uU)*uP.y)/away(dot(d,uF))*.5+.5;}
vec2 prevUV(vec3 p){vec3 d=p-uPCam;return vec2(dot(d,uPR)*uPP.x,dot(d,uPU)*uPP.y)/away(dot(d,uPF))*.5+.5;}
float ign(vec2 p,float k){return fract(52.9829189*fract(dot(p+5.588238*float((uFrame+int(k)*17)&63),vec2(.06711056,.00583715))));}
float hash(vec3 p){p=fract(p*vec3(.1031,.1030,.0973));p+=dot(p,p.yxz+33.33);return fract((p.x+p.y)*p.z);}
float hash1(float n){return fract(sin(n*127.1)*43758.5453);}
float lum(vec3 c){return dot(c,vec3(.3,.6,.1));}
`;
const TEX = `
uniform sampler2DArray uDet; uniform sampler2D uNz,uPal; // surface detail: slope, height, tint; broad noise; colours
vec3 palC(int m){vec3 a=texelFetch(uPal,ivec2(m,0),0).rgb;return a*a;}
float palE(int m){float e=texelFetch(uPal,ivec2(m,1),0).r;return e*e*40.;}
vec4 det(float l,vec2 u){return texture(uDet,vec3(u,l));}
// Detail laid on from above and from the sides, so cliffs are not smeared. Returns height and tint.
vec2 surf(float l,vec3 p,inout vec3 n,vec3 g,float size,float amt){
  vec3 w=pow(abs(g),vec3(5.)); w/=w.x+w.y+w.z; vec4 a=det(l,p.xz/size),b=det(l,p.zy/size),c=det(l,p.xy/size); vec2 A=a.xy*2.-1.,B=b.xy*2.-1.,C=c.xy*2.-1.;
  n=normalize(n+amt*(w.y*vec3(A.x,0.,A.y)+w.x*vec3(0.,B.y,B.x)+w.z*vec3(C.x,C.y,0.))); return a.zw*w.y+b.zw*w.x+c.zw*w.z;
}
float line1(float y){float i=floor(y),f=fract(y);f=f*f*(3.-2.*f);return mix(hash1(i),hash1(i+1.),f);}
// Layered rock. x: shift of the bands here
vec3 strata(vec3 p,float shift,out float hard){
  float y=p.y+shift*8.+(texture(uNz,p.xz/256.).r-.5)*5.+(texture(uNz,p.xz/64.).g-.5)*1.2,t=mod(y,28.);
  #define B(a,b) (smoothstep(a-.12,a+.12,t)-smoothstep(b-.12,b+.12,t))
  vec3 A=palC(M_strataA),Bc=palC(M_strataB),C=palC(M_strataC),D=palC(M_strataD); vec3 c=A; c=mix(c,Bc,B(4.,9.)+B(16.,22.)); c=mix(c,D,B(9.,10.2)+B(22.,24.)*.8); c=mix(c,C,B(10.2,16.)+B(24.,28.));
  float a=line1(y*1.1),b=line1(y*3.7+9.),d=line1(y*9.+3.); hard=a*.55+b*.3+d*.15; return c*(.70+.42*a+.22*b)*(.92+.14*d);
}
`;
const SHADOW = `
uniform sampler2DArrayShadow uSM; uniform mat4 uSL[4]; uniform vec4 uSR; uniform vec3 uSunD,uSunC; // world size of a shadow texel, per map
const vec2 DISK[8]=vec2[8](vec2(-.33,-.94),vec2(.95,-.24),vec2(-.86,.39),vec2(.31,.89),vec2(-.62,-.21),vec2(.38,-.42),vec2(.12,.36),vec2(.72,.61));
float lit(vec3 p){ for(int c=0;c<4;c++){vec3 q=(uSL[c]*vec4(p,1.)).xyz; vec2 a=abs(q.xy-.5); if(max(a.x,a.y)<.485&&q.z<1.)return texture(uSM,vec4(q.xy,float(c),q.z-.0006));} return 1.; }
float shadow(vec3 p,vec3 n,float r,int taps){
  for(int c=0;c<4;c++){
    vec3 q=(uSL[c]*vec4(p+n*uSR[c]*1.6+uSunD*uSR[c]*.8,1.)).xyz; vec2 a=abs(q.xy-.5); float e=max(a.x,a.y); if(e>.485-(c<3?.03*r:0.)||q.z>1.)continue;
    float s=0.,an=r*6.2831853,k=(c==0?2.4:c==1?1.7:1.2)/float(textureSize(uSM,0).x); mat2 m=mat2(cos(an),sin(an),-sin(an),cos(an))*k;
    for(int i=0;i<taps;i++)s+=texture(uSM,vec4(q.xy+m*DISK[i],float(c),q.z)); return s/float(taps);
  }
  return 1.;
}
`;
const SKY = `
uniform vec3 uSkyZ,uSkyH; uniform vec4 uSky2; uniform sampler2D uCloud; // cloud threshold, stars, cosine of the disc's radius, its brightness
const float CB=330.,CT=110.;
vec2 drift(){return uTime*vec2(1.4,.6);}
float cloudAt(vec2 p){return textureLod(uCloud,(p+drift())/2048.,0.).r-uSky2.x;}
vec3 haze(vec3 d){ // air colour along a direction, sun side brighter
  float s=max(dot(d,uSunD),0.),h=max(d.y,0.); vec3 c=mix(uSkyH,uSkyZ,1.-exp(-h*5.2)); return c+uSunC*(pow(s,8.)*.03+pow(s,64.)*.07)*exp(-h*2.);
}
vec3 sky(vec3 d){ // quick version, for reflections
  vec3 c=haze(vec3(d.x,max(d.y,0.),d.z)); if(d.y>.04&&uSky2.x<1.){float k=cloudAt(uCam.xz+d.xz*(CB-uCam.y)/d.y); c=mix(c,uSunC*.26+uSkyH*.62,smoothstep(0.,.12,k)*.85*smoothstep(.04,.2,d.y));} return c;
}
`;
const AMB = `
uniform vec3 uAmbU,uAmbH,uAmbB; // light from overhead, from the horizon, and bounced off the ground
vec3 ambient(vec3 n,float vis){ vec3 s=mix(uAmbH,uAmbU,clamp(n.y*.6+.4,0.,1.)); vec2 h=normalize(uSunD.xz); s*=1.+.28*dot(n.xz,h); return s*vis+uAmbB*(1.-vis)*(.55+.45*clamp(1.-n.y,0.,1.)); }
// Street lamps stand in a regular pattern, so their light can be worked out anywhere without a list of them.
vec3 street(vec3 p,vec3 n){
  vec2 w=p.xz+uOrg; vec3 E=vec3(0.); if(p.y>34.)return E; float c0=floor((w.x+11.5)/32.);
  for(int j=0;j<2;j++){ float cx=c0-1.+float(j)+1.*step(.5,fract((w.x+11.5)/32.)),cm=mod(cx,8.),X=cx*32.; if(cm==1.)continue; bool high=cm==7.; float per=high?14.:40.,y=high?29.3:17.4;
    for(int s=0;s<2;s++)for(int k=0;k<(high?2:3);k++){ float lx=X+(s==0?1.7:7.3),z; if(high)z=(floor((w.y-5.5)/14.)+float(k))*14.+5.5; else{float b=floor(w.y/40.)*40.;z=k==0?b-8.5:k==1?b+17.5:b+31.5;if(k==0&&w.y-b>24.5)z=b+57.5;}
      vec3 l=vec3(lx-w.x,y-p.y,z-w.y); float d2=dot(l,l),q=max(0.,1.-d2/900.); if(q<=0.)continue; float d=sqrt(d2); E+=q*q/(d2+3.)*max(dot(n,l)/d*.85+.15,0.)*(high&&p.y<24.?0.:1.)*smoothstep(-.2,.35,l.y/d); } }
  return E*vec3(1.,.60,.30)*58.;
}
vec3 glow(vec3 p,vec3 n){return vec3(1.,.66,.40)*.085*exp(-max(p.y-12.,0.)/26.)*(1.-.35*n.y)+vec3(.30,.42,.75)*.030*(.6+.4*n.y);} // the city's own light, thrown back by haze and walls

`;
// Every solid thing ends by calling emit(). It either fills the G-buffer or, for the view mirrored in water, shades at once.
const EMIT = `
#ifdef MIRROR
layout(location=0) out vec4 o; uniform float uMirY; uniform vec4 uFog;
#ifdef SHINY
uniform samplerCube uEnv;
#endif
void emit(vec3 a,vec3 n,float vis,float rough,int spec,float em,int type,vec3 p,vec3 old){
  if(p.y<uMirY-.05)discard; float nl=dot(n,uSunD); if(type==2)nl=nl*.6+.4; vec3 E=ambient(n,vis)+uSunC*max(nl,0.)*lit(p+n*.4); if(uBiome==0)E+=street(p,n)+glow(p,n); if(type==1)E+=.2;
  vec3 c=a*(E+em),v=p-uCam; float d=length(v); v/=d;
#ifdef SHINY
  if(spec>0){ vec3 r=reflect(vec3(v.x,v.y,v.z),n); float f=(spec==1?.045:spec==2?.09:.28),F=f+(1.-f)*pow(1.-max(dot(n,-v),0.),5.)*(1.-rough)*(1.-rough); c+=textureLod(uEnv,r,rough*6.).rgb*F; }
#endif
  o=vec4(mix(haze(normalize(vec3(v.x,.015,v.z))),c,exp(-pow(d*uFog.z,1.6))),1.);
}
#else
layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; layout(location=2) out vec4 o2;
// spec: 0 none, 1 weak, 2 varnished, 3 metal, 4 like water, 5 tinted glass   type: 0 ground, 1 craft, 2 leaves, 3 wet ground
void emit(vec3 a,vec3 n,float vis,float rough,int spec,float em,int type,vec3 p,vec3 old){
  o0=vec4(sqrt(clamp(a,0.,1.)),vis); o1=vec4(n*.5+.5,float(type)/3.); o2=vec4(curUV(p)-prevUV(old),em,float(spec)+clamp(rough,0.,.98));
}
#endif
`;
const kinds = (vs, fs, cast) => ({ g: [HEAD + vs, HEAD + fs], r: [HEAD + '#define MIRROR\n' + vs, HEAD + '#define MIRROR\n' + fs], s: [HEAD + '#define CAST\n' + vs, HEAD + '#define CAST\n' + (cast || 'void main(){}')] });
const QR = `vec3 qr(vec4 q,vec3 v){return v+2.*cross(q.xyz,cross(q.xyz,v)+q.w*v);}\n`;

// ------------------------------------------------------------- ground
const WINDOW = `
uniform vec4 uWin; uniform float uFar; // centre and half width of the fine ground; 1 when drawing the coarse ground
void seam(vec3 p,float r){ float b=max(abs(p.x-uWin.x),abs(p.z-uWin.y)),k=clamp((b-uWin.z)/12.+.5,0.,1.); if(uFar<.5?k>r:k<=r)discard; }
`;
export const GROUND = kinds(CAM + `
layout(location=0) in vec3 aP; layout(location=1) in vec4 aN; layout(location=2) in vec4 aW; uniform vec3 uOff; uniform vec2 uCan; uniform float uFar;
out vec3 vW; out vec4 vN; out vec4 vK; out float vC; // vC: distant woods are drawn as a raised, dark canopy
void main(){ vec3 p=aP+uOff; vN=aN; vK=aW; float d=distance(p.xz,uCam.xz); vC=uFar*aW.y*smoothstep(uCan.x,uCan.y,d);
  float b=fract(sin(dot(aP.xz+uOff.xz+uOrg,vec2(12.98,78.23)))*43758.54); p.y+=vC*(5.5+b*5.); vW=p; gl_Position=uVP*vec4(p,1.); }`,
CAM + IDS + TEX + SHADOW + SKY + AMB + EMIT + WINDOW + `
in vec3 vW; in vec4 vN; in vec4 vK; in float vC;
void main(){
  vec3 p=vW; float r=ign(gl_FragCoord.xy,0.);
#ifdef MIRROR
  r=.5;
#endif
  seam(p,r); vec3 g=normalize(vN.xyz),n=g; float vis=vN.w,dist=distance(p,uCam),near=smoothstep(170.,40.,dist),rough=.92,em=0.; int spec=0,type=0; vec3 a;
  vec4 N1=texture(uNz,p.xz/512.),N2=texture(uNz,p.xz/128.),N3=texture(uNz,p.xz/32.); float steep=1.-g.y;
  if(uBiome==3){
    float hard; a=strata(p,vK.x-.5,hard); vec2 q=surf(1.,p,n,g,16.,.75),q2=surf(1.,p,n,g,64.,.45); float cliff=smoothstep(.12,.42,steep+(q2.x-.5)*.2);
    float h2,h3; vec3 dum=strata(p+vec3(0,.22,0),vK.x-.5,h2); n=normalize(n+vec3(0,(hard-h2)*2.2*cliff*near,0)); // ledges
    a*=mix(1.,.62+.62*q.x,.75)*(.85+.3*q2.y); float along=dot(p.xz,normalize(vec2(-g.z,g.x)+1e-4)); a*=mix(1.,.68+.5*smoothstep(.3,.62,texture(uNz,vec2(along/64.,p.y/420.)).b),cliff*.8); // dark streaks run down the walls
    vec3 sn=g; vec2 s=surf(2.,p,sn,g,8.,.5); vec3 sand=palC(p.y<14.?M_dune:M_strataC)*(.78+.34*s.x)*(.85+.3*N2.g); a=mix(sand,a,cliff); n=normalize(mix(sn,n,cliff)); a=mix(a,palC(M_scrub)*.55,(1.-cliff)*smoothstep(.62,.8,N3.r*.6+N2.b*.5)*.55*step(12.5,p.y));
    float wet=smoothstep(11.6,9.9,p.y+N3.r*.8); a*=mix(vec3(1.),vec3(.45,.42,.4),wet); vis*=.72+.28*mix(1.,hard*1.5,cliff);
  }else if(uBiome==4){
    vec3 sn=g; vec2 s=surf(3.,p,sn,g,16.,.35),s2=surf(3.,p,sn,g,64.,.35); vec3 snow=vec3(.80,.85,.92)*(.90+.12*s.x)*(.92+.14*N2.r); a=snow; n=sn; rough=.62; spec=1;
    vec3 in_=g; vec2 c=surf(4.,p,in_,g,16.,.7),c2=surf(1.,p,in_,g,32.,.55); float wall=smoothstep(.16,.44,steep+(c2.x-.5)*.3); vec3 ice=mix(palC(M_iceDeep)*1.25,mix(palC(M_iceBlue),palC(M_ice)*1.12,smoothstep(10.,30.,p.y+c2.y*8.)),smoothstep(8.,13.5,p.y+c.x*2.)); ice=mix(ice,vec3(.80,.88,.95),smoothstep(.55,.85,c.y)*.5+.25*smoothstep(.3,.9,g.y)); ice*=.8+.35*c.x;
    a=mix(a,ice,wall); n=normalize(mix(n,in_,wall)); rough=mix(rough,.24,wall); em=wall*.10; float thin=smoothstep(11.6,9.9,p.y); a=mix(a,palC(M_iceBlue),thin*.75); if(p.y<WLY)a=mix(palC(M_seabed),palC(M_iceDeep),smoothstep(3.5,9.7,p.y));
  }else{ // valley and lake
    bool lk=uBiome==2; vec3 gn=g; vec2 s=surf(0.,p,gn,g,8.,.55*near+.12),s2=surf(0.,p,gn,g,64.,.4); vec3 G=mix(palC(M_grass),palC(M_meadow),clamp(vK.z*.8+N2.g*.5-.15,0.,1.))*vec3(.82,.80,.72); G=mix(G,vec3(.36,.33,.10),smoothstep(.52,.85,N1.b*.55+N2.r*.55)*.5); G*=(.58+.62*s.x)*(.80+.38*N3.g)*(.88+.24*s2.y);
    G=mix(G,vec3(.075,.085,.030)*(.7+.6*s.x),clamp(vK.y*1.15-.15+(N3.r-.5)*.5,0.,1.)*.85*(1.-vC)); G=mix(G,palC(M_pine)*vec3(.95,.85,.7)*(.5+.75*N3.r),smoothstep(.05,.5,vC)); a=G; n=gn;
    vec3 rn=g; vec2 k=surf(1.,p,rn,g,16.,.8),k2=surf(1.,p,rn,g,64.,.5); vec3 R=palC(M_stone)*(.46+.62*k.x)*(.78+.4*k2.y)*mix(vec3(1.04,1.,.94),vec3(.92,.98,1.04),N2.b); float hi=smoothstep(54.,70.,p.y+N2.r*10.),rock=smoothstep(.30-.14*hi,.44-.12*hi,steep+(k2.x-.5)*.30+(k.x-.5)*.12)*(1.-smoothstep(.0,.4,vC)); rock=max(rock,hi*.65*smoothstep(.35,.6,k2.x+N3.g*.3));
    a=mix(a,R,rock); n=normalize(mix(n,rn,rock)); vis*=mix(1.,.65+.45*k.x,rock);
    if(!lk){ float w=vK.x; if(w>.01){ vec2 u=p.xz; float row=sin(u.x*4.2)*.5+.5,tr=smoothstep(.12,.0,abs(fract(u.x/6.)-.5)-.40)*0.+smoothstep(.93,.97,abs(fract(u.x/8.)*2.-1.)); vec3 W=palC(M_wheat)*mix(vec3(.62,.58,.5),vec3(1.02),row*near+.5*(1.-near))*(.8+.35*N3.r)*(.8+.3*s.x); W=mix(W,palC(M_soil)*.7,tr*.7*near); a=mix(a,W,smoothstep(.35,.65,w)); }
      float gr=smoothstep(11.9,10.9,p.y+(N3.r-.5)*1.6); vec3 pn=g; vec2 pb=surf(2.,p,pn,g,4.,.7); a=mix(a,palC(M_gravel)*(.42+.62*pb.x),gr); n=normalize(mix(n,pn,gr)); a*=mix(1.,.62,smoothstep(10.35,9.6,p.y)); if(p.y<WLY)a=palC(M_bed)*(.38+.5*pb.x)*(.8+.4*N3.g);
      float sn=smoothstep(66.,73.,p.y+(N2.g-.5)*22.+(k.x-.5)*8.)*smoothstep(.62,.38,steep); a=mix(a,vec3(.84,.88,.94)*(.9+.12*s.x),sn); n=normalize(mix(n,g,sn*.7)); rough=mix(rough,.6,sn);
    }else{ float sd=smoothstep(13.2,11.7,p.y+(N3.r-.5)*2.); vec3 pn=g; vec2 pb=surf(2.,p,pn,g,8.,.45); vec3 S=palC(M_sand)*(.74+.28*pb.x)*(.92+.12*N2.r); a=mix(a,S,sd*(1.-rock*.8)); n=normalize(mix(n,pn,sd*(1.-rock))); a*=mix(vec3(1.),vec3(.70,.64,.55),smoothstep(10.4,9.8,p.y)*sd);
      if(p.y<WLY){ vec3 bed=mix(palC(M_bedDeep),palC(M_sandWet),smoothstep(3.,8.6,p.y+(N3.g-.5)*2.5)); a=bed*(.72+.34*pb.x)*mix(1.,.45,smoothstep(.56,.72,N2.b*.6+N3.r*.45)*smoothstep(9.,6.5,p.y)); } }
  }
  float sc=vK.w; if(sc>.01){ float q=smoothstep(.15,.75,sc+(N3.b-.5)*.4+(det(1.,p.xz/8.).z-.5)*.5); a=mix(a,vec3(.018,.015,.013),q*.9); rough=.95; }
  emit(a,n,vis,rough,spec,em,type,p,p);
}`, CAM + WINDOW + `in vec3 vW; void main(){ seam(vW,.5); }`);

// ------------------------------------------------------------- city blocks: streets and facades drawn from numbers
export const BLOCK = kinds(CAM + `
layout(location=0) in vec4 aA; layout(location=1) in vec4 aB; layout(location=2) in vec4 aC; uniform vec3 uOff; out vec3 vW,vB; flat out vec4 vI; flat out vec4 vS; flat out int vK,vF;
void main(){ int k=gl_VertexID,f=k/6,j=k%6; vec2 q=j==0?vec2(0):j==1||j==3?vec2(1,0):j==2||j==5?vec2(0,1):vec2(1); if((f<2||f>3)==((f&1)==0))q=q.yx;
  float s=float(f&1); vec3 c=f<2?vec3(s,q):f<4?vec3(q.x,s,q.y):vec3(q,s); vB=c*aB.xyz; vec3 p=aA.xyz+vB+uOff; vW=p; vI=aC; vS=aB; vK=int(aA.w+.5); vF=f; gl_Position=uVP*vec4(p,1.); }`,
CAM + IDS + TEX + SHADOW + SKY + AMB + EMIT + `
in vec3 vW,vB; flat in vec4 vI; flat in vec4 vS; flat in int vK,vF;
float hsh(int x,int z,int s){uint n=uint(x*374761393+z*668265263+s*1274126177);n=(n^(n>>13))*1274126177u;n=(n^(n>>15))*0x85ebca6bu;return float(n^(n>>16))/4294967296.;}
float span(float x,float a,float b,float w){return clamp((min(x+w*.5,b)-max(x-w*.5,a))/w,0.,1.);} // how much of a pixel w wide falls between a and b
float dash(float x,float per,float len,float w){float f=mod(x,per);return max(span(f,0.,len,w),span(f-per,0.,len,w));}
void main(){
  vec3 p=vW,n=vec3(0.); n[vF/2]=(vF&1)==1?1.:-1.; vec3 g=n; float dist=distance(p,uCam),vis=.5+.5*n.y,rough=.8,em=0.; int spec=1,type=0; vec3 a; vec2 w=p.xz+uOrg; vec4 N2=texture(uNz,w/128.),N3=texture(uNz,w/32.); float hy=smoothstep(12.,62.,p.y); vis*=.35+.65*hy;
  vec2 fw=fwidth(w)+1e-4; int m=int(vI.x+.5);
  if(vK==3){ a=palC(m); em=palE(m); emit(a,n,1.,.5,0,em,0,p,p); return; }
  if(vK==0&&vF/2!=1){ // facade
    float sd=vS.w*977.+float(vF)*13.,L=vF<2?vS.z:vS.x,u=vF<2?vB.z:vB.x,v=p.y-12.,st=vI.x; int wall=int(vI.z+.5);
    float fl=2.,bw=st<.5?1.6:st<1.5?1.25:1.5,nb=max(1.,floor((L-1.)/bw)),b=(u-.5)/(L-1.)*nb,f=v/fl; vec2 e=vec2(fwidth(b),fwidth(f))+1e-4,id=vec2(floor(b),floor(f)),q=fract(vec2(b,f));
    vec4 r=st<.5?vec4(.03,.97,.30,.88):st<1.5?vec4(.20,.80,.10,.94):vec4(.05,.95,.08,.94); float cover=span(q.x,r.x,r.y,e.x)*span(q.y,r.z,r.w,e.y); if(b<0.||b>nb||v>vB.y+1e3)cover=0.; float mull=st<.5?1.-.5*span(abs(q.x-.5),0.,.03,e.x):1.; cover*=mull;
    vec4 dn=det(6.,vec2(u,p.y)/8.); a=palC(wall)*(.72+.4*dn.z)*(.8+.35*N3.r); vec2 wd=dn.xy*2.-1.; vec3 T=vF<2?vec3(0,0,1):vec3(1,0,0); n=normalize(n+(T*wd.x+vec3(0,wd.y,0))*.25); a*=1.-.35*span(q.y,.0,.06,e.y); // floor joints
    float far=smoothstep(.35,1.1,max(e.x,e.y)),grp=st<.5?floor(id.x/5.):st<1.5?floor(id.y/7.):floor(id.x/2.); float h1=hash(vec3(grp,st<1.5&&st>.5?id.x:id.y,sd)),h2=hash(vec3(id,sd+3.)),h3=hash(vec3(id.yx,sd+7.)); float on=step(h1,vI.y*.92)*step(h2,.80)+step(.965,h3);
    float shop=step(v,3.9)*step(hash(vec3(floor(id.x/4.),1.,sd)),.65); on=max(on,shop); float hue=hash(vec3(grp,id.y,sd+11.)); vec3 warm=hue<.62?vec3(1.,.60,.29):hue<.88?vec3(1.,.74,.47):vec3(.74,.86,1.);
    on=min(on,1.); float lampY=mix(.45,1.2,smoothstep(r.z,r.w,q.y))*(.25+1.1*h3*h3+.35*h2); if(h3>.7)lampY*=1.-.75*smoothstep(.5,.55,q.y); // blinds
    lampY*=.82+.36*det(1.,vec2(b,f)*.37+h2).z; bool crown=vI.w>.5&&vB.y>vS.y-6.; if(crown){on=1.;lampY=1.25;warm=vec3(1.,.70,.42);}
    float slit=st>1.5?span(u-L*.5,-.75,.75,fwidth(u)+1e-4)*step(2.,v):0.; float lit_=mix(on*lampY,vI.y*.36,far*(crown?0.:1.)); vec3 lc=mix(warm,vec3(1.,.66,.37),far); float ec=cover*lit_*1.9; vec3 glass=vec3(.012,.018,.028);
    float dark=cover*(1.-min(1.,on)); a=mix(a,glass,cover); vec3 E=lc*ec+vec3(1.,.72,.46)*slit*4.2; float mx=max(E.x,max(E.y,E.z)); if(mx>.02){ a=mix(a,E/mx,clamp(mx*3.,0.,1.)); em=mx; }
    rough=mix(.75,.07,dark); n=normalize(mix(n,g+T*(h2-.5)*.018+vec3(0,(h3-.5)*.018,0),cover)); if(dark>.5)spec=2; emit(a,n,vis,rough,spec,em,type,p,p); return;
  }
  if(vK==0||vK==2){ // roofs, walls, machinery
    if(vK==0)m=M_wallB; vec2 s=surf(6.,p,n,g,8.,.35); a=palC(m)*(.62+.5*s.x)*(.75+.4*N3.g); if(vF==3){a*=.75;rough=.6;} if(m==M_seabed)a=palC(m); emit(a,n,vis,rough,1,0.,0,p,p); return; }
  if(vF!=3){ vec2 s=surf(6.,p,n,g,8.,.4); a=palC(M_wallC)*(.45+.45*s.x); a*=mix(1.,.5,smoothstep(12.,9.7,p.y)); emit(a,n,vis,.7,1,0.,0,p,p); return; }
  // streets
  ivec2 c=ivec2(floor(w.x/32.),floor(w.y/40.)); float lx=w.x-float(c.x)*32.,lz=w.y-float(c.y)*40.; int cm=c.x&7; bool deck=vK==4,road=lx<9.,crs=lz<9.; float pw=max(fw.x,fw.y); vec2 s=surf(6.,p,n,g,4.,.3); float wetK=1.;
  vec3 asph=vec3(.020,.022,.026)*(.7+.6*s.x)*(.8+.4*N3.r),pave=palC(M_pavement)*(.5+.4*s.x)*(.8+.35*N3.g),paint=vec3(.42,.42,.40); type=3; a=asph;
  if(cm==1&&lx<10.&&!deck){ a=pave; vec2 t=fract(w*.8); a*=1.-.3*max(span(t.x,0.,.05,pw),span(t.y,0.,.05,pw)); rough=.5; wetK=.6; }
  else if(deck){ float k=span(abs(lx-4.5),0.,.08,fw.x)*dash(w.y,6.,3.,fw.y)+span(abs(lx-4.5),3.3,3.42,fw.x); a=mix(a,paint,k*.8); rough=.4; }
  else if(road||crs){
    bool X=road&&crs; float r=road?lx:lz,t=road?w.y:w.x,rw=road?fw.x:fw.y,tw=road?fw.y:fw.x,walk=r<1.||r>8.?1.:0.; if(X)walk=0.;
    if(walk>.5){ a=pave; vec2 q=fract(w*1.); a*=1.-.3*max(span(q.x,0.,.05,pw),span(q.y,0.,.05,pw)); a*=1.-.4*(span(r,.9,1.,rw)+span(r,8.,8.1,rw)); rough=.55; wetK=.55; }
    else if(!X){ float k=span(abs(r-4.5),0.,.07,rw)*dash(t,5.,2.4,tw); float e=road?lz-9.:lx-9.,E=road?40.-lz:32.-lx; float zeb=max(span(e,.5,2.3,tw),span(E,.5,2.3,tw))*dash(r-1.1,.9,.48,rw); k*=step(3.2,e)*step(3.2,E); k=max(k,zeb); k=max(k,max(span(e,3.,3.25,tw)*step(4.5,r),span(E,3.,3.25,tw)*step(r,4.5))); a=mix(a,paint,k*.78*(.7+.3*s.x)); rough=.36; }
    else rough=.34;
    if(N2.r>.5&&walk<.5)a=mix(a,asph*.5,.6*step(.5,hash(vec3(floor(w/vec2(4.5,7.)),2.)))); // patched tarmac
  }else{ vec2 bq=vec2(lx-9.,lz-9.); a=pave*.8; rough=.6; wetK=.5;
    if(hsh(c.x,c.y,300)>=.88){ float d=length(bq-vec2(11.5,15.5)); vec3 gn=g; vec2 k=surf(0.,p,gn,g,4.,.5); vec3 lawn=palC(M_garden)*(.5+.8*k.x); float path=min(abs(d-9.),min(abs(bq.x-11.5),abs(bq.y-15.5))); a=mix(pave*1.1,lawn,smoothstep(.75,.85,path)); if(path>.8)n=gn; type=path>.8?0:3; rough=path>.8?.9:.5;
      if(d<7.5){a=palC(M_wallC)*(.6+.4*s.x);type=3;rough=.4;} if(d<6.6){ a=vec3(.004,.010,.014); n=vec3(0,1,0); rough=.02; emit(a,n,vis,rough,4,0.,3,p,p); return; } }
    else{ vec2 q=fract(w*.5); a*=1.-.3*max(span(q.x,0.,.03,pw),span(q.y,0.,.03,pw)); } }
  float pud=smoothstep(.50,.66,texture(uNz,w/64.).r*.6+N3.g*.45)*wetK; rough=mix(rough,.03,pud); a*=mix(1.,.55,pud); n=normalize(mix(n,vec3(0,1,0),pud)); emit(a,n,vis,rough,pud>.45?4:2,0.,type,p,p);
}`);

// ------------------------------------------------------------- trees, houses, boats: one mesh, many places
export const PROP = kinds(CAM + `
layout(location=0) in vec3 aP; layout(location=1) in vec4 aN; layout(location=2) in uvec4 aM; layout(location=3) in vec4 aI; layout(location=4) in vec4 aJ; // place and width, then turn, seed, height, drive
out vec3 vW,vL,vN,vO; flat out ivec2 vM2; out float vS,vD; flat out float vSeed;
void main(){ float c=cos(aJ.x),s=sin(aJ.x); vec3 q=aP*vec3(aI.w,aJ.z,aI.w),n=aN.xyz/vec3(aI.w,aJ.z,aI.w); if(aJ.z!=aI.w)n.y*=1.6; vL=q; vec3 p=vec3(c*q.x+s*q.z,q.y,c*q.z-s*q.x)+aI.xyz; vN=vec3(c*n.x+s*n.z,n.y,c*n.z-s*n.x); vS=aN.w; vM2=ivec2(aM.xy); vD=float(aM.z)-128.; vSeed=aJ.y; vO=p-vec3(0,0,aJ.w); vW=p; gl_Position=uVP*vec4(p,1.); }`,
CAM + IDS + TEX + SHADOW + SKY + AMB + EMIT + `
in vec3 vW,vL,vN,vO; flat in ivec2 vM2; in float vS,vD; flat in float vSeed;
void main(){
  int m=vD<0.&&vM2.y>0?vM2.y:vM2.x; vec3 p=vW,g=normalize(vN),n=g; vec3 a=palC(m); vec4 q0=texelFetch(uPal,ivec2(m,0),0),q1=texelFetch(uPal,ivec2(m,1),0); float rough=q0.a,em=palE(m),dist=distance(p,uCam),near=smoothstep(150.,30.,dist),vis=(.5+.5*n.y)*mix(.45,1.,vS); int spec=q1.g>.5?3:q1.b>.2?5:q1.b>.12?2:q1.b>.03?1:0,type=0;
  if(m==M_pine||m==M_leaf||m==M_scrub||m==M_garden){
    vec4 f=det(5.,vec2(vL.x+vL.z*.7,vL.y*1.3-vL.z*.7)/(m==M_pine?3.:4.)); float rim=1.-abs(dot(g,normalize(uCam-p))),cut=mix(m==M_pine?.40:.36+.34*smoothstep(.45,1.,rim),0.,smoothstep(60.,170.,dist))*(m==M_pine?.35+.65*vS:1.); if(f.z<cut)discard; vec2 d=f.xy*2.-1.; n=normalize(n+vec3(d.x,d.y*.5,d.y)*.8*near); type=2;
    float v=fract(vSeed*7.31); a*=m==M_pine?mix(vec3(.62,.74,.62),vec3(1.35,1.12,.72),v*v):m==M_leaf?(v<.45?mix(vec3(.30,.62,.42),vec3(.62,.85,.5),v*2.2):mix(vec3(.95,.9,.6),vec3(1.0,.52,.30),(v-.45)*1.8)):mix(vec3(.75),vec3(1.15),v); a*=mix(.32,1.12,vS)*(.62+.62*f.z); vis=(.35+.65*(.5+.5*n.y))*mix(.35,1.,vS); rough=.8; spec=0; }
  else if(m==M_strataA){ float hard; a=strata(p,texture(uNz,p.xz/512.).b-.5,hard); vec2 q=surf(1.,p,n,g,16.,.8); a*=.6+.65*q.x; a=mix(a,palC(M_strataC)*(.8+.3*q.x),smoothstep(.55,.85,g.y)); vis*=.75+.25*hard; }
  else if(m==M_stone){ vec2 q=surf(1.,p,n,g,8.,.8); a=(uBiome==3?palC(M_strataB)*.9:palC(M_stone)*.85)*(.45+.75*q.x)*mix(.8,1.15,vSeed); if(uBiome!=3)a=mix(a,vec3(.12,.16,.05),smoothstep(.55,.9,g.y)*smoothstep(.45,.7,q.y)); }
  else if(m==M_gravel){ vec2 u=abs(g.x)>.7?p.zy:abs(g.y)>.7?p.xz:p.xy; u/=vec2(1.5,.62); float rw=floor(u.y); u.x+=mod(rw,2.)*.5; vec2 q=abs(fract(u)-.5); float j=smoothstep(.5,.44,q.x)*smoothstep(.5,.40,q.y),h=hash(vec3(floor(u),rw)); vec2 s=surf(1.,p,n,g,8.,.5); a*=mix(1.,mix(.55,1.,j),near)*(.62+.25*h*near+.35*s.x)*.72; }
  else if(m==M_slate){ float r=fract(p.y*2.6); a*=(.7+.5*r)*(.75+.5*hash(vec3(floor(p.y*2.6),floor(p.z*1.4+floor(p.y*2.6)*.5),1.))); }
  else if(m==M_plaster||m==M_white||m==M_module){ vec2 s=surf(6.,p,n,g,8.,.12); a*=.86+.18*s.x; }
  else if(m==M_wood){ a*=.55+.6*det(1.,vec2(vL.x+vL.z,vL.y*.25)/2.).z; }
  if(m==M_window&&uBiome!=0){ a=vec3(1.,.72,.42); em=.8; rough=.1; }
  emit(a,n,vis,rough,spec,em,type,p,vO);
}`, CAM + `uniform sampler2DArray uDet; in vec3 vL; flat in ivec2 vM2; in float vS; void main(){ int vM=vM2.x; if((vM==${M.pine}||vM==${M.leaf}||vM==${M.scrub}||vM==${M.garden})&&texture(uDet,vec3(vec2(vL.x+vL.z*.7,vL.y*1.3-vL.z*.7)/(vM==${M.pine}?3.:4.),5.)).z<(vM==${M.pine}?.36*(.35+.65*vS):.44))discard; }`);

// ------------------------------------------------------------- craft and the pieces they break into
// A piece is the whole hull, cut down to the part it owns. What is left of a hull is kept as a small block of
// numbers, read here with smooth filtering and roughened with noise, so holes and breaks look torn.
const CUT = `
uniform sampler3D uMod,uN3; uniform vec3 uBase,uDim,uCrop; uniform float uTorn;
float left(vec3 q){ vec3 c=clamp(q-uCrop,vec3(.5),uDim-.5); vec3 o=q-uCrop; if(any(lessThan(o,vec3(-.6)))||any(greaterThan(o,uDim+.6)))return -1.; return texture(uMod,(uBase+c)/vec3(textureSize(uMod,0))).r-.5+(texture(uN3,q*.11).r-.5)*.42+(texture(uN3,q*.37).g-.5)*.2; }
`;
export const CRAFT = kinds(CAM + QR + `
layout(location=0) in vec3 aP; layout(location=1) in vec4 aN; layout(location=2) in uvec4 aM; uniform vec4 uPos,uPos0,uRot,uRot0; uniform vec3 uCom; // position and scale, the same a frame ago
out vec3 vW,vL,vO,vN,vG; flat out ivec2 vM2; out float vS,vD;
void main(){ vec3 l=(aP-uCom)*uPos.w; vL=aP; vG=aN.xyz; vN=qr(uRot,aN.xyz); vS=aN.w; vM2=ivec2(aM.xy); vD=float(aM.z)-128.; vW=uPos.xyz+qr(uRot,l); vO=uPos0.xyz+qr(uRot0,l); gl_Position=uVP*vec4(vW,1.); }`,
'#define SHINY\n' + CAM + IDS + TEX + SHADOW + SKY + AMB + EMIT + CUT + `
in vec3 vW,vL,vO,vN,vG; flat in ivec2 vM2; in float vS,vD; uniform vec4 uLook; // flash, glow, half width, cells per panel
float edge(vec2 u,vec2 s,float w){ u/=s; float r=floor(u.y); u.x+=hash1(r*3.1+s.x)*.8; vec2 f=fract(u),d=min(f,1.-f)*s; return min(d.x,d.y)/w; }
void main(){
  int m=vD<0.&&vM2.y>0?vM2.y:vM2.x; vec3 n=normalize(vN),a=palC(m); vec4 q0=texelFetch(uPal,ivec2(m,0),0),q1=texelFetch(uPal,ivec2(m,1),0); float rough=q0.a,em=palE(m)*uLook.y,vis=1.; int spec=q1.g>.5?3:q1.b>.2?5:q1.b>.12?2:q1.b>.03?1:0; float e=1.;
  if(uTorn>.5){ e=left(vL); if(e<0.)discard; }
#ifdef MIRROR
  bool in_=gl_FrontFacing;
#else
  bool in_=!gl_FrontFacing;
#endif
  if(in_&&uTorn>.5){ n=-n; vec3 r=fract(vL*.5); float rib=step(.8,max(r.x,r.z)); a=vec3(.035,.032,.03)*(1.+rib*1.5); rough=.7; spec=1; em=0.; float hot=texture(uN3,vL*.09+vec3(0,uTime*.02,0)).r; if(uLook.y>.01){ float k=smoothstep(.56,.80,hot); a=mix(a,vec3(1.,.30,.06),k); em=k*2.6; } vis=.35; }
  else{
    if(em<=0.&&m!=M_canopy){ // plating: seams, slight differences between panels, wear
      vec3 g=abs(vG); vec3 c=vec3(abs(vL.x-uLook.z),vL.yz); float s=uLook.w; vec2 u=g.y>g.x&&g.y>g.z?c.xz:g.x>g.z?c.zy:c.xy; float px=length(fwidth(u))*.7+1e-3,w=max(.042*s*.2,px); float k=edge(u+.37,vec2(s*1.5,s),w),k2=edge(u.yx+7.1,vec2(s*2.7,s*.62),w); float ln=(1.-smoothstep(.45,1.1,min(k,k2)))*min(1.,.055*s*.2/px*1.6);
      vec2 id=floor((u+.37)/vec2(s*1.5,s)); float t=hash(vec3(id,float(m))); a*=(.92+.13*t)*(1.-.50*ln); rough=clamp(rough+(t-.5)*.10+ln*.3,.05,.95); float gr=texture(uN3,vL*.045).r; a*=.90+.18*gr; rough+=(gr-.5)*.12;
      float back=smoothstep(.62,.42,vL.z/60.+gr*.2); a*=1.-.05*back; }
    vis=mix(.30,1.,vS); if(uTorn>.5){ float b=smoothstep(.30,.02,e+(texture(uN3,vL*.21).g-.5)*.16); if(b>0.){ a=mix(a,vec3(.012,.011,.010),b); rough=mix(rough,.95,b); em*=1.-b; float k=smoothstep(.055,.0,e)*uLook.y; if(k>0.){ a=mix(a,vec3(1.,.34,.07),k); em=max(em,k*4.); } } }
  }
  vis*=.5+.5*n.y; float fl=uLook.x; a=mix(a,vec3(1.),fl*.8); em=mix(em,3.,fl); emit(a,n,vis,rough,spec,em,1,vW,vO);
}`, CAM + CUT + `in vec3 vL; void main(){ if(uTorn>.5&&left(vL)<0.)discard; }`);

// ------------------------------------------------------------- splinters and rubble
export const CHIP = kinds(CAM + QR + `
layout(location=0) in vec4 aP; layout(location=1) in vec4 aQ; layout(location=2) in vec4 aC; layout(location=3) in vec4 aV; flat out vec4 vC; out vec3 vW; flat out vec3 vV;
float h(float n){return fract(sin(n*91.7+aV.w*13.1)*43758.5453)-.5;}
void main(){ int k=gl_VertexID,f=k/6,j=k%6; vec2 q=j==0?vec2(0):j==1||j==3?vec2(1,0):j==2||j==5?vec2(0,1):vec2(1); if((f<2||f>3)==((f&1)==0))q=q.yx;
  float s=float(f&1); vec3 c=f<2?vec3(s,q):f<4?vec3(q.x,s,q.y):vec3(q,s); float id=c.x+c.y*2.+c.z*4.; c=(c-.5)*.8+vec3(h(id),h(id+8.),h(id+16.))*.62; c*=vec3(1.15+h(30.)*.9,.42+h(31.)*.6,.9+h(32.)*.8); // no two alike
  vec3 p=aP.xyz+qr(aQ,c*aP.w*smoothstep(4.,16.,length(aP.xyz-uCam))); vC=aC; vV=aV.xyz; vW=p; gl_Position=uVP*vec4(p,1.); }`,
CAM + IDS + TEX + SHADOW + SKY + AMB + EMIT + `
flat in vec4 vC; in vec3 vW; flat in vec3 vV; void main(){ vec3 n=normalize(cross(dFdx(vW),dFdy(vW))); if(dot(n,vW-uCam)>0.)n=-n; emit(vC.rgb,n,.5+.5*n.y,.7,1,vC.a,0,vW,vW-vV); }`);

// ------------------------------------------------------------- made once at start-up: surface detail, broad noise, solid noise
const TILE = `
float h2(vec2 p,float s){return fract(sin(dot(p,vec2(127.1,311.7))+s*17.3)*43758.5453);}
vec2 g2(vec2 p,float s){float a=h2(p,s)*6.2831853;return vec2(cos(a),sin(a));}
float gd(vec2 i,vec2 f,vec2 o,float per,float s){return dot(g2(mod(i+o,per),s),f-o);}
float gn(vec2 p,float per,float s){vec2 i=floor(p),f=fract(p),u=f*f*f*(f*(f*6.-15.)+10.);
  return mix(mix(gd(i,f,vec2(0),per,s),gd(i,f,vec2(1,0),per,s),u.x),mix(gd(i,f,vec2(0,1),per,s),gd(i,f,vec2(1),per,s),u.x),u.y)*1.5;}
float fb(vec2 u,float f,int o,float s){float a=.5,r=0.;for(int i=0;i<o;i++){r+=a*gn(u*f,f,s+float(i));f*=2.;a*=.5;}return r;}
float rg(vec2 u,float f,int o,float s){float a=.5,r=0.;for(int i=0;i<o;i++){r+=a*(1.-abs(gn(u*f,f,s+float(i)))*2.);f*=2.;a*=.5;}return r;}
vec3 wl(vec2 u,float f,float s){vec2 p=u*f,i=floor(p),q=fract(p);float a=9.,b=9.,id=0.;for(int y=-1;y<2;y++)for(int x=-1;x<2;x++){vec2 o=vec2(x,y),c=mod(i+o,f),d=o+vec2(h2(c,s),h2(c,s+5.))-q;float l=dot(d,d);if(l<a){b=a;a=l;id=h2(c,s+9.);}else b=min(b,l);}return vec3(sqrt(a),sqrt(b),id);}
`;
export const BAKE = HEAD + TILE + `
in vec2 vUv; out vec4 o; uniform int uL;
float H(vec2 u){
  if(uL==0){vec2 w=u+.012*vec2(fb(u,8.,3,3.),fb(u,8.,3,7.)); return .5+.45*fb(w,12.,4,1.)+.30*gn(vec2(w.x*150.,w.y*60.),1e4,2.)*0.+.34*fb(w,48.,3,5.);}
  if(uL==1){vec2 w=u+.03*vec2(fb(u,4.,4,3.),fb(u,4.,4,7.)); vec3 a=wl(w,5.,1.),b=wl(w,13.,2.); return .30+.20*smoothstep(0.,.16,a.y-a.x)+.12*smoothstep(0.,.14,b.y-b.x)+.16*a.z+.08*b.z+.28*fb(w,6.,6,4.)+.16*(rg(w,10.,4,8.)-.5);}
  if(uL==2){vec3 a=wl(u,46.,1.),b=wl(u,90.,3.); return .38+.26*(1.-smoothstep(.1,.62,a.x))*(.5+a.z)+.14*(1.-smoothstep(.1,.6,b.x))+.30*fb(u,10.,5,2.);}
  if(uL==3){vec2 w=u+.02*vec2(fb(u,4.,3,3.),fb(u,4.,3,7.)); return .5+.55*fb(vec2(w.x,w.y),5.,5,1.)+.10*fb(w,64.,2,6.);}
  if(uL==4){vec2 w=u+.02*vec2(fb(u,5.,3,3.),fb(u,5.,3,7.)); vec3 a=wl(w,4.,2.),b=wl(w,11.,4.); return .42+.22*smoothstep(0.,.05,a.y-a.x)+.10*smoothstep(0.,.05,b.y-b.x)+.12*a.z+.3*fb(w,7.,5,3.);}
  if(uL==5){vec3 a=wl(u+.01*fb(u,16.,2,1.),18.,1.),b=wl(u,34.,3.); return .18+.50*(1.-smoothstep(.0,.72,a.x))+.34*(1.-smoothstep(.0,.7,b.x))+.22*fb(u,8.,3,2.);}
  if(uL==6)return .5+.30*fb(u,8.,6,1.)+.12*(wl(u,60.,2.).z-.5)+.16*fb(u,64.,2,3.);
  return .5+.5*fb(u+.03*vec2(fb(u,3.,2,9.),fb(u,3.,2,4.)),6.,4,1.);
}
void main(){ float e=1./1024.; vec2 u=vUv; float h=H(u),k=uL==1?.045:uL==2?.012:uL==4?.03:uL==5?.02:uL==0?.022:uL==3?.03:uL==6?.012:.05; vec2 d=vec2(H(u+vec2(e,0))-H(u-vec2(e,0)),H(u+vec2(0,e))-H(u-vec2(0,e)))/(2.*e)*k; d=-d/(1.+length(d)); o=vec4(d*.5+.5,clamp(h,0.,1.),clamp(.5+.7*fb(u,uL==1?3.:5.,4,21.),0.,1.)); }`;
export const BAKE_NZ = HEAD + TILE + `in vec2 vUv; out vec4 o; void main(){ o=clamp(.5+vec4(fb(vUv,4.,6,1.),fb(vUv,6.,6,11.),fb(vUv,5.,6,23.),fb(vUv,8.,4,37.))*.95,0.,1.); }`;
export const BAKE_N3 = HEAD + `
in vec2 vUv; out vec4 o; uniform float uZ; vec3 h3(vec3 p){p=vec3(dot(p,vec3(127.1,311.7,74.7)),dot(p,vec3(269.5,183.3,246.1)),dot(p,vec3(113.5,271.9,124.6)));return fract(sin(p)*43758.5453);}
float gn(vec3 p,float per){vec3 i=floor(p),f=fract(p),u=f*f*(3.-2.*f);float r=0.;for(int k=0;k<8;k++){vec3 c=vec3(k&1,(k>>1)&1,k>>2);vec3 g=h3(mod(i+c,per))*2.-1.;vec3 w=mix(1.-u,u,c);r+=w.x*w.y*w.z*dot(g,f-c);}return r;}
float wl(vec3 p,float per){vec3 i=floor(p),f=fract(p);float a=9.;for(int k=0;k<27;k++){vec3 c=vec3(k%3,(k/3)%3,k/9)-1.;vec3 d=c+h3(mod(i+c,per)+.5)-f;a=min(a,dot(d,d));}return sqrt(a);}
void main(){ vec3 p=vec3(vUv,uZ); float a=0.,w=.5,f=4.; for(int i=0;i<4;i++){a+=w*gn(p*f,f);f*=2.;w*=.5;} float c=1.-min(1.,wl(p*4.,4.)),d=1.-min(1.,wl(p*8.,8.)),e=1.-min(1.,wl(p*16.,16.)); o=vec4(clamp(.5+a*1.1,0.,1.),clamp(d*.65+e*.35,0.,1.),clamp(c*.6+d*.28+e*.12,0.,1.),1.); }`;

// ------------------------------------------------------------- screen-space passes before lighting
const DEPTH = `
uniform sampler2D gD; float wOf(float z){return uP.w/(z*2.-1.-uP.z);}
vec3 rayOf(vec2 uv){vec2 n=uv*2.-1.+uJit;return uF+uR*n.x/uP.x+uU*n.y/uP.y;}
`;
export const OCCLUDE = HEAD + CAM + DEPTH + `
uniform sampler2D g1; out vec4 o; // how much nearby surfaces shut out the sky
void main(){ ivec2 px=min(ivec2(gl_FragCoord.xy)*2+(uFrame&1),ivec2(uRes)-1); float z=texelFetch(gD,px,0).r; if(z>=1.){o=vec4(1.);return;} vec2 uv=(vec2(px)+.5)/uRes; float w=wOf(z); vec3 p=rayOf(uv)*w,n=normalize(texelFetch(g1,px,0).rgb*2.-1.);
  float R=min(3.6,.8+w*.05),rp=clamp(R*uP.y/w*.5,.006,.14),a=ign(gl_FragCoord.xy,0.)*6.2831853,r0=ign(gl_FragCoord.xy,3.),s=0.; int N=uQ>1?10:7; float asp=uRes.y/uRes.x;
  for(int i=0;i<N;i++){ float f=(float(i)+r0)/float(N),an=a+float(i)*2.39996; vec2 q=uv+vec2(cos(an)*asp,sin(an))*rp*sqrt(f)*.98; ivec2 t=ivec2(q*uRes); if(any(lessThan(t,ivec2(0)))||any(greaterThanEqual(t,ivec2(uRes))))continue; float zz=texelFetch(gD,t,0).r; if(zz>=1.)continue; vec3 v=rayOf((vec2(t)+.5)/uRes)*wOf(zz)-p; float d2=dot(v,v),k=max(0.,1.-d2/(R*R*2.)); s+=k*max(0.,dot(v,n)-.012*w*.06-.02)/(sqrt(d2)+.05); }
  o=vec4(clamp(1.-s/float(N)*2.1,0.,1.)); }`;
export const SOFTEN = HEAD + CAM + DEPTH + `
uniform sampler2D uT; out vec4 o; void main(){ ivec2 c=ivec2(gl_FragCoord.xy),hi=textureSize(uT,0)-1; float w0=wOf(texelFetch(gD,min(c*2,ivec2(uRes)-1),0).r),s=0.,k=0.; for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){ ivec2 q=clamp(c+ivec2(x,y),ivec2(0),hi); float w=wOf(texelFetch(gD,min(q*2,ivec2(uRes)-1),0).r),g=exp(-abs(w-w0)/(.04*w0+.05)*2.); s+=texelFetch(uT,q,0).r*g; k+=g; } o=vec4(s/k); }`;
// Sun shafts through the mist, at a quarter of the size: they are soft, so few samples do.
export const SHAFT = HEAD + CAM + DEPTH + SHADOW + `
out vec4 o; void main(){ ivec2 c=ivec2(gl_FragCoord.xy); float r=ign(vec2(c),0.); ivec2 px=min(c*4+1,ivec2(uRes)-1); float z=texelFetch(gD,px,0).r; vec3 V=rayOf((vec2(px)+.5)/uRes); float len=length(V); V/=len; float d=min(z>=1.?260.:wOf(z)*len,260.),v=0.; int n=uQ>1?12:7; for(int i=0;i<n;i++)v+=lit(uCam+V*d*(float(i)+r)/float(n)); o=vec4(v/float(n)); }`;
// Clouds: a walk through a layer of air whose thickness comes from a map and whose edges are eaten away by noise.
export const CLOUDS = HEAD + CAM + `uniform vec3 uSunD,uSunC;` + SKY + `
uniform sampler3D uN3; uniform vec2 uCR; out vec4 o;
float dens(vec3 p,bool fine){ float c=cloudAt(p.xz); if(c<=-.03)return 0.; float h=(p.y-CB)/CT; c+=.03; float top=clamp(.20+c*3.4,0.,1.); if(h<0.||h>top)return 0.; float k=smoothstep(0.,.07,h)*pow(max(0.,1.-h/top),.38)*clamp(c*8.5,0.,1.); vec3 q=(p+vec3(drift().x,0.,drift().y))/190.; vec4 n=textureLod(uN3,q,0.); k-=(1.-n.b)*(.80-.25*h)*(1.-k*.25); if(fine&&k>0.){ float d=textureLod(uN3,q*3.1+n.r*.14,0.).g; k-=(1.-d)*.34*(1.-k*.7); } return clamp(k*4.2,0.,1.); }
void main(){ vec2 uv=gl_FragCoord.xy/uCR,nd=uv*2.-1.; vec3 V=normalize(uF+uR*nd.x/uP.x+uU*nd.y/uP.y); if(uSky2.x>=1.||V.y<.02||uCam.y>CB){o=vec4(0,0,0,1);return;}
  float t0=(CB-uCam.y)/V.y,t1=min((CB+CT-uCam.y)/V.y,4200.); if(t0>4200.){o=vec4(0,0,0,1);return;} int N=uQ>1?30:uQ>0?20:12; float ds=(t1-t0)/float(N),t=t0+ds*ign(gl_FragCoord.xy,0.),T=1.; vec3 L=vec3(0.); float mu=dot(V,uSunD),ph=.55+.35*mu*mu+1.1*pow(max(mu,0.),12.); vec3 au=mix(uSkyH,uSkyZ,.35)*.80,ad=mix(uSkyH,uSkyZ,.2)*.48;
  for(int i=0;i<N;i++){ vec3 p=uCam+V*t; float d=dens(p,true); if(d>.005){ float s=dens(p+uSunD*9.,false)*9.+dens(p+uSunD*26.,false)*18.+dens(p+uSunD*58.,false)*34.; float e=exp(-s*.050)*.78+exp(-s*.012)*.22,h=clamp((p.y-CB)/CT*2.2,0.,1.); vec3 c=uSunC*e*ph*.95*(1.-.35*exp(-d*5.))+mix(ad,au,h)*1.12; float a=1.-exp(-d*.075*ds); L+=T*a*c; T*=1.-a; if(T<.02)break; } t+=ds; }
  float f=exp(-t0*t0/4.4e6)*smoothstep(.02,.085,V.y); o=vec4(L*f,mix(1.,T,f)); }`;

// ------------------------------------------------------------- lighting
export const LIGHT = HEAD + CAM + DEPTH + SHADOW + SKY + AMB + `
uniform sampler2D g0,g1,g2,uAO,uMir,uNz; uniform samplerCube uEnv; uniform vec4 uLP[12]; uniform vec3 uLC[12]; uniform int uLN; uniform float uFill,uCaus; uniform vec4 uScar[14]; uniform float uHot[14]; uniform int uScars; out vec4 oC;
float ggx(float nh,float r){float a=r*r;a*=a;float d=nh*nh*(a-1.)+1.;return a/(3.14159*d*d);}
void main(){
  ivec2 px=ivec2(gl_FragCoord.xy); float z=texelFetch(gD,px,0).r; if(z>=1.){oC=vec4(0.);return;} vec2 uv=(vec2(px)+.5)/uRes; vec3 rv=rayOf(uv); float w=wOf(z),dist=w*length(rv); vec3 V=normalize(rv),p=uCam+rv*w;
  vec4 a=texelFetch(g0,px,0),b=texelFetch(g1,px,0),c=texelFetch(g2,px,0); vec3 alb=a.rgb*a.rgb,n=normalize(b.rgb*2.-1.); int type=int(b.a*3.+.5),spec=int(c.a); float rough=fract(c.a),r0=ign(gl_FragCoord.xy,0.),em=c.b;
  if(type==0||type==3)for(int i=0;i<uScars;i++){ vec3 q=p-uScar[i].xyz; float k=dot(q,q)/(uScar[i].w*uScar[i].w); if(k<1.4){ vec4 t=texture(uNz,(p.xz+p.y)/12.),u=texture(uNz,(p.zy+p.x)/9.); float b=smoothstep(1.05,.25,k+(t.r+u.g-1.)*1.3); alb=mix(alb,vec3(.014,.012,.011),b*.93); em*=1.-b; vec3 aw=pow(abs(n),vec3(4.)); aw/=aw.x+aw.y+aw.z; float v=dot(aw,vec3(texture(uNz,p.zy/7.).g,texture(uNz,p.xz/7.).g,texture(uNz,p.xy/7.).g)),h=smoothstep(.45,1.,1.-abs(v-.5)*16.)*smoothstep(.75,.15,k)*uHot[i]; alb=mix(alb,vec3(1.,.21,.03),h); em=max(em,h*5.); rough=mix(rough,.9,b); } } // burns left by shots and crashes
  float ao=1.; if(uQ>0)ao=texture(uAO,uv).r; ao=mix(1.,ao,smoothstep(500.,200.,dist)); float vis=a.a*ao;
  float nl=dot(n,uSunD),sh=0.; if(nl>0.||type==2)sh=shadow(p,type==2?uSunD:n,r0,uQ>1?8:uQ>0?5:3); if(uSky2.x<1.)sh*=1.-.62*smoothstep(0.,.07,cloudAt(p.xz+uSunD.xz/max(uSunD.y,.2)*(CB-p.y)));
  if(uCaus>0.&&p.y<WLY)sh*=1.; float metal=spec==3?.85:0.,f0=spec==0?.0:spec==1?.045:spec==2?.09:spec==3?.3:spec==5?.26:.05;
  vec3 E=ambient(n,vis); if(type==1)E=E*.30+textureLod(uEnv,n,5.).rgb*.50*(.35+.65*ao)*mix(1.,a.a/max(.5+.5*n.y,.08),.8); // craft take their light from the scenery around them
  float d=max(nl,0.); if(type==2)d=max(nl*.7+.3,0.)*.86; E+=uSunC*d*sh; if(type==2)E+=uSunC*vec3(.75,1.,.35)*pow(max(dot(V,uSunD),0.),4.)*.55*sh*a.a; // light through leaves
  if(uBiome==0)E+=street(p,n)*(.35+.65*ao)+glow(p,n)*ao;
  for(int i=0;i<uLN;i++){vec3 l=uLP[i].xyz-p;float d2=dot(l,l),R=uLP[i].w;if(d2>R*R)continue;float q=1.-d2*d2/(R*R*R*R);E+=uLC[i]*(q*q/(d2+5.)*(max(dot(n,l)/sqrt(d2+1e-4),0.)*.9+.1));}
  if(type==1)E+=uFill*(vec3(.55)+.8*max(dot(n,normalize(-V+vec3(0,.8,0))),0.))*(.4+.6*ao); // keep the craft legible
  vec3 col=alb*(1.-metal)*E+alb*em; float nv=max(dot(n,-V),.02);
  if(f0>0.){ vec3 F0=mix(vec3(f0),alb,metal),F=F0+(1.-F0)*pow(1.-nv,5.)*(1.-rough)*(1.-rough); vec3 H=normalize(uSunD-V); float sr=max(rough,.09); col+=F*uSunC*d*sh*min(ggx(max(dot(n,H),0.),sr)*.25/max(nv,.2),24.);
    vec3 r=reflect(V,n); vec3 rc; if(type==3&&rough<.6){ vec2 u=uv+vec2(dot(n,uR),dot(n,uU))*vec2(.10,.0)+(vec2(r0,ign(gl_FragCoord.xy,5.))-.5)*rough*vec2(.01,.12); rc=textureLod(uMir,clamp(u,.002,.998),min(4.,rough*7.)).rgb; }
    else { rc=textureLod(uEnv,r,rough<.05?0.:rough*7.).rgb; float open=type==1?a.a/max(.5+.5*n.y,.08):1.; rc*=mix(1.,clamp(open,0.,1.),.75)*(.4+.6*ao); }
    for(int i=0;i<uLN;i++){vec3 l=uLP[i].xyz-p;float tc=dot(l,r);if(tc<0.)continue;vec3 q=l-r*tc;rc+=uLC[i]*.05/(dot(q,q)+1.2+rough*9.);}
    col+=rc*F; }
  oC=vec4(min(max(col,0.),vec3(4e3)),1.);
}`;

// ------------------------------------------------------------- water, sky and air
export const AIR = HEAD + CAM + ENC + DEPTH + `uniform vec3 uSunD,uSunC;` + SKY + AMB + `
uniform sampler2D uLit,uMir,uRip,uShaft,uCl; uniform sampler2DArray uDet; uniform sampler2D uNz; uniform vec4 uFog; uniform vec3 uAbs,uScat,uVeil; uniform float uCaus,uWhite,uShN;
uniform sampler2D uVelIn; uniform vec4 uLP[12]; uniform vec3 uLC[12]; uniform int uLN; layout(location=0) out vec4 oC; layout(location=1) out vec4 oV;
float ggx(float nh,float r){float a=r*r;a*=a;float d=nh*nh*(a-1.)+1.;return a/(3.14159*d*d);}
vec2 wv(vec2 u,float s){return texture(uDet,vec3(u,s)).xy*2.-1.;}
vec3 waterN(vec2 p,float d){
  vec2 g=wv(p/64.+uTime*vec2(.006,.004),7.)*.55+wv(p.yx/37.-uTime*vec2(.009,.006),7.)*.40+wv(p/14.+uTime*vec2(-.021,.017),7.)*.34*smoothstep(260.,40.,d)+wv(p.yx/5.3+uTime*vec2(.045,.031),7.)*.22*smoothstep(90.,12.,d); g*=(.40+.35*texture(uNz,p/300.).r)*(uBiome==0?.35:uBiome==1?.62:uBiome==4?.42:.8)/(1.+d*.0035);
  float f=smoothstep(120.,90.,d); if(f>0.){vec2 u=p/256.;float t=1./512.; g-=f*vec2(textureLod(uRip,u+vec2(t,0),0.).r-textureLod(uRip,u-vec2(t,0),0.).r,textureLod(uRip,u+vec2(0,t),0.).r-textureLod(uRip,u-vec2(0,t),0.).r)*1.5;}
  return normalize(vec3(g.x,1.,g.y));
}
void main(){
  ivec2 px=ivec2(gl_FragCoord.xy); vec2 uv=(vec2(px)+.5)/uRes; float z=texelFetch(gD,px,0).r; vec3 rv=rayOf(uv); float len=length(rv); vec3 V=rv/len; bool isSky=z>=1.; float w=isSky?4000.:wOf(z),dist=w*len; vec3 p=uCam+V*dist,col;
  float r0=ign(gl_FragCoord.xy,0.); if(isSky){ float hy=(WLY-uCam.y)/V.y; if(V.y>=0.||hy>2600.)p=uCam+V*4000.; }
  float tw=V.y<0.?(WLY-uCam.y)/V.y:1e9; bool water=tw<dist&&tw<2600.; 
  if(water){
    vec3 q=uCam+V*tw; vec3 N=waterN(q.xz,tw); float thick=dist-tw; if(isSky)thick=60.; vec2 du=vec2(dot(N,uR)*uP.x,(dot(N,uU)-uU.y)*uP.y); // bend what lies below
    float m=min(thick,5.)*.11/max(tw*.06,1.)*4.; vec2 ru=clamp(uv+du*m*.12,.001,.999); ivec2 rp=ivec2(ru*uRes); float rz=texelFetch(gD,rp,0).r; vec3 rr=rayOf((vec2(rp)+.5)/uRes); float rw=(rz>=1.?4000.:wOf(rz))*length(rr); vec3 rd=normalize(rr); vec3 bp=uCam+rd*rw; if(bp.y>WLY-.02||rz>=1.){ rp=px; bp=p; if(isSky)bp=q+V*60.; } else thick=max(0.,rw-(WLY-uCam.y)/rd.y);
    vec3 bed=texelFetch(uLit,rp,0).rgb; float dp=clamp(WLY-bp.y,0.,30.); vec3 amb=ambient(vec3(0,1,0),1.); float cs=1.; if(uSky2.x<1.)cs=1.-.55*smoothstep(0.,.07,cloudAt(q.xz+uSunD.xz/max(uSunD.y,.2)*(CB-q.y)));
    if(uCaus>0.){ vec2 k=bp.xz; float c1=texture(uDet,vec3(k/21.+uTime*.013,7.)).z,c2=texture(uDet,vec3(k.yx/17.-uTime*.016,7.)).z; float c=1.-abs(c1-c2)*7.; bed*=mix(1.,.72+1.5*pow(max(c,0.),4.),uCaus*exp(-dp*.16)*smoothstep(240.,60.,tw)*smoothstep(0.,.8,dp)); }
    vec3 ex=exp(-uAbs*(thick*.85+dp*.9)); vec3 deep=uScat*(amb*1.15+uSunC*max(uSunD.y,0.)*.85*cs); col=bed*ex+deep*(1.-exp(-(uAbs*1.25+.025)*(thick+dp*.4))); if(isSky)col=deep;
    float nv=max(dot(N,-V),.0),F=.025+.975*pow(1.-nv,5.); F=min(F,.92/(1.+tw*.0004)); vec2 mu=uv+vec2(dot(N,uR)*.55,(dot(N,uU)-uU.y)*.9)*(.16+.10*min(1.,60./tw)); vec3 rc=textureLod(uMir,clamp(mu,vec2(.003),vec2(.997)),0.).rgb; vec3 R=reflect(V,N); R.y=abs(R.y);
    for(int i=0;i<uLN;i++){vec3 l=uLP[i].xyz-q;float tc=dot(l,R);if(tc<0.)continue;vec3 k=l-R*tc;rc+=uLC[i]*.05/(dot(k,k)+1.5);} col=mix(col,rc,F);
    vec3 H=normalize(uSunD-V); float gr=.10+min(tw*.0005,.14); col+=uSunC*cs*min(ggx(max(dot(N,H),0.),gr)*(F+.02)*.9,24.);
    float shore=thick*max(-V.y,.12)+dp*.5; if(uBiome!=0){ float fo=texture(uDet,vec3(q.xz/9.+uTime*.01,2.)).z,ln=sin(shore*7.-uTime*1.4+texture(uNz,q.xz/40.).r*9.); float k=smoothstep(.55,.0,shore)*smoothstep(.35,.6,fo)*.8+smoothstep(1.6,.4,shore)*smoothstep(.72,1.,ln)*smoothstep(.42,.62,fo)*.35; col=mix(col,(amb+uSunC*uSunD.y*cs)*.62,clamp(k,0.,1.)*smoothstep(500.,150.,tw)*(uBiome==1?.45:.8)); }
    p=q; dist=tw; w=tw/len; oV=vec4(curUV(p)-prevUV(p),w,1.); isSky=false;
  }else if(isSky){ col=haze(V); float s=dot(V,uSunD); if(uSky2.y>0.&&V.y>0.){vec3 g=V*170.,f=fract(g)-.5;col+=step(.9982,hash(floor(g)))*smoothstep(.20,.04,length(f))*uSky2.y*smoothstep(.05,.5,V.y)*(.4+hash(floor(g)+7.));}
    vec4 k=texture(uCl,uv); float sa=acos(clamp(s,-1.,1.)),sr=acos(uSky2.z)*.72; col+=uSunC*(smoothstep(sr*1.12,sr*.80,sa)*uSky2.w+(uBiome==0?.2:1.)*(.55*exp(-sa*sa*900.)+.10*exp(-sa*11.))); col=col*k.a+k.rgb; oV=vec4(curUV(p)-prevUV(p),4000.,3.); }
  else { col=texelFetch(uLit,px,0).rgb; oV=vec4(texelFetch(uVelIn,px,0).xy,w,0.); }
  { // ground mist lit by the sun, then distance haze that meets the sky
    float y0=max(uCam.y,0.),y1=max(p.y,0.),dy=y1-y0,hs=uFog.y,od=abs(dy)<.5?uFog.x*exp(-y0/hs)*dist:uFog.x*hs*(exp(-y0/hs)-exp(-y1/hs))/dy*dist; float vf=uShN>0.?texture(uShaft,uv).r:.65;
    vec3 s=mix(uAmbH,uAmbU,.4)*.75; float mu=dot(V,uSunD),ph=.45+.4*mu*mu+1.5*pow(max(mu,0.),8.),T=exp(-min(od,8.)),D=exp(-pow(dist*uFog.z,1.6)); vec3 hz=haze(normalize(vec3(V.x,max(V.y,.015),V.z))); if(uBiome==0)s+=vec3(.05,.032,.018);
    col=col*T+mix(hz,s*.85+uSunC*vf*ph*uFog.w,D)*(1.-T); if(!isSky)col=mix(hz,col,D); col+=uSunC*uFog.w*pow(max(mu,0.),6.)*(vf-.4)*min(dist,260.)/260.*.55;
  }
  col=mix(col,uVeil,uWhite); col=min(max(col,0.),vec3(4e3)); oC=vec4(enc(col),1.);
}`;
// The panorama's backdrop: sky and cloud above, open water below
export const ENVSKY = HEAD + CAM + `uniform vec3 uSunD,uSunC;` + SKY + AMB + `
in vec2 vUv; out vec4 o; uniform vec3 uScat; uniform vec4 uFog; void main(){ vec2 n=vUv*2.-1.; vec3 V=normalize(uF+uR*n.x+uU*n.y); vec3 c; if(V.y>=0.){ c=sky(V); if(uBiome==0)c+=vec3(.05,.032,.018)*exp(-V.y*7.); } else if(uBiome==0)c=vec3(.03,.022,.016);
  else { float t=(uCam.y-WLY)/max(-V.y,.002); float f=.03+.97*pow(1.+V.y,5.); c=mix(uScat*(ambient(vec3(0,1,0),1.)*1.15+uSunC*max(uSunD.y,0.)*.85)*1.3,sky(vec3(V.x,-V.y,V.z)),f); c=mix(haze(normalize(vec3(V.x,.015,V.z))),c,exp(-pow(t*uFog.z,1.6))); } o=vec4(min(c,vec3(12.)),1.); }`;
export const MIRSKY = HEAD + CAM + `uniform vec3 uSunD,uSunC;` + SKY + `
in vec2 vUv; out vec4 o; void main(){ vec2 n=vUv*2.-1.; vec3 V=normalize(uF+uR*n.x/uP.x+uU*n.y/uP.y); V.y=-V.y; if(V.y<0.)V.y=-V.y*.2; o=vec4(sky(V),1.); }`;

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
in vec2 vUv; out vec4 o; uniform sampler2D uCur,uVel,uHist; uniform vec2 uRes,uOut,uJpx; uniform float uReset,uSharp;
vec3 hist(vec2 uv){ // 5-tap Catmull-Rom keeps history crisp while everything scrolls
  vec2 p=uv*uOut,c=floor(p-.5)+.5,f=p-c; vec2 w0=f*(-.5+f*(1.-.5*f)),w1=1.+f*f*(-2.5+1.5*f),w2=f*(.5+f*(2.-1.5*f)),w3=f*f*(-.5+.5*f);
  vec2 w12=w1+w2,t0=(c-1.)/uOut,t3=(c+2.)/uOut,t12=(c+w2/w12)/uOut;
  vec4 r=vec4(texture(uHist,vec2(t12.x,t0.y)).rgb,1.)*w12.x*w0.y+vec4(texture(uHist,vec2(t0.x,t12.y)).rgb,1.)*w0.x*w12.y+vec4(texture(uHist,t12).rgb,1.)*w12.x*w12.y
   +vec4(texture(uHist,vec2(t3.x,t12.y)).rgb,1.)*w3.x*w12.y+vec4(texture(uHist,vec2(t12.x,t3.y)).rgb,1.)*w12.x*w3.y; return r.rgb/r.a; }
void main(){
  vec2 pp=vUv*uRes; ivec2 b=ivec2(floor(pp-uJpx)); ivec2 hi=ivec2(uRes)-1;
  vec3 m1=vec3(0.),m2=vec3(0.),cs=vec3(0.),mn=vec3(9.),mx=vec3(-9.); float ws=0.,wm=0.,dz=1e9; ivec2 dp=b; float sc=uRes.x/uOut.x;
  vec2 fr=pp-uJpx-vec2(b)-.5; float ek=sc<.99?2.3:2.9; vec3 wx=vec3(fr.x+1.,fr.x,fr.x-1.),wy=vec3(fr.y+1.,fr.y,fr.y-1.); wx=exp(-wx*wx*ek); wy=exp(-wy*wy*ek);
  for(int y=-1;y<2;y++)for(int x=-1;x<2;x++){ ivec2 q=clamp(b+ivec2(x,y),ivec2(0),hi); vec3 c=sane(texelFetch(uCur,q,0).rgb);
    float w=wx[x+1]*wy[y+1]; cs+=c*w; ws+=w; wm=max(wm,w); m1+=c; m2+=c*c; mn=min(mn,c); mx=max(mx,c);
    if((x+y&1)==0){float z=texelFetch(uVel,q,0).z; if(z<dz){dz=z;dp=q;}} }
  vec3 cur=cs/ws; m1/=9.; m2/=9.; vec3 sg=sqrt(max(m2-m1*m1,0.));
  vec2 vel=clamp(texelFetch(uVel,clamp(dp,ivec2(0),hi),0).xy,-2.,2.),hu=vUv-vel; bool out_=any(lessThan(hu,vec2(0)))||any(greaterThan(hu,vec2(1)));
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
layout(location=0) in vec4 a0; layout(location=1) in vec4 a1; layout(location=2) in vec4 a2; layout(location=3) in vec4 a3; uniform float uBoost,uFlip;
out vec2 q; flat out vec4 c; flat out vec4 s; out float vW;
void main(){ // a0: position, half length   a1: direction, half width   a2: colour, power   a3: kind, spin
  vec3 A=a0.xyz,D=a1.xyz; if(uFlip>0.){A.y=2.*uFlip-A.y;D.y=-D.y;}
  vec2 k=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.; vec3 P=A-uCam,v=normalize(P); float hw=a1.w,hl=a0.w; vec3 X=uR,Y=uU;
  hw=max(hw,length(P)*.0011); // never thinner than a pixel or so
  int kd=int(a3.x+.5); bool bolt=kd==0||kd==2||kd==4; if(bolt){ vec3 u=D-v*dot(D,v); float l=length(u); if(l>1e-3){Y=u/l;X=normalize(cross(Y,v));} hl=a0.w*l+hw; }else hl=hw;
  float pad=a3.x>3.5?1.:kd==1?2.6:1.9; vec2 h=vec2(hw*pad,kd==4?hl-hw:bolt?hl+hw*(pad-1.):hw*pad); q=k*h; vec3 p=P+X*q.x+Y*q.y; s=vec4(hw,hl,a3.xy); c=vec4(a2.rgb,a2.w*uBoost);
  if(bolt)p+=v*dot(D,v)*a0.w*k.y; float w=dot(p,uF); vW=w; gl_Position=vec4(dot(p,uR)*uP.x,dot(p,uU)*uP.y,uP.z*w+uP.w,w); }`;
export const SHOT = HEAD + `
in vec2 q; flat in vec4 c; flat in vec4 s; in float vW; out vec4 o; uniform sampler2D uDep; uniform vec4 uP; uniform vec2 uOut; uniform float uFlip,uTime;
void main(){ vec2 h=s.xy; int kd=int(s.z+.5); float px=fwidth(q.x)+1e-4;
  float vis=1.; if(uFlip<=0.){float z=texture(uDep,gl_FragCoord.xy/uOut).r,sw=z>=1.?1e6:uP.w/(z*2.-1.-uP.z); vis=smoothstep(-.4,.4,sw-vW+(kd==1?1.2:.3));} if(kd==1)vis*=smoothstep(7.,12.,vW); if(vis<=0.||vW<.6)discard;
  if(kd==2){ float y=clamp((q.y/h.y)*.5+.5,0.,1.),x=abs(q.x)/h.x; float w=mix(.10,.60,y*y*(3.-2.*y)); float f=exp(-pow(x/w,2.)*2.6)*y*y,core=exp(-pow(x/(w*.42),2.)*3.)*pow(y,3.),dia=.75+.25*sin((1.-y)*26.); o=vec4((c.rgb*f*.8+vec3(1.,.96,.92)*core*.55*dia)*c.a,0.)*vis; return; }
  if(kd==3){float r=length(q)/h.x; float f=pow(max(0.,1.-r),2.2); o=vec4(c.rgb*f*c.a,0.)*vis; return;}
  if(kd==4){float x=abs(q.x)/h.x; float a=(1.-x*x)*(1.-x*x)*s.w*vis*smoothstep(5.,18.,vW); o=vec4(c.rgb*a,a*.7); return;} // vapour
  if(kd==6){float r=length(q)/h.x; float f=smoothstep(.86,.985,r)*smoothstep(1.,.985,r)+.10*smoothstep(.3,1.,r)*step(r,1.); o=vec4(c.rgb*f*c.a,0.)*vis; return;} // pulse front
  if(kd==1){ float r=length(q)/h.x,e=px/h.x,body=smoothstep(1.04+e,.80-e,r),halo=pow(max(0.,1.-r/2.6),2.6),sw=.5+.5*sin(atan(q.y,q.x)*3.+s.w*2.+r*5.); float hot=exp(-r*r*5.5); vec3 k=mix(c.rgb*(.62+.35*sw*(1.-hot)),vec3(1.,.62,.30),smoothstep(.10,.45,hot)); k=mix(k,vec3(1.,.95,.86),smoothstep(.42,.95,hot)); o=vec4(k*c.a*body*(.9+2.1*hot)+c.rgb*halo*c.a*.55*(1.-body),body)*vis; return; } // a ball of plasma
  vec2 d=abs(q)-(h-h.x); float r=length(max(d,0.))+min(max(d.x,d.y),0.)-h.x; float body=smoothstep(px,-px-h.x*.35,r); float t=clamp(q.y/h.y*.5+.5,0.,1.);
  o=vec4(c.rgb*c.a*body*t*t,body*t*.8)*vis; }`;

// ------------------------------------------------------------- fire, smoke, spray and sparks
export const PUFF_VS = HEAD + CAM + 'uniform vec3 uSunD,uSunC;' + SKY + `
layout(location=0) in vec4 a0; layout(location=1) in vec4 a1; layout(location=2) in vec4 a2; layout(location=3) in vec4 a3; uniform vec4 uFog; // place, size; speed, seed; colour, heat; kind, age, turn, strength
out vec2 q; flat out vec4 vA,vB,vC; out float vW; flat out vec4 vH; flat out vec3 vX,vY;
void main(){ vec2 k=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.; vec3 P=a0.xyz-uCam,v=normalize(P); vec3 X=uR,Y=uU; float s=a0.w; q=k;
  if(a3.x>3.5){ vec3 u=a1.xyz-v*dot(a1.xyz,v); float l=length(u); if(l>1e-3){Y=u/l;X=normalize(cross(Y,v));} float wd=max(s,length(P)*.0011); P+=X*k.x*wd+Y*k.y*(wd+l*.012); }
  else { float c=cos(a3.z),n=sin(a3.z); vec3 x=X*c+Y*n; Y=Y*c-X*n; X=x; P+=(X*k.x+Y*k.y)*s; }
  vX=X; vY=Y; vA=a2; vB=a3; vC=vec4(a1.w,s,0,0); float d=length(a0.xyz-uCam); vH=vec4(haze(normalize(vec3(v.x,max(v.y,.015),v.z))),exp(-pow(d*uFog.z,1.6))); float w=dot(P,uF); vW=w; vB.w*=smoothstep(2.5,9.,w); gl_Position=vec4(dot(P,uR)*uP.x,dot(P,uU)*uP.y,uP.z*w+uP.w,w); }`;
export const PUFF = HEAD + `
in vec2 q; flat in vec4 vA,vB,vC; in float vW; flat in vec4 vH; flat in vec3 vX,vY; out vec4 o; uniform sampler2D uDep; uniform sampler3D uN3; uniform vec4 uP; uniform vec2 uOut; uniform vec3 uSunD,uSunC,uAmbU,uAmbH,uF; uniform float uBoost,uTime;
void main(){ float r=length(q); int k=int(vB.x+.5); if(vW<.8)discard; float z=texture(uDep,gl_FragCoord.xy/uOut).r,sw=z>=1.?1e6:uP.w/(z*2.-1.-uP.z);
  if(k==4){ float f=max(0.,1.-abs(q.x))*smoothstep(1.,.2,abs(q.y)); o=vec4(vA.rgb*vA.a*f*f*uBoost*step(vW,sw+.4),0.); return; }
  if(r>1.)discard; float soft=clamp((sw-vW)/(vC.y*.7+.2)+.25,0.,1.); if(soft<=0.)discard; float age=vB.y; vec3 p=vec3(q*.30,age*.22+uTime*.03)+vC.x*vec3(3.1,7.7,5.3); vec4 a=texture(uN3,p),b=texture(uN3,p*2.7+a.r*.12); float n=a.b*.62+b.g*.38;
  if(k==1){ float d=1.-r*(.92+.35*age)+(n-.52)*1.7-age*.34,m=smoothstep(.0,.42,d)*(1.-smoothstep(.72,1.,age)); if(m<=0.)discard; float heat=clamp(d*1.05+.10-age*.55,0.,1.2); vec3 c=mix(vec3(.95,.10,.012),vec3(1.,.36,.055),smoothstep(.08,.45,heat)); c=mix(c,vec3(1.,.72,.30),smoothstep(.42,.85,heat)); c=mix(c,vec3(1.,.93,.78),smoothstep(.8,1.15,heat)); vec3 soot=vec3(.035,.030,.028)*(uAmbU+uSunC*.4); o=vec4((c*vA.a*(.10+heat*heat*2.3)*uBoost+soot*(1.-min(1.,heat*1.6)))*m,m*.86)*vB.w*soft; return; }
  if(k==3){ float d=(1.-r)*1.3-(1.-n)*1.25+.22-age*.35,m=smoothstep(0.,.22,d)*vB.w*soft*(1.-age); vec3 c=vA.rgb*(uAmbU*1.1+uSunC*.42); o=vec4(mix(vH.rgb,c,vH.a)*m,m); return; }
  float d=(1.-r*r)*1.25-(1.-n)*1.05-age*.28,m=smoothstep(0.,.55,d)*vB.w*soft*(1.-smoothstep(.45,1.,age)); if(m<=.003)discard; vec3 nn=normalize(vX*(q.x+(b.r-.5)*1.3)+vY*(q.y+(a.r-.5)*1.3)-uF*sqrt(max(.05,1.-r*r))); float l=clamp(dot(nn,uSunD)*.55+.45,0.,1.); vec3 c=vA.rgb*(mix(uAmbH,uAmbU,nn.y*.5+.5)*(.55+.45*n)+uSunC*l*.75*(.5+.5*n))+vA.rgb*vec3(1.,.35,.1)*vA.a*uBoost*pow(max(0.,1.-r),1.5)*(1.-age)*(1.-age); o=vec4(mix(vH.rgb,c,vH.a)*m,m); }`;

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
