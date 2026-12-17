// An original, deterministic jacket for the demo and files with no embedded
// artwork. Each file gets a slightly different skyline without a network call.
export function jacket(canvas:HTMLCanvasElement, key:string) {
  const c=canvas.getContext('2d')!
  canvas.width=canvas.height=900
  let state=17
  for (const char of key) state=(Math.imul(state,31)+char.charCodeAt(0))>>>0
  function random() {
    state=(Math.imul(state,1664525)+1013904223)>>>0
    return state/4294967296
  }
  const background=(y:number,h:number,colors:string[])=>{
    const grad=c.createLinearGradient(0,y,0,y+h)
    colors.forEach((col,i)=>grad.addColorStop(i/(colors.length-1),col))
    c.fillStyle=grad
    c.fillRect(0,y,900,h)
  }
  function line(points:number[][],color:string,width=1) {
    c.strokeStyle=color
    c.lineWidth=width
    c.beginPath()
    points.forEach(([x,y])=>c.lineTo(x,y))
    c.stroke()
  }
  function shape(points:number[][],color:string) {
    c.fillStyle=color
    c.beginPath()
    points.forEach(([x,y])=>c.lineTo(x,y))
    c.closePath()
    c.fill()
  }
  if (key==='glass') {
    background(0,900,['#20444b','#74968a','#e3d59e','#5c8b70','#214c40'])
    const circle=(x:number,y:number,r:number,fill:string)=>{
      c.fillStyle=fill;c.beginPath();c.arc(x,y,r,0,2*Math.PI);c.fill()
    }
    circle(570,221,73,'#fff4c9')
    for(let i=0;i<190;i++) circle(random()*900,random()*340,random()*2,'#f9f0bdbb')
    for (let j=0;j<3;j++) {
      for (let i=0;i<230;i++) {
        const x=random()*900, y=260+j*70+random()*130+130*Math.sin(Math.PI*x/900)
        circle(x,y,22+random()*50,['#668575','#486f5e','#2e574e'][j])
      }
    }
    shape([[0,580],[900,571],[900,900],[0,900]],'#254c42')
    const edge='#263e32'
    const glow=c.createRadialGradient(446,534,16,446,534,340)
    glow.addColorStop(0,'#ffdc87')
    glow.addColorStop(1,'#fbc26836')
    c.fillStyle=glow;c.fillRect(175,398,549,250)
    shape([[167,412],[442,198],[733,412]],'#fce9b280')
    for(let x=182;x<720;x+=48) {
      line([[x,644],[x,411],[442+(x-442)*.14,229]],edge,5)
      line([[x+4,620],[x+4,413]],'#ffeaab85',2)
    }
    line([[167,652],[167,412],[442,198],[733,412],[733,652]],edge,12)
    for (const v of [412,485,573,640]) line([[167,v],[733,v]],edge,7)
    line([[155,415],[442,189],[745,415]],'#ffe8b6',3)
    shape([[412,652],[412,495],[485,495],[485,652]],'#ffd892')
    line([[409,652],[409,495],[485,495],[485,652]],edge,9)
    shape([[433,647],[472,647],[633,900],[256,900]],'#d1a774')
    for(let i=0;i<2000;i++) {
      const x=random()*900, y=545+random()*412
      if (Math.abs(x-445)<Math.max(48,45+(y-646)*0.55)) continue
      const r=random()*random()*24+2
      c.fillStyle=['#143b35','#82a574','#386a50','#355f41','#092f2c'][i%5]
      c.beginPath();c.ellipse(x,y,r*.42,r*1.7,random()*Math.PI,0,Math.PI*2);c.fill()
      if(i%8===0) circle(x,y,random()*7+1,i%3===0?'#ff8d62':'#f7d69c')
    }
    for(let i=0;i<150;i++){
      const x=random()*900, y=225+random()*658
      circle(x,y,random()*3.4,'#fff7b1be')
    }
  } else if (key==='metro') {
    background(0,900,['#160f3b','#76538b','#ec786f','#fda559','#160f32'])
    for(let i=0;i<220;i++){
      c.fillStyle='#ffe5c6c7';c.fillRect(random()*900,random()*340,random()*2.8,1.5)
    }
    c.save()
    c.beginPath();c.arc(334,358,142,0,Math.PI*2);c.clip()
    background(210,298,['#fff8db','#ffb976','#fc6a71'])
    for(let i=0;i<22;i++) {
      c.fillStyle='#df5f7188';c.fillRect(186,359+i*9,318,1+i*.3)
    }
    c.restore()
    for(let j=0;j<3;j++) {
      for (let x=0;x<910;) {
        const w=22+random()*60, y=305+105*j+random()*106-120*Math.cos(x*.007)
        const tint=['#724767','#452c5b','#211b41'][j]
        c.fillStyle=tint;c.fillRect(x,y,w,670-y)
        if (random()>.6) line([[x+13,y],[x+13,y-random()*96]],tint,2)
        for(let u=x+6;u<x+w-3;u+=8) for(let k=y+8;k<602;k+=15)
          if (random()>.64) {c.fillStyle=random()>.4?'#ffc47c':'#e76b7e';c.fillRect(u,k,4,6)}
        x+=w
      }
    }
    shape([[0,577],[900,485],[900,900],[0,900]],'#141329')
    for (let k=0;k<4;k++){
      const x=k*234-48, y=526-x*.106
      shape([[x,y],[x+230,y-24],[x+230,y+60],[x,y+84]],'#b24555')
      for(let i=0;i<7;i++){
        const x1=x+9+i*31,y1=y+15-i*3.3
        shape([[x1,y1],[x1+22,y1-2.3],[x1+22,y1+28],[x1,y1+30]],'#ffda9c')
      }
    }
    for (let k=0;k<11;k++) line([[0,623+k*24],[900,528+k*13]],k%2?'#a33761':'#73446b',2+random()*6)
    for(const x of [129,704]) {
      line([[x+3,687],[x,177],[x-58,183]],'#151329',10)
      line([[x-78,210],[x+76,193]],'#151329',8)
    }
    for(let k=0;k<3;k++) {
      c.beginPath();c.strokeStyle='#151329';c.lineWidth=3
      c.moveTo(-50,115+k*46);c.quadraticCurveTo(440,330+k*38,977,76+k*46);c.stroke()
    }
  } else {
    background(0,620,['#0c2140','#255476','#6a9ea0','#edb295','#ffb77e'])
    const sun = key==='tide' ? 559 : 345+random()*245
    const glow=c.createRadialGradient(sun,362,65,sun,362,389)
    glow.addColorStop(0,'rgba(255,167,103,.68)')
    glow.addColorStop(1,'rgba(255,150,110,0)')
    c.fillStyle=glow
    c.fillRect(0,0,900,600)
    for(let i=0; i<620; i++) {
      const x=random()*900,y=random()**1.6*332, size=0.6+random()**6*2.3
      c.fillStyle='rgba(255,247,220,'+(.8*(1-y/400)*random()+0.1)+')'
      c.fillRect(x,y,size,size)
      if (i%43===0) {
        const r=2+random()*5
        line([[x-r,y],[x+r,y]],'#fff3d4a0')
        line([[x,y-r],[x,y+r]],'#fff3d4c0')
      }
    }
    c.save()
    c.beginPath()
    c.arc(sun,361,117,0,2*Math.PI)
    c.clip()
    background(240,244,['#fff7d9','#ffe4af','#ffc183'])
    c.restore()
    for (let i=0;i<55;i++) {
      const x=random()*1100-100,y=260+random()*185
      c.fillStyle='rgba(255,210,169,'+(0.04+random()*0.14)+')'
      c.fillRect(x,y,random()*210+15,random()*3+0.55)
    }
    function ridge(start:number, heights:number[],color:string,rough:number,trees=false) {
      const pts:number[][] = []
      function segment(x:number,y:number,u:number,v:number,r:number) {
        if (u-x<2) { pts.push([x,y]); return }
        const mid=(y+v)/2+(random()-0.5)*r
        segment(x,y,(x+u)*.5,mid,r*.61)
        segment((x+u)*.5,mid,u,v,r*.61)
      }
      const dx=900/(heights.length-1)
      for (let k=0;k<heights.length-1;k++)
        segment(dx*k,heights[k],dx*(k+1),heights[k+1],rough)
      shape([[0,start],...pts,[900,heights[heights.length-1]],[900,start]],color)
      if (trees) for (const [x,y] of pts) {
        const h=(0.2+random()**2)*Math.max(1,Math.abs(x-470)/22)
        shape([[x-0.2*h,y+4],[x,y-h],[x+0.22*h,y+4]],color)
      }
    }
    ridge(610,[359,309,375,344,405,445,392,421,320,363,327],'#a47d7d',50)
    ridge(610,[312,363,389,432,470,478,447,450,414,382,352],'#685f73',54)
    ridge(610,[365,401,423,482,510,516,477,457,468,430,403],'#384c62',29)
    ridge(610,[413,442,497,523,541,547,515,512,472,399,361],'#24405a',24,true)
    ridge(610,[391,468,522,546,577,575,561,555,518,490,435],'#102c43',19,true)
    for(let i=0;i<70;i++){
      c.fillStyle=random()>0.5?'#ed995a':'#fed490'
      c.fillRect(random()*900,579+random()*8,random()*3,random()*1.6+0.4)
    }
    background(590,310,['#d38e70','#977577','#365269','#163450','#0c213c'])
    for (let j=0;j<4000;j++) {
      const depth=random(), y=590+depth*310
      const x=random()*980-40
      const dist=Math.abs(x-sun)
      const lit=dist<(random()**1.75)*135+8
      c.globalAlpha=random()*(lit ? .90 : .43)
      c.fillStyle=lit ? (j%2===0 ? '#ffe0a2' : '#ffac68') : (j%3===0?'#e6b6a4':'#072341')
      c.fillRect(x,y,(4+random()*39)*(0.51+depth),0.5+depth*2)
    }
    c.globalAlpha=1
    ridge(905,[626,660,706,771,849,918,930,870,838,759,739],'#0a1b30',13,true)
    // A single small boat sets the scale of the lake.
    const x=424, y=709
    shape([[x-21,y],[x+25,y-3],[x+17,y+6],[x-15,y+6]],'#081b2e')
    line([[x,y],[x,y-69]],'#13253a',1.5)
    shape([[x-2,y-64],[x-2,y-6],[x-20,y-10]],'#efbe8e')
    shape([[x+2,y-52],[x+2,y-7],[x+21,y-10]],'#fff0ca')
    line([[x-25,y+9],[x+29,y+9]],'#ecb086',1.3)
    for (let i=0;i<7;i++) {
      const x=220+random()*145, y=216+random()*90, w=random()*11+5
      line([[x-w,y-w*.35],[x-w*.35,y-w*.23],[x,y],[x+w*.35,y-w*.36],[x+w,y-w*.51]],'#172f43',2.2)
    }
  }
  const data=c.getImageData(0,0,900,900)
  for(let i=0;i<data.data.length;i+=4) {
    const grain=(random()+random()-1)*13
    for (let j=0;j<3;j++) data.data[i+j]+=grain
  }
  c.putImageData(data,0,0)
}
