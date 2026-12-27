// Choreography for the same ink spirit rig. Units are texture pixels, feet at y=342.
// All accents return to the shared rest pose, including when a new activity arrives.
const {sin,cos,abs,PI,max,min}=Math
const tau=2*PI
export const scenes={salute:3.5,shy:4,whale:5,bubble:4.5,dance:5,stretch:4,peek:4.5,present:4.5,snack:4.5,letter:4.5,sparkle:4.5,spin:3.5}
export function perform(v,{gate,bump,step,move,close,event,softBounce}){
 const {type,t,duration}=v
 const q=gate(t,.04,.61,duration-.63,duration-.04)
 const lift=(a,b,c)=>bump(t,a,b,c)
 const prop=(id,x,y,size,angle=0,depth=36,yaw=0,pitch=0)=>{
   if(size>1)(v.props??=[]).push({id,x,y,size,angle,depth,yaw,pitch})
 }
 const spark=(t0,x,y,s=72)=>event('spark',t0,.76,x,y,12,-103,s)
 const blink=(...ts)=>{v.blink=max(v.blink,close(t,...ts))}
 const smile=k=>{v.happy=k;v.blink=max(v.blink,k)}
 const paws=(width,y,r,k)=>{for(const s of [-1,1])move(s,width*s,y,r*s,k)}
 const float=(side,a,b,c)=>{
   const k=lift(a,b,c)
   const foot=v.feet[side>0?1:0]
   foot[1]-=k*78;foot[2]=side*.54*k;foot[3]=.29*k
 }
 if(type==='salute'){
   const bow=gate(t,.43,1.13,1.91,2.75),rise=lift(1.95,2.63,3.25)
   v.y=68*bow-20*rise;v.pitch=.37*bow-.127*rise
   v.tilt=-.059*bow;v.tuft-=1.2*bow+1.3*softBounce(t,2.4,1.7,4)
   v.breath-=2.9*bow;v.tail+=1.15*sin(4*t)*q
   v.lookY=.71*bow;v.blink=gate(t,.52,.88,2.02,2.36);v.happy=.46*bow
   paws(69,135,.62,q)
   spark(2.23,322,-223);spark(2.47,373,-133,48)
 }
 if(type==='shy'){
   const cover=gate(t,.28,.84,2.25,3.19),peep=gate(t,1.12,1.38,1.88,2.11)
   v.blush=.71*q;v.blink=max(0,cover-peep);v.happy=.8*cover
   v.look=-.95*peep;v.lookY=.28*cover;v.tilt=.175*cover-.24*peep
   v.yaw=-.16*peep;v.pitch=.11*cover;v.breath-=2.15*cover;v.tuft-=.95*cover
   v.y=29*cover;v.tail+=.59*sin(9*t)*q
   move(-1,-133,25+64*peep+7*cos(7*t),-.61,cover)
   move(1,127,24+14*peep+6*sin(7*t),.75,cover)
   for(let i=0;i<3;i++)event('heart',.71+i*.79,1.03,i%2?-322:317,-210,i%2?-92:107,-194,78+13*i)
 }
 if(type==='whale'){
   const u=step(.62,4.27,t),rise=sin(PI*u),arrive=gate(t,.52,1.34,3.65,4.29)
   v.look=cos(PI*u)*q;v.lookY=-rise;v.pitch=-.206*rise
   v.yaw=.29*v.look;v.tilt=.119*cos(PI*u)*q
   v.y=39*rise;v.breath-=1.72*rise;v.tuft-=1.06*rise;v.lip=arrive
   v.tail+=.95*sin(t*4)*q
   blink(.51,2.82,4.14)
   const x=507*cos(PI*u),y=-127-550*rise+26*sin(3*t)
   const k=gate(t,.55,1.32,3.72,4.25)
   prop('whale',x,y,k*(292+83*rise),.79*cos(PI*u)+.1*sin(t*6),u>.35&&u<.68?4:46,.28*cos(t*3),.19*sin(t*5))
   for(const s of [-1,1])move(s,262*s,113-63*(1+s*cos(PI*u)),s*.83,arrive)
   for(let i=0;i<5;i++)event('bubble',.61+i*.59,1.04,445*cos(i*.72),-111-467*sin(i*.74),57,-172,25+14*(i%3))
   spark(1.28,460,-388,61);spark(2.93,-491,-410,74)
 }
 if(type==='bubble'){
   const u=gate(t,.34,.72,3.01,3.7)
   v.yaw=-.30*q;v.tilt=-.106*q;v.pitch=-.125*q;v.look=-q;v.lookY=-.56*u
   v.lip=u;v.breath+=1.5*sin(t*6)*u
   move(-1,-77,111+8*sin(t*5),-.27,q)
   move(1,231,155,1.04,q)
   blink(.63,2.01,3.41)
   for(let i=0;i<5;i++){
     event('bubble',.56+i*.49,1.49,-212,32,-232-(i%3)*52,-389-42*(i%2),[103,171,66,128,86][i])
     if(i%2===1)spark(1.71+i*.49,-469,-353,59)
   }
   smile(lift(3.32,3.72,4.18))
 }
 if(type==='dance'){
   const phase=(t-.4)*PI*1.51,beat=abs(sin(phase)),sway=cos(phase)
   v.x=99*sway*q;v.y=-58*beat*q;v.tilt=.235*sway*q;v.yaw=.24*sin(phase)*q
   v.pitch=-.093*beat*q;v.breath+=2.03*cos(2*phase)*q
   v.tuft+=1.3*cos(phase-.87)*q;v.tail-=1.15*sin(phase-.7)*q;v.swirl=beat*q
   for(const s of [-1,1]){
     move(s,s*(235+34*beat),62+104*s*sway,s*1.03-sway*.37,q)
     const f=v.feet[s>0?1:0],up=max(0,s*sin(phase))*q
     f[0]+=57*s*up;f[1]-=94*up;f[2]=s*.77*up;f[3]=.41*up
   }
   smile(gate(t,.62,.91,1.71,2.04)+gate(t,2.8,3.05,3.91,4.13))
   for(let i=0;i<6;i++)spark(.41+i*.65,i%2?-441:429,-99-(i%3)*39,73)
 }
 if(type==='stretch'){
   const u=gate(t,.53,1.5,2.22,3.17),tuck=lift(.03,.59,1.11)
   v.pitch=.208*tuck-.22*u;v.tilt=.104*u;v.breath+=2.53*u-3.2*tuck
   v.y=50*tuck-26*u;v.tuft+=1.21*u-1.25*tuck;v.tail+=sin(5*t)*1.06*q
   v.yawn=gate(t,.66,1.06,1.93,2.6);v.blink=gate(t,.47,.77,2.35,2.84)
   v.spring=27*softBounce(t,3.04,2.3,6)
   paws(229+78*u,92-283*u,1.23,q)
   for(const s of [-1,1])spark(1.12+(s>0?.18:0),s*435,-235,68)
   float(1,1.6,2.13,2.8)
 }
 if(type==='peek'){
   const search=gate(t,.32,.99,3.3,4.12),side=sin((t-.52)*2.07)
   v.look=.77*side*q;v.lookY=-.21*search;v.tilt=.093*side*q
   v.yaw=.139*side*q;v.pitch=-.035*q;v.tuft+=side*q;v.lip=lift(2.4,3,3.4)
   const x=146+v.look*60,y=9+sin(t*4.1)*11
   move(1,x+84,y+133,.42,search)
   move(-1,-205,141,-.19,q)
   prop('glass',x+33,y+32+(1-search)*204,366*search,.13*side,37,-.13*side)
   blink(.37,1.93,3.84)
   spark(2.86,340,-118,84);spark(3.09,389,-55,46)
 }
 if(type==='present'){
   const k=gate(t,.2,.85,2.42,2.99),launch=step(2.11,2.8,t)
   const star=gate(t,2.36,2.93,3.67,4.25)
   const dx=17*k*sin(11*t)*lift(.86,1.84,2.41)
   prop('gift',dx-17,251+109*(1-k)-81*launch,337*k,.005*dx,35,.17*sin(3.9*t),-.1)
   const fly=step(2.36,3.35,t)
   prop('star',-49+411*fly,113-489*fly-85*sin(fly*PI),210*star,tau*fly,45,.27*sin(fly*tau))
   v.tilt=.09*k+.13*star;v.pitch=.14*k-.2*star;v.lookY=.91*k-star;v.look=star
   v.tuft+=1.78*softBounce(t,2.32,1.3,2);v.breath-=1.93*lift(1.32,2.17,2.74)
   paws(151+97*launch,184-104*launch,.29+.5*launch,q)
   smile(gate(t,2.43,2.77,3.3,3.6));blink(.18,1.4)
   v.blush=.28*star
   for(let i=0;i<4;i++)spark(2.26+i*.21,i%2?-344:317,99-74*i,71)
 }
 if(type==='snack'){
   const k=gate(t,.14,.73,3.43,4.03),bite=lift(.81,1.38,1.9),last=step(2.48,2.98,t)
   const eat=sin(17*t)*(gate(t,1.41,1.64,2.07,2.37)+gate(t,3.03,3.24,3.63,3.95))
   const liftBun=bite+last
   const y=212+119*(1-k)-104*liftBun
   const vanish=1-step(2.92,3.19,t)
   prop(t<1.41?'bun':'bitten',-25,y,225*k*vanish,-.36*liftBun+.055*sin(t*5),35,.14*cos(t*3))
   paws(124-45*last,y-11,.37,k)
   v.pitch=.11*k+.051*liftBun*k+.014*eat
   v.lookY=.94*k;v.y=9*eat;v.tilt=-.09*bite+.087*last*q
   v.happy=gate(t,1.29,1.5,2.04,2.3)+gate(t,2.95,3.22,3.7,4.12)
   v.blink=v.happy;v.blush=.59*v.happy;v.lip=lift(.89,1.2,1.57)+lift(2.23,2.69,3.12)
   v.tuft+=.46*eat
   event('heart',1.5,1.16,352,-187,85,-204,93);event('heart',3,1,-296,-215,-95,-165,112)
 }
 if(type==='letter'){
   const read=gate(t,.15,.86,1.77,2.34)
   const send=gate(t,2.12,2.6,3.68,4.18)
   const u=step(2.46,4.26,t)
   v.look=sin(7*t)*.48*read+u*q;v.lookY=.94*read-u*q;v.yaw=.11*read+.19*u*q
   v.pitch=.167*read-.196*send;v.tilt=-.053*read+.136*send;v.tuft+=1.2*sin(3*t)*send
   prop('letter',-9,255+154*(1-read),371*read,.054*sin(4.11*t),35,-.124*read,.18*read)
   prop('plane',58+472*u,170-681*u-74*sin(PI*u),320*send*(1-.39*u),-.18+.21*sin(PI*u),41,.34*u,-.13)
   paws(162,205,.62,read)
   move(1,191+97*step(2.09,2.88,t),120-189*step(2.26,3.17,t),-.23,send)
   blink(.65,1.92,3.66);v.lip=.61*send
   for(let i=0;i<3;i++)spark(2.47+.28*i,193+106*i,137-153*i,67-i*8)
 }
 if(type==='sparkle'){
   const bud=gate(t,.21,1.11,3.24,3.99),bloom=gate(t,.84,1.91,3.19,4.12)
   v.lookY=.85*bud;v.pitch=.14*bud;v.blush=.51*bloom;v.yaw=-.096*q;v.tilt=-.119*bloom
   paws(109+59*bloom,183+60*bloom,.57,bud)
   prop('flower',-52,267-11*bloom,113*bud+302*bloom,.036*sin(4*t),34,.13*cos(2*t),.22*(1-bloom))
   v.tail+=1.16*cos(4.6*t)*bud;v.swirl=.67*bloom
   smile(gate(t,2.04,2.37,2.97,3.31));blink(.48,1.31)
   for(let i=0;i<6;i++)event(i%2?'bubble':'spark',.89+.34*i,1.36,i%2?-204:221,52,i%2?-133:127,-263-25*i,36+7*i)
 }
 if(type==='spin'){
   const wind=lift(.13,.49,.87),flight=gate(t,.39,.99,1.91,2.66),p=step(.61,2.39,t)
   const orbit=sin(PI*p)
   v.y=59*wind-148*flight+21*softBounce(t,2.53,2,6)
   v.breath-=3*wind+1.6*flight
   v.tilt=-.21*wind+.088*sin(p*tau)*flight
   v.roll=p*tau;v.yaw=.31*sin(p*tau);v.pitch=-.139*orbit
   v.tuft+=1.39*sin(t*5)*flight;v.tail-=1.18*cos(t*5)*flight;v.swirl=flight
   v.look=.81*wind-.56*orbit
   paws(306-71*orbit,119-43*orbit,.87,q)
   for(const s of [-1,1])float(s,.63,1.55,2.51)
   smile(gate(t,.57,.95,2.03,2.42))
   for(let i=0;i<5;i++)spark(.64+.37*i,480*cos(tau*i/5),-215+319*sin(tau*i/5),66+i*5)
 }
}
