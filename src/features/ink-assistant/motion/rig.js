import * as T from 'three'
import {pose,inkLines,ease} from './motion.js'
const {sin,cos,PI,max,min,abs,sqrt}=Math
const cap=(n,a=0,b=1)=>min(b,max(a,n)),mix=(x,y,t)=>x+(y-x)*t
const spec={
  whale:['treasures',35,63,408,375],glass:['treasures',475,32,778,402],plane:['treasures',848,72,1218,371],
  letter:['treasures',33,488,392,751],gift:['treasures',451,430,801,790],star:['treasures',876,453,1202,773],
  bun:['treasures',35,852,394,1188],bitten:['treasures',436,849,793,1187],flower:['treasures',813,845,1231,1171],
  body:['body',180,32,1080,1150],pawL:['props',52,1190,247,1340],pawR:['props',286,1190,480,1340],
  pat:['props',30,175,510,461],book:['props',8,683,508,871],pillow:['props',515,660,1012,911],
  pen:['props',614,126,929,508],heart:['props',544,1186,701,1333],spark:['props',710,1185,834,1328],bubble:['props',847,1196,970,1327],
  brightL:['eyes',349,96,537,284],brightR:['eyes',710,96,896,284],smile:['eyes',578,234,671,292],
  drowsyL:['eyes',358,403,550,524],drowsyR:['eyes',699,402,892,523],yawn:['eyes',599,470,652,533],
  happyL:['eyes',355,609,550,683],happyR:['eyes',704,609,900,683],laugh:['eyes',579,656,670,736],
  shutL:['eyes',357,819,551,895],shutR:['eyes',701,819,890,895],calm:['eyes',585,865,664,906],
  focusL:['eyes',348,960,547,1174],focusR:['eyes',698,960,899,1174],little:['eyes',581,1124,668,1175]
}
function add(parent,obj=new T.Group()){parent.add(obj);return obj}
function set(obj,x,y,z,angle=0,s=1,sy=s){
 obj.position.set(x,-y,z);obj.rotation.z=-angle;obj.scale.set(s,sy,1)
}
function point(M,x,y,z){
 const q=new T.Vector3(x,-y,z).applyMatrix4(M)
 return [q.x,-q.y,q.z]
}
// Depth profile of the ink body; positions are in original texture pixels.
function shell(x,y){
 const m=(x-9)/411,l=(y+11)/391
 return 305*Math.pow(max(0,1-m*m-l*l),.63)*(1-ease((-y-236)/182))+152*ease((-y-217)/168)*(1-ease((-y-394)/203))
}
export async function rig(canvas,pixels=720,props=false){
 const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true,preserveDrawingBuffer:true})
 renderer.setSize(pixels,pixels,false)
 const tex={},loader=new T.TextureLoader()
 const sources=['body','props','eyes']
 if(props)sources.push('treasures')
 await Promise.all(sources.map(async n=>{
   let image=tex[n]=await loader.loadAsync(new URL(`./assets/${n}.png`,import.meta.url).href)
   image.colorSpace=T.SRGBColorSpace
   image.minFilter=T.LinearMipMapLinearFilter
   image.magFilter=T.LinearFilter
   image.anisotropy=4
 }))
 const scene=new T.Scene(),camera=new T.OrthographicCamera(-726,726,922,-530,1,6000)
 camera.position.z=2700
 const rects={}
 const materials=[]
 function cel(parent,id,z,div=1,curve=0){
   const [file,x0,y0,x1,y1]=spec[id],w=x1-x0,h=y1-y0
   const texture=tex[file],sz=texture.image
   if(!rects[id]){
     const geo=new T.PlaneGeometry(w,h,div,div)
     const {uv,position:p}=geo.attributes
     for(let i=0;i<uv.count;i++){
       const u=uv.getX(i),v=uv.getY(i)
       uv.setXY(i,(x0+w*u)/sz.width,1-(y0+h*(1-v))/sz.height)
       if(curve)p.setZ(i,curve*(1-(2*u-1)**2)*(1-(2*v-1)**2))
     }
     rects[id]=geo
   }
   const mat=new T.MeshBasicMaterial({map:texture,transparent:true,depthWrite:false,depthTest:false,alphaTest:.063,side:T.DoubleSide})
   mat.forceSinglePass=true;materials.push(mat)
   const obj=add(parent,new T.Mesh(rects[id],mat))
   obj.renderOrder=z;obj.frustumCulled=false
   return obj
 }
 const floor=add(scene),actor=add(scene),hull=add(actor),shellGroup=add(hull)
 const feet=[cel(floor,'pawL',6,6,12),cel(floor,'pawR',7,6,12)]
 const body=cel(shellGroup,'body',9,76)
 const p=body.geometry.attributes.position,bind=[]
 p.setUsage(T.DynamicDrawUsage)
 for(let i=0;i<p.count;i++){
    const x=p.getX(i)+30,y=-p.getY(i)-189
    const root=ease((-y-241)/387),tuft=ease((-y-350)/327)
    const fringe=ease((x-183)/177)*ease((-y+3)/103)*ease((y+405)/223)
    const tail=ease((x-214)/179)*ease((y+140)/166)
    bind.push({x,y,z:shell(x,y),root,tuft,fringe,tail})
 }
 function skin(v){
   const bend=-v.tuft*.233,roll=v.tail*.253,lean=v.tilt*.36
   const yaw=hull.rotation.y,pitch=hull.rotation.x
   for(let i=0;i<bind.length;i++){
     const {x,y,z,root,tuft,fringe,tail}=bind[i]
     const ax=bend*root+lean*tuft,tx=x-15,ty=y+393
     const rx=cos(ax)*tx-sin(ax)*ty+15,ry=sin(ax)*tx+cos(ax)*ty-393
     const b=-roll*tail,dx=rx-204,dy=ry-224
     const fw=sin(v.t*4.8+(x+y)*.01)*v.tail
     let X=cos(b)*dx-sin(b)*dy+204+fringe*12*fw
     let Y=sin(b)*dx+cos(b)*dy+224+fringe*(14*v.tail+9*fw)
     let Z=z+tuft*28*sin(ax)+tail*(72*v.tail-75*v.yaw)
     // The plume and tail arc through depth around their own roots.
     X+=((-1.6*yaw)*tuft+v.sleep*-.91*tuft)*62
     Y+=v.sleep*44*tuft-pitch*20*root
     p.setXYZ(i,X,-Y,Z)
   }
   p.needsUpdate=true
 }
 const blush=[-1,1].map(s=>{
   const geom=new T.PlaneGeometry(129,62)
   const mat=new T.ShaderMaterial({transparent:true,depthTest:false,depthWrite:false,uniforms:{strength:{value:0}},
      vertexShader:'varying vec2 q;void main(){q=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader:'varying vec2 q;uniform float strength;void main(){gl_FragColor=vec4(1.,.38,.43,strength*(1.-smoothstep(.0,1.,dot(q,q))));}'})
   const cheek=add(shellGroup,new T.Mesh(geom,mat))
   materials.push(mat);rects['cheek'+s]=geom
   set(cheek,s*178,47,shell(178,47)+10)
   cheek.rotation.y=.36*s;cheek.renderOrder=14
   return cheek
 })
 const eyes={},mouth={}
 for(const k of ['bright','drowsy','happy','shut','focus'])eyes[k]=['L','R'].map(s=>cel(shellGroup,k+s,15,8,11))
 for(const k of ['smile','laugh','calm','yawn','little'])mouth[k]=cel(shellGroup,k,14,4,4)
 const frontPaws=['pawL','pawR'].map(n=>cel(scene,n,39,8,16))
 const drop=cel(shellGroup,'bubble',11,5,10)
 const hand=cel(scene,'pat',42,8,14)
 const pillow=cel(scene,'pillow',3,14,26)
 const note=add(scene),book=cel(note,'book',24,10,8)
 const fountain=add(scene),pen=cel(fountain,'pen',34,4,6)
 // The origin of the pen joint is the bottommost pixel of the nib.
 pen.position.set(-146,180,0)
 const treasures=new Map()
 if(props)for(const [key,[source]] of Object.entries(spec)){
    if(source!=='treasures')continue
    const part=cel(scene,key,36,12,key==='letter'||key==='plane'?3:14)
    if(key==='glass'){
      // Only the pane transmits light. Keep the painted bevel, handle and glints intact.
      part.material.onBeforeCompile=shader=>{
        shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`#include <map_fragment>
          float distanceToLens = length(vMapUv * 1254.0 - vec2(605.0,1089.0));
          diffuseColor.a *= mix(0.18,1.0,smoothstep(87.0,99.0,distanceToLens));`)
      }
    }
    treasures.set(key,part)
 }
 let fx={}
 for(let id of ['heart','spark','bubble'])fx[id]=Array.from({length:6},()=>cel(scene,id,51,4))
 const lines=inkLines.map((line,i)=>{
    const curve=new T.CatmullRomCurve3(line.map(([x,y])=>new T.Vector3(x,-y-4,13)))
    const tube=new T.TubeGeometry(curve,120,1.56,5,false)
    const mat=new T.MeshBasicMaterial({color:0x374559,transparent:true,depthTest:false,depthWrite:false})
    const penLine=add(note,new T.Mesh(tube,mat));penLine.renderOrder=29
    return penLine
 })
 function expression(v){
   const lid=v.blink>.8?(v.happy>.32?'happy':'shut'):v.blink>.27?'drowsy':v.focus>.5?'focus':'bright'
   const talk=v.yawn>.25?'yawn':v.happy>.41?'laugh':v.sleep>.41?'calm':v.focus>.4?'little':v.lip>.45?'yawn':'smile'
   for(const [k,obj] of Object.entries(mouth))obj.visible=k===talk
   for(const [k,pair] of Object.entries(eyes))pair.forEach(o=>o.visible=k===lid)
   for(const [j,obj] of eyes[lid].entries()){
     const s=j===0?-1:1
     const x=s*119+v.look*14,y=-6+v.lookY*10+(lid==='drowsy'?20:lid==='shut'?7:lid==='focus'?-9:0)
     const size=lid==='bright'?.645:lid==='focus'?.625:lid==='drowsy'?.642:.65
     set(obj,x,y,shell(x,y)+5,s*.012,size,size*(1-v.blink*.06))
     obj.rotation.y=s*.17
   }
   const x=2+v.look*3
   set(mouth[talk],x,49,shell(x,49)+5,0,talk==='yawn'?.88:talk==='laugh'?.712:.66)
 }
 function foreground(v){
   let hands=[v.left,v.right].map(([x,y,r])=>[...point(shellGroup.matrixWorld,x,y,shell(x,y)+49),r+v.tilt])
   note.visible=v.book>0;fountain.visible=v.pen>0
   if(v.book>0){
     const k=v.book,b=v.pen
     set(note,-7+48*(1-k),286+132*(1-k),393,-.09*(1-k),1.308*k,1.087*k)
     note.rotation.x=-.24
     note.updateMatrixWorld()
     const {done,dx,dy,angle}=v.path
     const [x,y,z]=point(note.matrixWorld,dx,dy+4,16)
     set(fountain,x-56*(1-b),y-40*(1-b),z+13,angle-.30*ease((dx+269)/186)-.13*(1-b),b*.82)
     fountain.rotation.y=angle*.49
     fountain.updateMatrixWorld()
     const grip=point(fountain.matrixWorld,-124, -105,16)
     const rest=point(note.matrixWorld,139,-74,23)
     hands[0]=hands[0].map((n,i)=>mix(n,i===3?-.5+angle:grip[i],b))
     hands[1]=hands[1].map((n,i)=>mix(n,i===3?.16:rest[i],k))
     for(let i=0;i<4;i++)lines[i].geometry.setDrawRange(0,Math.round(cap(done-i)*120)*30)
   }
   frontPaws.forEach((o,i)=>{
      const [x,y,z,r]=hands[i],f=.624+z/3600
      set(o,x,y,z,r,f,f*.85)
   })
   hand.visible=v.palm>0
   if(hand.visible){
     const q=v.palm
     const top=point(shellGroup.matrixWorld,62+.49*v.rub,-451,116)
     set(hand,top[0]+94+v.rub+213*(1-q),top[1]-72-202*(1-q),462,.342+.0017*v.rub,q*1.022)
     hand.material.opacity=cap(q*2)
   }
   for(const obj of treasures.values())obj.visible=false
   for(const item of v.props||[]){
      const obj=treasures.get(item.id)
      if(!obj)continue
      const [,x0,,x1]=spec[item.id]
      obj.visible=true;obj.renderOrder=item.depth
      set(obj,item.x,item.y,406,item.angle,item.size/(x1-x0))
      obj.rotation.x=item.pitch;obj.rotation.y=item.yaw
   }
   for(const list of Object.values(fx))for(const slot of list)slot.visible=false
   const count={heart:0,spark:0,bubble:0}
   for(let i=0;i<v.particles.length;i++){
     const {kind,x,y,spin,size}=v.particles[i]
     const obj=fx[kind][count[kind]++]
     if(!obj)continue
     obj.visible=true;set(obj,x,y,540,spin,size/125)
   }
 }
 function render(type,t,gaze){
   const v=pose(type,t)
   if(gaze&&!gaze.care){
      // Retain the authored blink, gesture, feet and breath. Only the eye,
      // neck and delayed plume bones participate in an attentive turn.
      const a=gaze.attention
      const eyeOpen=1-ease((v.blink-.2)/.58)
      v.look=v.look*(1-a)+1.18*gaze.eyeX*eyeOpen
      v.lookY=v.lookY*(1-a)+1.08*gaze.eyeY*eyeOpen
      v.yaw=v.yaw*(1-a)+gaze.headX*.148
      v.pitch=v.pitch*(1-a)+gaze.headY*.104
      v.tilt=v.tilt*(1-a*.86)+gaze.headX*.038
      v.tuft+=(gaze.headX-gaze.eyeX)*.16
      v.drop+=gaze.headY*.09
   }
   const caress=gaze?.care
   for(const c of blush){c.visible=!!caress||!!v.blush;c.material.uniforms.strength.value=.45*(caress?.intensity||0)+(v.blush||0)}
   if(caress){
      const {intensity:k,t:clock}=caress,lean=gaze.rub*k
      v.palm=0;v.particles=[]
      v.blink=k;v.happy=k;v.look=v.lookY=0
      v.tilt=(.075*sin(clock*5.35)-.06)*k+.16*lean
      v.yaw=.19*lean+.065*sin(clock*5.1)*k
      v.pitch=.075*k*(1+.45*sin(clock*6))
      v.tuft=-1.28*k+.35*sin(clock*5.2)*k-.6*lean
      v.breath=sin(clock*5.1)*k*1.4
      v.x=lean*34;v.y=(4+12*sin(clock*6.2))*k;v.spring=0
      v.tail=k*sin(clock*6.6);v.drop=k*cos(clock*6.6)
   }
   const roll=v.roll||0
   set(actor,v.x-22-162*sin(roll),v.y+v.spring+162*(cos(roll)-1),0,v.tilt+roll)
   hull.rotation.set(v.pitch,v.yaw,0,'YXZ')
   const scaleY=1+v.breath*.021-.065*v.sleep,scaleX=1-v.breath*.012+.019*v.sleep
   set(shellGroup,0,334*(1-scaleY),0,0,scaleX,scaleY)
   skin(v);expression(v)
   const r=v.tail*.26
   const dx=231,dy=-280
   set(drop,204+dx*cos(r)+dy*sin(r)-v.swirl*101,224+dy*cos(r)-dx*sin(r)-v.drop*22-174*v.swirl,39+43*v.tail,0,.674)
   actor.updateMatrixWorld()
   for(const [j,obj] of feet.entries()){
     const [x,y,rot,z]=v.feet[j]
     const scale=.55+.09*z
     const [a,b]=point(shellGroup.matrixWorld,x,328,0)
     const h=b-abs(x)*.085-2
     const cy=min(h+10,y+v.y+v.spring)
     const r=cap(sin(roll*.5)*12)
     const [ax,ay]=point(actor.matrixWorld,x,y-25,0)
     set(obj,mix(a*.32+.68*(v.x-22+x),ax,r),mix(cy,ay,r),z*198-40,rot+roll,scale+.068,.57+z*.23)
     obj.visible=v.pillow<.92
     obj.renderOrder=z>.023?12:6
   }
   pillow.visible=v.pillow>.005
   if(pillow.visible)set(pillow,-15,280+143*(1-v.pillow),-66,0,1.87*v.pillow,1.37*v.pillow-v.breath*.007*v.pillow)
   foreground(v)
   renderer.render(scene,camera)
 }
 return {render,dispose(){for(const a of [...Object.values(tex),...materials,...Object.values(rects)])a.dispose();renderer.dispose()}}
}
