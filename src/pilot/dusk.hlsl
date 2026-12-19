cbuffer Clock : register(b0) { float t; float width; float height; float seconds; };
float4 vs(uint i:SV_VertexID):SV_Position{
 return float4(i==2?3.0:-1.0,i==1?3.0:-1.0,0,1);
}
float hash2(float2 p){
 float3 a=frac(p.xyx*float3(.1031,.11369,.13787));
 a+=dot(a,a.yzx+19.19);
 return frac((a.x+a.y)*a.z);
}
float n(float2 p){
 float2 u=frac(p),i=floor(p);u=u*u*(3-2*u);
 return lerp(lerp(hash2(i),hash2(i+float2(1,0)),u.x),
             lerp(hash2(i+float2(0,1)),hash2(i+1),u.x),u.y);
}
float fb(float2 p){
 return .53*n(p)+.26*n(2.09*p+7)+.14*n(4.2*p+3)+.07*n(8.4*p);
}
float ridge(float x,float seed){
 float2 p=float2(x,seed);
 return .47*n(p)+.25*n(p*2.5)+.15*n(p*5.1)+.08*n(p*11.1)+.05*n(p*33.7);
}
float lineMask(float2 p,float2 a,float2 b,float w){
 float2 d=b-a;
 return 1-smoothstep(w,w+.0016,length(p-a-d*saturate(dot(p-a,d)/dot(d,d))));
}
float4 ps(float4 pos:SV_Position):SV_Target {
 float2 q=pos.xy/float2(width,height);
 float2 shot=t<2.5?q:(q-.5)*.74+float2(.565,.51);
 float2 p=float2(shot.x*width/height,shot.y);
 float x=p.x,y=p.y;
 float h=.593;
 float phase=t/seconds;
 float2 sun=float2(1.134-.037*phase,.377+.066*phase);
 float rad=distance(p,sun);
 float3 c=lerp(float3(.079,.126,.276),float3(.544,.385,.626),smoothstep(-.08,.329,y));
 c=lerp(c,float3(1,.498,.387),smoothstep(.20,.459,y));
 c=lerp(c,float3(1,.784,.488),smoothstep(.41,.60,y));
 float2 star=p*102;
 float spark=hash2(floor(star));
 c+=step(.982,spark)*(1-smoothstep(.03,.16,length(frac(star)-.5)))*(.7+.3*sin(100*spark+2*t))*(1-smoothstep(.06,.29,y))*.9;
 c+=float3(.414,.188,.006)*exp(-5*rad);
 float wisps=fb(float2(x*2.4-.12*t,y*20+.23*sin(x*6)));
 c=lerp(c,float3(1,.646,.572),smoothstep(.56,.86,wisps)*.50*smoothstep(.05,.41,y));
 float3 amber=float3(1,.937,.659);
 c=lerp(c,amber,1-smoothstep(.108,.110,rad));
 c+=float3(1,.445,.133)*exp(-30*abs(rad-.109))*.23;
 c=lerp(c,float3(1,.65,.442),.44*smoothstep(.64,.86,fb(float2(4*x-.17*t,y*54)))*smoothstep(.31,.4,y));
 if(y<h){
  float d=abs(x-1.13);
  float farY=.61-.16*d-.157*ridge(x*3.0+.009*t,1.7);
  float medY=.68-.236*d-.18*ridge(x*3.7+.018*t,8.3);
  float closeY=.755-.28*d-.16*ridge(x*4+.039*t,3.4);
  float haze=smoothstep(.34,.612,y);
  c=lerp(c,lerp(float3(.50,.292,.467),float3(.99,.613,.461),haze),smoothstep(farY-.001,farY+.001,y));
  c=lerp(c,lerp(float3(.192,.142,.349),float3(.604,.362,.478),haze),smoothstep(medY-.001,medY+.001,y));
  c=lerp(c,lerp(float3(.075,.095,.235),float3(.256,.23,.373),haze),smoothstep(closeY-.001,closeY+.001,y));
 } else {
  float z=saturate((y-h)/(1-h));
  float waveY=log(z+.058)*43;
  float wave=n(float2(10*x+.65*t,waveY+t*1.25));
  float micro=n(float2(43*x-1.8*t,waveY*2+t*1.9));
  float glint=wave*.6+micro*.4;
  c=lerp(float3(.878,.472,.496),float3(.183,.196,.395),pow(z,.64));
  c+=float3(.198,.118,.146)*(wave-.5);
  float strip=abs(x-sun.x+.18*(glint-.5));
  c=lerp(c,float3(1,.633,.355),exp(-strip*(6.2-z))*exp(-z*.7)*.90);
  c+=float3(.96,.63,.40)*smoothstep(.48,.70,glint)*exp(-strip/(.13+.16*z))*(1-.38*z);
  c+=float3(.14,.141,.255)*smoothstep(.56,.62,micro)*smoothstep(.14,.8,z)*wave;
  c+=.23*exp(-130*z);
 }
 float2 boat=float2(.534+.33*phase,.73+.003*sin(4*t));
 float2 b=p-boat;
 float3 ink=float3(.049,.065,.161);
 if(b.y>.005) {
  b.y=-.88*b.y+.006;
  b.x+=.021*sin(y*350+t*4)*(.3+abs(b.y)*6);
  ink=lerp(c,ink,.35+.15*sin(y*340+4*t));
 }
 if(abs(b.x)<.081 && b.y>-.19 && b.y<.005) {
  c=lerp(c,ink,lineMask(b,float2(0,-.18),float2(0,0),.0013));
  float u=saturate((b.y+.174)/.15);
  if(b.y<-.022 && b.y>-.169 && b.x<-.004 && b.x>-.069*u+.006*u*u)
   c=lerp(lerp(float3(.99,.409,.247),amber,.61+3*b.x),ink,p.y>boat.y?.84:.0);
  if(b.y<-.023 && b.x>.004 && b.x<.051*(u-.114))
   c=lerp(lerp(float3(1,.719,.418),amber,16*b.x),ink,p.y>boat.y?.84:.0);
  if(b.y>-.014-.78*b.x*b.x && b.y<.003 && abs(b.x)<.063-.72*b.y) c=ink;
  if(b.x<0&&b.x>-.025&&abs(b.y+.178-.002*sin(t*4+180*b.x))<.004+.13*b.x)c=float3(.91,.254,.227);
 }
 for(int i=0;i<4;i++){
  float2 o=float2(1.353+.066*i-.041*t,.274+.048*sin(4*i+.46*t)+.026*i);
  float2 r=p-o; r.x=abs(r.x);
  c=lerp(c,ink,lineMask(r,float2(0,0),float2(.013,-.007-.006*sin(t*4+2*i)),.001));
 }
 c*=1-.25*dot(q-.5,q-.5);
 c+=(hash2(pos.xy)-.5)*.013;
 c*=lerp(EXPOSURE,1.0,smoothstep(.27,.61,y));
 uint2 pt=uint2(pos.xy);
 // DUSK, 5x7 custom glyphs, rendered on the GPU.
 if(pt.x>=72 && pt.x<200 && pt.y>=614 && pt.y<642){
   static const uint rows[28]={30,17,17,17,17,17,30,17,17,17,17,17,17,14,15,16,16,14,1,1,30,17,18,20,24,20,18,17};
   uint col=((pt.x-72)%32)/4;
   uint row=(pt.x-72)/32*7+(pt.y-614)/4;
   if(col<5 && (rows[row] & (16u>>col))!=0)c=float3(1,1,.96);
 }
 if(pt.x>=72 && pt.x<192 && pt.y>=660 && pt.y<668)
  c=pt.x<112?float3(.95,.44,.31):pt.x<152?float3(1,.79,.48):float3(.25,.39,.78);
 return float4(saturate(c),1);
}
