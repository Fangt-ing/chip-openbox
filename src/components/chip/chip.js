'use strict';
(() => {
  if(window.self!==window.top)document.documentElement.classList.add('embedded');
  const registry=window.ChipOpenboxChipsets;
  const selected=registry.get(new URLSearchParams(location.search).get('chipset'))||registry.get(registry.defaultId);
  const {architecture,instance,execution}=selected;
  const channel=window.ChipOpenboxChannel.connect('chip');
  const scene=window.ChipOpenboxBaseDiagram.attach({architecture,instance,channel,execution});
  // Run controls and live state for chipsets that can execute programs.
  const runner=execution?window.ChipOpenboxExecutionView.attach({execution,instance,diagram:scene,channel,
    toolbar:document.querySelector('.chip-caption'),main:document.querySelector('main')}):null;
  window.ChipOpenboxExecution=runner; // console and test access to the running session
  if(!execution)channel.subscribe(message=>{if(message.type==='host:sync')channel.send('chip:target',{id:instance.id,label:instance.label,buildProfiles:[],executable:false});});
  const options=registry.list();
  function selectChip(id) {
    if(id===instance.id||!registry.get(id))return;
    // Reload only this component to isolate diagram fixtures, observers and selection scopes.
    // Scripts, board and their working state remain in the parent workspace.
    const url=new URL(location.href);url.searchParams.set('chipset',id);location.replace(url.href);
  }
  window.ChipOpenboxCanvasZoom.attach({
    viewport:document.querySelector('.chip-canvas'),surface:document.querySelector('#chip-zoom-surface'),
    minus:document.querySelector('#zoom-out'),reset:document.querySelector('#zoom-reset'),
    plus:document.querySelector('#zoom-in'),onChange:scene.schedule
  });
  window.ChipOpenboxPorts.observe(channel,{'program-io':{selector:'#pin-program .pin-contact',side:'left'}});
  window.ChipOpenboxChipsetSelector.attach({root:document.querySelector('#chipset-picker'),options,selected:instance.id,onSelect:selectChip});
  window.ChipOpenboxPaneHeading.connect({root:document.querySelector('.chip-caption'),channel,pageUrl:()=>location.href,
    description:()=>instance.label+'. '+instance.scope+' '+(runner?runner.description():document.querySelector('#chip-preview-status').textContent),
    extra:()=>[
      {type:'chipset',id:'chipset',label:'Chipset',value:instance.id,options}
    ],onControl:(id,value)=>{if(id!=='chipset')return false;selectChip(value);return true;}
  });
})();
