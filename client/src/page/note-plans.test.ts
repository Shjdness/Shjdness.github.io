import { expect,it } from 'vitest';
import { currentWindow,icPlanBody,milestones,nextAction,readWindow } from './note-plans';

it('builds the requested calendar period including a leap day and a year boundary',()=>{
    expect(currentWindow('month','2028-02-29')).toEqual({period:'month',start:'2028-02-01',end:'2028-02-29'});
    expect(currentWindow('quarter','2026-12-08')).toEqual({period:'quarter',start:'2026-10-01',end:'2026-12-31'});
    expect(readWindow('{"period":"month","start":"2026-02-30","end":"2026-03-03"}')).toBeUndefined();
});
it('counts only milestone tasks and extracts the next action for the existing daily planner',()=>{
    expect(milestones(icPlanBody)).toEqual({done:0,total:4});
    expect(milestones(icPlanBody.replace('- [ ]','- [x]')+'\n- [x] separate section')).toEqual({done:1,total:4});
    expect(nextAction(icPlanBody)).toContain('选定本月只推进的一块电路');
    expect(nextAction('## 下一步\n\n## 成果证据\n无')).toBeUndefined();
});
