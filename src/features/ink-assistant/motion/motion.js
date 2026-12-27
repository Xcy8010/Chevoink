// Nominal t = seconds. The neutral frames and the sleep seam are shared poses.
const {sin,cos,PI,abs,pow,exp,max,min}=Math
const tau=PI*2
import {scenes,perform} from './ink-scenes.js'
export const lengths={idle:6,pat:4.5,write:7,doze:3,dream:4,wake:2.5,walk:6,think:4.5,wave:3,wish:3,...scenes}
const clamp=n=>min(1,max(0,n))
export const ease=n=>{n=clamp(n);return n*n*(3-2*n)}
const step=(a,b,t)=>ease((t-a)/(b-a))
const gate=(t,a,b,c,d)=>step(a,b,t)*(1-step(c,d,t))
const bump=(t,a,b,c)=>gate(t,a,b,b,c)
const mix=(x,y,t)=>x+(y-x)*t
const softBounce=(t,at,f=4,d=7)=>{let u=t-at;return u<=0?0:sin(u*f*tau)*exp(-d*u)}
const close=(t,...at)=>max(...at.map(u=>bump(t,u-.095,u,u+.133)))
const inkCurves=[
 [[-208,-20],[-185,-31],[-170,-23],[-192,-1],[-167,3],[-145,-13],[-129,1],[-118,-15],[-99,-2],[-71,-7]],
 [[-214,19],[-199,5],[-184,19],[-159,7],[-140,16],[-126,9],[-110,15],[-94,8],[-76,14],[-57,12]],
 [[25,-15],[47,-28],[60,-14],[47,-8],[82,-12],[99,-18],[125,-6],[149,-19],[158,-8],[192,-14]],
 [[27,21],[52,6],[63,14],[76,7],[98,17],[120,9],[135,25],[152,7],[167,15],[198,7]]
]
function sample(points,u){
 const v=clamp(u)*(points.length-1),k=Math.floor(v),f=v-k
 const get=(i,j)=>points[min(points.length-1,max(0,k+i))][j]
 return [0,1].map(j=>{
   const a=get(-1,j),b=get(0,j),c=get(1,j),d=get(2,j)
   return b+.5*f*(c-a+f*(2*a-5*b+4*c-d+f*(3*(b-c)+d-a)))
 })
}
export const inkLines=inkCurves.map((p,i)=>Array.from({length:75},(_,j)=>sample(p,j/74)))
function penPath(t){
 const u=clamp((t-1.09)/4.39)*4
 const line=min(Math.floor(u),3),p=min(1,(u-line)/.78)
 let pos=sample(inkCurves[line],p)
 const lift=clamp((u-line-.78)/.22)
 if(line<3&&lift){
   const next=inkCurves[line+1][0]
   pos=pos.map((x,i)=>mix(x,next[i],ease(lift)))
 }
 const d=29*sin(lift*PI)+74*step(5.47,5.93,t)
 return {done:line+p,dx:pos[0],dy:pos[1]-d,angle:.07*sin(t*15)+d*.0019}
}
export function pose(type,t){
 const duration=lengths[type]
 t=max(0,min(t,duration))
 const m=gate(t,0,.48,duration-.48,duration)
 const v={type,t,duration,breath:0,x:0,y:0,tilt:0,yaw:0,pitch:0,tuft:0,tail:0,glint:0,palm:0,press:0,blink:0,happy:0,yawn:0,focus:0,look:0,lookY:0,lip:0,
   left:[-138,186,-.39],right:[139,186,.39],feet:[[-81,342,0,0],[81,342,0,0]],book:0,pen:0,pillow:0,sleep:0,swirl:0,drop:0,spring:0,particles:[],travel:0}
 const move=(s,x,y,r,k)=>{const arm=s<0?v.left:v.right;arm[0]=mix(arm[0],x,k);arm[1]=mix(arm[1],y,k);arm[2]=mix(arm[2],r,k)}
 const event=(kind,at,time,x,y,dx,dy,size,spin=.15)=>{
    const u=clamp((t-at)/time)
    if(u<=0||u>=1)return
    v.particles.push({kind,x:x+dx*u+16*sin(tau*u),y:y+dy*(1-pow(1-u,1.5)),size:size*pow(sin(PI*u),.62),spin:spin*sin(u*tau)})
 }
 const breathe=(waves,amp=1)=>{
   const u=waves*tau*t/duration
   v.breath=sin(u)*amp*m
   v.tuft=(sin(u-.83)+.24*sin(2*u-.84))*m
   v.tail=sin(u-1.17)*m
   v.drop=(sin(u-.6)+.3*sin(u*2.15))*m
   v.left[1]+=10*sin(u-.66)*m;v.right[1]+=11*sin(u-.97)*m
 }
 breathe(type==='idle'?2:2.25)
 if(type==='idle'){
   const glance=gate(t,1.16,1.81,3.14,3.94),curious=gate(t,1.64,2.18,3.1,3.73)
   v.yaw=.235*glance-.093*bump(t,4.04,4.7,5.75)
   v.tilt=-.136*curious+.055*sin(t*tau/6)+.042*bump(t,3.36,3.76,4.43)
   v.pitch=-.156*glance+.044*sin(t*tau/3)
   v.look=glance*.86-.47*gate(t,4.04,4.34,4.95,5.5)
   v.lookY=-glance*.64
   v.blink=close(t,.69,1.03,3.7,5.29)
   v.lip=curious
   v.swirl=curious
   v.glint=curious
   move(1,300,36+13*sin(t*9),-.59,curious)
   event('spark',2.18,.59,449,-108,19,-64,60)
   event('spark',2.36,.72,405,-118,11,-89,35)
 }
 if(type==='think'){
   const q=gate(t,.04,.63,3.71,4.46)
   const u=gate(t,1.85,2.26,3.18,3.72)
   v.tilt=.17*q-.23*u+.019*sin(t*5)*q
   v.look=-.88*q+1.48*u
   v.lookY=-q*.83
   v.yaw=-.21*q+.32*u
   v.pitch=-.09*q
   v.lip=.74*q
   v.blink=close(t,.32,1.93,3.67)
   v.tuft+=.53*sin(4*t)*q;v.tail-=.47*sin(3*t)*q
   move(-1,-42,106+7*cos(t*7),-.62,q)
   move(1,177,164,-.25,q)
   for(let i=0;i<3;i++)event('bubble',.55+i*.41,1.5,-277-i*19,-245-i*44,-50,-83,30+i*15)
   event('spark',2.57,.94,385,-213,55,-44,81)
   event('spark',2.76,.72,336,-194,54,-72,44)
 }
 if(type==='pat'){
   const love=gate(t,.65,.95,3.57,4.06)
   v.palm=gate(t,.05,.59,3.38,3.98)
   const press=bump(t,.52,.88,1.34)+bump(t,1.31,1.68,2.12)+bump(t,2.08,2.62,3.45)
   v.press=press
   v.rub=102*sin((t-.54)*5.11)*love
   v.happy=love
   v.blink=max(love,close(t,.73,4.08))
   v.tilt=-.1*love+.093*sin(t*5.15)*love
   v.yaw=.1*sin(t*5.15-.55)*love
   v.pitch=.17*press
   v.tuft-=3.35*press+.54*love
   v.breath-=press*4.4
   v.tail+=sin((t-1.34)*10.25)*love*.87
   v.spring=-12*softBounce(t,1.2,2,7)-13*softBounce(t,2,2,7)-28*softBounce(t,3.29,1.85,6)
   v.y+=45*press
   for(const s of [-1,1])move(s,s*(155-16*press),131+16*sin(t*10),s*.76,love)
   event('heart',.85,1.16,-353,-232,-69,-203,99)
   event('heart',1.5,1.24,-417,-195,-38,-182,69)
   event('heart',2.35,1.21,-337,-261,-91,-229,114)
   event('spark',2.57,.88,-422,-176,-63,-129,59)
   event('spark',3.54,.68,341,-293,57,-44,66)
 }
 if(type==='write'){
   v.book=gate(t,.12,.77,6.05,6.79)
   v.pen=gate(t,.32,.91,5.95,6.49)
   v.path=penPath(t)
   v.focus=gate(t,.53,.98,5.44,5.96)
   v.blink=close(t,.48,2.95,5.58,6.43)
   const line=v.path.dx/200
   v.look=line*v.focus*.93
   v.lookY=v.book
   v.yaw=.23*line*v.focus
   v.pitch=.22*v.focus+.023*sin(t*13)*v.focus
   v.tilt=(.065*line+.034*cos(13*t))*v.focus
   v.y=-43*v.book-42*bump(t,5.43,5.83,6.26)
   v.happy=gate(t,5.41,5.63,6.01,6.32)
   v.tail+=.34*sin(11*t)*v.focus
   v.tuft+=.34*sin(8*t)*v.focus
   event('spark',5.48,.74,319,-124,70,-94,74)
   event('spark',5.62,.82,373,-152,62,-137,49)
 }
 if(['doze','dream','wake'].includes(type)){
   const enter=type==='doze',exit=type==='wake'
   const p=enter?step(.76,2.42,t):exit?1-step(.22,1.39,t):1
   const q=enter?gate(t,.11,.63,1.05,1.53):exit?gate(t,.26,.56,.82,1.14):0
   const rest=enter?step(1.76,3,t):exit?1-step(0,.94,t):1
   const slow=type==='dream'?sin(t*tau/duration):0
   v.sleep=p
   v.pillow=enter?step(.79,1.36,t):exit?1-step(.94,1.65,t):1
   v.yawn=q
   v.pitch=.137*p-.143*q
   v.yaw=-.213*p
   v.tilt=-.318*p-.03*slow+.078*q
   v.breath=-p*4+.96*slow+.2*q
   v.y=-83*v.pillow+56*p+6*slow-83*(enter?bump(t,.7,1.09,1.61):exit?bump(t,.87,1.32,1.76):0)
   v.spring=enter?softBounce(t,1.51,2,5)*30:exit?softBounce(t,1.68,2,6)*22:0
   v.tuft=3.6*p+slow*.4
   v.tail=-.52*p-.46*slow
   v.drop=-1.27*p-.63*slow
   v.blink=enter?max(.6*q,step(1.1,1.87,t)):exit?1-step(.75,1.26,t)+close(t,1.57,1.93):1
   v.glint=rest*.6
   for(const s of [-1,1]){
     move(s,s*242,36,-s*.67,q)
     move(s,119*s-46,180+15*s,s*.13,p)
     const f=v.feet[s<0?0:1];f[1]-=103*v.pillow
   }
   if(type==='dream'){
     event('bubble',0,2.7,323,-157,85,-194,51)
     event('bubble',1.39,2.61,375,-169,85,-219,33)
     event('spark',.28,1.7,-403,-330,-50,-75,50)
   }
 }
 if(type==='walk'){
   const u=t/6,angle=tau*u,cycle=angle*5,step=cycle*2
   const lead=sin(angle)
   const forward=clamp(abs(lead)*4)*m
   const side=-Math.tanh(lead*4.2)*m
   v.travel=.5*(cos(angle)-1)
   v.x=54*(.5*cos(angle)-.5)
   v.yaw=.416*side
   v.pitch=-.069*forward+.056*cos(step)*m
   v.tilt=.113*sin(cycle-.45)*m+.092*side
   v.breath=1.66*cos(step-.84)*m
   v.tuft=1.28*sin(cycle-.88)*m-.97*side
   v.tail=1.31*sin(cycle-1.45)*m+.6*sin(step)*m
   v.look=side*.86;v.blink=close(t,1.42,2.91,4.7)
   v.y=-abs(sin(cycle))*19*m
   v.drop=.87*sin(step-1.3)*m
   for(const s of [-1,1]){
     const j=cycle+(s>0?PI:0)
     const lift=pow(max(0,sin(j)),1.5)*m
     const stride=cos(j)*m
     const f=v.feet[s<0?0:1]
     f[0]=s*(81-3*m)+stride*side*43; f[1]=342-v.y-57*lift;f[2]=.41*stride+.13*side;f[3]=.28*stride
     move(s,151*s-76*stride*side,164+24*sin(j),s*.41-.63*stride,m)
   }
 }
 if(type==='wave'||type==='wish'){
   const k=gate(t,.12,.52,2.28,2.8),w=sin(10.8*t)
   v.tilt=-.17*k+.06*w*k
   v.happy=gate(t,.6,.86,1.75,2.12)
   v.blink=max(v.happy,close(t,.54,2.42))
   v.y=type==='wish'?-97*abs(sin(2*PI*t/2.52))*k:-24*k
   for(const s of [-1,1])if(type==='wish'||s===1)move(s,s*(296+w*44),61+38*cos(10.8*t),-s*(.97+.55*w),k)
   for(let i=0;i<5;i++){const s=i%2?-1:1;event('spark',.47+.31*i,.84,s*362,-116,s*84,-125,66)}
 }
 if(scenes[type])perform(v,{gate,bump,step,move,close,event,softBounce})
 return v
}
