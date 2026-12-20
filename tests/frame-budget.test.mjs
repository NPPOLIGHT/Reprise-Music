import {test} from 'node:test'
import assert from 'node:assert/strict'
import {FrameClock,PaintBudget} from '../src/frame-budget.ts'

test('display deadlines respect the visual budget at 60, 90 and 120 Hz',()=>{
  for(const hz of [60,90,120])for(const fps of [8,15,30,60]) {
    const clock=new FrameClock()
    let count=0
    for(let tick=0;tick<hz*10;tick++)if(clock.due(tick*1000/hz,fps))count++
    assert.equal(count,10*fps,hz+' Hz / '+fps+' FPS')
    assert.ok(clock.due(18000,fps))
    assert.ok(!clock.due(18001,fps))
    clock.reset()
    assert.ok(clock.due(18002,fps))
  }
})

test('details accelerate briefly, shed load under pressure and recover',()=>{
  for(const handheld of [true,false]) {
    const budget=new PaintBudget()
    const rate=(now)=>budget.rate(now,handheld,true,false,false)
    assert.equal(rate(0),30)
    budget.transition(1)
    assert.equal(rate(2),60)
    assert.equal(budget.rate(2,handheld,true,true,false),8)
    assert.ok(budget.rate(2,handheld,true,false,true)<=20)
    budget.sample(10,60,16,8)
    assert.equal(rate(11),60)
    budget.sample(26,60,16,1)
    budget.sample(43,60,17,1)
    assert.equal(rate(1000),30)
    assert.equal(budget.rate(1000,handheld,false,false,false),handheld?15:30)
    for(const elapsed of [1000,1100,1200])budget.sample(elapsed,30,100,1)
    budget.transition(1220)
    assert.equal(rate(1300),handheld?15:20)
    assert.equal(rate(5210),30)
  }
})
