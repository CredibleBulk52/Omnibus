import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import SetupWizard from './SetupWizard';

test('a step can be skipped offline, saved credentials stay masked and only changed fields are posted', async () => {
  const data = {
    test:true, folders:[], mappings:{},
    sections:[{id:'metadata',title:'Metadata',fields:[{key:'token',label:'Token',type:'secret',configured:true},
      {key:'contact',label:'Contact',type:'text',value:'old'}],tests:[['Provider','provider']]}],
  };
  const fetchMock = vi.fn(async url => ({ok:true,json:async () => url.includes('/test/') ? {ok:true,version:'Reachable'} : data}));
  vi.stubGlobal('fetch',fetchMock);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  const host=document.createElement('div');
  document.body.append(host);
  const root=createRoot(host);
  const button = name => Array.from(host.querySelectorAll('button')).find(b => b.textContent===name);
  const click = name => act(async () => { button(name).click(); });
  try {
    await act(async () => { root.render(<SetupWizard />); });
    await click('Next · Metadata');
    expect(host.querySelector('input[type=password]').value).toBe('');
    await click('Next · Review');
    expect(host.textContent).toContain('Untested');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await click('Back');
    const input=host.querySelector('#setup-contact');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'new');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    });
    expect(button('Test Provider').disabled).toBe(true);
    await click('Save changes');
    expect(JSON.parse(fetchMock.mock.calls.find(([,o])=>o?.method==='POST')[1].body)).toEqual({contact:'new'});
    await click('Test Provider');
    expect(host.textContent).toContain('Reachable');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
