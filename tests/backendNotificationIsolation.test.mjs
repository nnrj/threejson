import test from 'node:test';
import assert from 'node:assert/strict';
import { createThreeBoxBuiltinNotifications as nativeNotifications } from '../tools/scene-host/threebox/js/threeBoxBuiltinNotifications.js';
import { createThreeBoxBuiltinNotifications as reactNotifications } from '../apps/threebox/src/lib/threeBoxBuiltinNotifications.js';
import { getThreeBoxSettings, setThreeBoxSettings } from '../apps/threebox/src/useThreeBoxSettings.js';

for (const [name, create] of [['native', nativeNotifications], ['react', reactNotifications]]) {
  test(`${name}: switching backend during notification JSON decoding aborts transport and discards old data`, async () => {
    const saved = Object.fromEntries(['document','window','fetch'].map(key => [key,Object.getOwnPropertyDescriptor(globalThis,key)]));
    let renders = 0, releaseBody, decoding;
    const bodyStarted = new Promise(resolve => { decoding = resolve; });
    const calls = [];
    let settings = {general:{builtinNotificationsEnabled:true},ai:{builtinBackendUrl:'https://old.test',providers:[{provider:'threebox-builtin',builtinKeyBackend:'https://old.test',apiKey:'old-key'}]}};
    globalThis.window = new EventTarget();
    globalThis.document = {removeEventListener(){},createElement(){renders++;throw new Error('Stale notification reached DOM');}};
    globalThis.fetch = async (url,init) => {
      calls.push({url,init});
      return {ok:true,json:()=>{decoding();return new Promise(resolve=>{releaseBody=resolve;});}};
    };
    const notifications=create(()=>settings);
    try {
      notifications.start();
      await bodyStarted;
      assert.equal(calls[0].init.credentials,'omit');
      assert.equal(calls[0].init.redirect,'error');
      assert.equal(calls[0].init.headers.Authorization,'Bearer old-key');
      settings={...settings,ai:{...settings.ai,builtinBackendUrl:'https://new.test'}};
      // Even an old persisted provider entry cannot authorize the new host.
      await notifications.refresh();
      assert.equal(calls.length,1);
      assert.equal(calls[0].init.signal.aborted,true);
      releaseBody({notifications:[{id:'old-secret',title:'Old site',body:'private',channels:['modal']}]});
      await new Promise(setImmediate);
      assert.equal(renders,0);
    } finally {
      notifications.stop();
      for(const [key,descriptor] of Object.entries(saved)) {
        if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];
      }
    }
  });
}

test('React settings discard backend-bound keys, quota and expiry on URL or protocol change',()=>{
  const previous=structuredClone(getThreeBoxSettings());
  const storageDescriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const values=new Map();
  globalThis.localStorage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value)),removeItem:key=>values.delete(key)};
  try {
    const base=structuredClone(previous);
    base.ai.builtinBackendUrl='https://settings.test';
    setThreeBoxSettings(base);
    const issued=structuredClone(getThreeBoxSettings());
    const provider=issued.ai.providers.find(p=>p.provider==='threebox-builtin');
    assert.ok(provider);
    Object.assign(provider,{apiKey:'issued-key',builtinKeyBackend:'https://settings.test',builtinKeyExpiresAt:123,builtinQuota:{roundsRemaining:20}});
    setThreeBoxSettings(issued);
    assert.equal(getThreeBoxSettings().ai.providers.find(p=>p.provider==='threebox-builtin').apiKey,'issued-key');
    const next=structuredClone(getThreeBoxSettings());next.ai.builtinProtocolVersion='2';
    setThreeBoxSettings(next);
    const clean=getThreeBoxSettings().ai.providers.find(p=>p.provider==='threebox-builtin');
    for(const key of ['apiKey','builtinKeyBackend','builtinKeyExpiresAt','builtinQuota'])assert.equal(clean[key],undefined);
    assert.equal(clean.provider,'threebox-builtin');
  } finally {
    setThreeBoxSettings(previous);
    if(storageDescriptor)Object.defineProperty(globalThis,'localStorage',storageDescriptor);else delete globalThis.localStorage;
  }
});
