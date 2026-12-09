import {afterEach,expect,it,vi} from 'vitest';
import {captureReportVerification} from './report-verification';
afterEach(()=>vi.unstubAllGlobals());
function fixture(hash:string,path='/life/reports'){
  const replaceState=vi.fn(),dispatchEvent=vi.fn();
  const value={location:{pathname:path,search:'?view=mail',hash},history:{state:{scroll:1},replaceState},dispatchEvent};vi.stubGlobal('window',value);return value;
}
it('discards a legacy inbox fragment on the archive URL without dispatching a verification action',()=>{
  const f=fixture('#verify='+'a'.repeat(43),'/life/reports/');captureReportVerification();
  expect(f.history.replaceState).toHaveBeenCalledWith({scroll:1},'','/life/reports/?view=mail');
  expect(f.dispatchEvent).not.toHaveBeenCalled();
});
it('strips malformed verification fragments without retaining them and leaves unrelated anchors alone',()=>{
  const f=fixture('#verify=invalid-private-input');captureReportVerification();expect(f.history.replaceState).toHaveBeenCalledOnce();
  const unrelated=fixture('#other-section');captureReportVerification();expect(unrelated.history.replaceState).not.toHaveBeenCalled();
  const otherPath=fixture('#verify='+'a'.repeat(43),'/blog');captureReportVerification();expect(otherPath.history.replaceState).not.toHaveBeenCalled();
});
it('clears the fragment if URL replacement fails',()=>{
  const f=fixture('#verify='+'b'.repeat(43));f.history.replaceState.mockImplementation(()=>{throw Error('Blocked');});
  captureReportVerification();expect(f.location.hash).toBe('');
});
