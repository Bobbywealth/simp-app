import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useInitialPlanLaunch } from '../useInitialPlanLaunch';
afterEach(()=>vi.useRealTimers());
const url='https://mysimp.com/experiences/initial-plan';
function deferred(){
  let resolve!:(v:string|undefined)=>void;
  const read=vi.fn(()=>new Promise<string|undefined>(r=>{resolve=r;}));
  return {read, resolve:(v:string|undefined)=>resolve(v)};
}
describe('native initial plan routing',()=>{
  it('routes the canonical cold launch once, after retrieving it',async()=>{
    const read=vi.fn().mockResolvedValue(url), nav=vi.fn();
    const {result}=renderHook(()=>useInitialPlanLaunch(true,'start',nav,read));
    await act(async()=>{});
    expect(result.current.pending).toBe(false); expect(nav).toHaveBeenCalledExactlyOnceWith('/experiences/initial-plan');
  });
  it('does not allow a delayed cold callback to replace a fresh native navigation',async()=>{
    const d=deferred(),nav=vi.fn();const {result}=renderHook(()=>useInitialPlanLaunch(true,'start',nav,d.read));
    expect(result.current.pending).toBe(true);
    act(()=>result.current.finish());nav('/messages/fresh');
    await act(async()=>d.resolve(url));
    expect(result.current.pending).toBe(false);expect(nav).toHaveBeenCalledExactlyOnceWith('/messages/fresh');
  });
  it('does not override a changed browser route or stay loading if native return is late',async()=>{
    const d=deferred(),nav=vi.fn();
    const {result,rerender}=renderHook(({key})=>useInitialPlanLaunch(true,key,nav,d.read),{initialProps:{key:'start'}});
    rerender({key:'new'}); await act(async()=>d.resolve(url));
    expect(result.current.pending).toBe(false);expect(nav).not.toHaveBeenCalled();
  });
  it('bounds native launch wait and ignores a response after timeout',async()=>{
    vi.useFakeTimers();const d=deferred(),nav=vi.fn();const {result}=renderHook(()=>useInitialPlanLaunch(true,'start',nav,d.read));
    act(()=>vi.advanceTimersByTime(1501)); expect(result.current.pending).toBe(false);
    await act(async()=>d.resolve(url)); expect(nav).not.toHaveBeenCalled();
  });
  it('does not read a native launch on web',()=>{
    const nav=vi.fn(),read=vi.fn();const {result}=renderHook(()=>useInitialPlanLaunch(false,'start',nav,read));
    expect(result.current.pending).toBe(false);expect(read).not.toHaveBeenCalled();
  });
});
