'use strict';
(() => {
  const root = document.querySelector('#workspaces');
  window.ChipOpenboxPaneResizer.attach(root);
  const buttons = [...document.querySelectorAll('button[data-layout]')];
  const channel = window.ChipOpenboxChannel;
  const frames = new Map(['scripts', 'chip', 'board'].map(name => [name, document.querySelector('#' + name + '-frame')]));
  const connections = new window.ChipOpenboxComponentConnections.ComponentConnections(frames);
  const flash = new window.ChipOpenboxFlash.Session();
  const workflows = new Map([
    ['flash', flash], ['standalone', window.ChipOpenboxStandalone], ['debug', window.ChipOpenboxDebug]
  ]);
  let activity = null;
  let chipPreview = null;
  let flashRequests = 0;
  let chipTarget = null; // chip view's device and the build targets it accepts

  function send(to, type, payload = {}) {
    frames.get(to).contentWindow.postMessage(channel.envelope('openbox', to, type, payload), '*');
  }
  const headings=window.ChipOpenboxPaneHeading.host({root,send});
  function state() { return { image: flash.current(), activity, chipPreview, chipTarget }; }
  function sync(name) { send(name, 'host:sync', state()); }
  function notify() {
    for (const name of frames.keys()) send(name, 'host:state', state());
  }
  for (const button of buttons) button.addEventListener('click', () => {
    root.dataset.layout = button.dataset.layout;
    buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
    connections.draw();
    for (const name of frames.keys()) send(name, 'view:refresh');
  });
  window.addEventListener('message', event => {
    const message = event.data;
    if (event.origin !== channel.origin() || !channel.isMessage(message) ||
        message.to !== 'openbox' || !frames.has(message.from) ||
        event.source !== frames.get(message.from).contentWindow) return;
    if(message.type==='component:view'){headings.update(message.from,message.payload);return;}
    if (message.type === 'view:ports') { connections.receive(message.from, message.payload); return; }
    if (message.type === 'component:ready') { connections.clear(message.from); sync(message.from); return; }
    if (message.from === 'scripts' && message.type === 'scripts:image') {
      try {
        flash.select(message.payload.image);
        activity = null;
        chipPreview = null;
      } catch (error) {
        flash.select(null);
        chipPreview = null;
        activity = { workflow: 'flash', status: 'invalid', message: error.message };
      }
      notify();
      return;
    }
    if (message.from === 'chip' && message.type === 'chip:target') {
      const target = message.payload;
      chipTarget = typeof target.id === 'string' && Array.isArray(target.buildProfiles)
        ? { id: target.id, label: String(target.label || target.id), buildProfiles: target.buildProfiles.filter(id => typeof id === 'string'), executable: !!target.executable }
        : null;
      notify();
      return;
    }
    // The chip reports what it did with a Flash request (programmed or refused).
    if (message.from === 'chip' && message.type === 'chip:flash' && typeof message.payload.message === 'string') {
      activity = { workflow: 'flash', status: String(message.payload.status || 'done'), message: message.payload.message };
      notify();
      return;
    }
    if (message.from === 'board' && message.type === 'workflow:request' &&
        workflows.has(message.payload.workflow)) {
      const outcome = workflows.get(message.payload.workflow).request();
      activity = { workflow: outcome.workflow, status: outcome.status, message: outcome.message };
      // Each press is a new request, so the chip reprograms even an unchanged image.
      if (outcome.workflow === 'flash' && outcome.image) chipPreview = { ...outcome.image, request: ++flashRequests };
      notify();
    }
  });
  for (const [name, frame] of frames) {
    frame.addEventListener('load', () => { connections.clear(name); sync(name); });
    sync(name);
  }
})();
