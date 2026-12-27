/* ShieldBlock GTM/gtag surrogate (fires event_callback immediately, sends zero tracking) */
(() => {
  const dl = Array.isArray(window.dataLayer) ? window.dataLayer : [];
  const origPush = dl.push.bind(dl);
  dl.push = function sbPush(...items) {
    for (const item of items) {
      if (item && typeof item === 'object' && typeof item.eventCallback === 'function') {
        try { setTimeout(item.eventCallback, 0); } catch {}
      }
    }
    return origPush(...items);
  };
  window.dataLayer = dl;

  if (typeof window.gtag !== 'function') {
    window.gtag = function gtagStub(...args) {
      for (const arg of args) {
        if (arg && typeof arg === 'object' && typeof arg.event_callback === 'function') {
          try { setTimeout(arg.event_callback, 0); } catch {}
        }
      }
      dl.push(args);
    };
  }
})();
