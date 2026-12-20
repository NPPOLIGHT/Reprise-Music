export function equalizerControls(wrap:HTMLElement,bands:readonly number[],
                                  onInput:(index:number,value:number)=>void) {
  const rows=bands.map((hz,index)=>{
    const row=document.createElement('div')
    row.className='eqBand'
    const label=document.createElement('label')
    label.textContent=hz>=1000?hz/1000+' kHz':hz+' Hz'
    const field=document.createElement('input')
    field.type='range'
    field.id=label.htmlFor='eq'+index
    field.min='-12'
    field.max='12'
    field.step='0.5'
    field.value='0'
    field.setAttribute('aria-label',hz+' Hz')
    const output=document.createElement('output')
    output.id='value'+index
    output.htmlFor.add(field.id)
    const publish=()=>onInput(index,field.valueAsNumber)
    field.oninput=publish
    function step(increase:boolean) {
      const b=document.createElement('button')
      b.type='button'
      b.textContent=increase?'+':'−'
      b.title=hz+' Hz '+(increase?'增加':'减少')+' 0.5 dB'
      b.setAttribute('aria-label',b.title)
      b.setAttribute('aria-controls',field.id)
      b.onclick=()=>{
        const prior=field.value
        if(increase)field.stepUp()
        else field.stepDown()
        if(prior!==field.value)publish()
      }
      return b
    }
    row.append(label,step(false),field,step(true),output)
    return row
  })
  wrap.replaceChildren(...rows)
}
