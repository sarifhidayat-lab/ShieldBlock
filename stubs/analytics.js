/* ShieldBlock Google Analytics surrogate (fires hitCallback immediately, sends zero data) */
(() => {
  const noop = () => {};
  const gaName = window.GoogleAnalyticsObject || 'ga';
  const prevQ = (window[gaName] && window[gaName].q) || [];

  function runCallback(args) {
    for (const arg of args) {
      if (arg && typeof arg === 'object' && typeof arg.hitCallback === 'function') {
        try { setTimeout(arg.hitCallback, 0); } catch {}
      }
      if (typeof arg === 'function') {
        try { setTimeout(arg, 0); } catch {}
      }
    }
  }

  function gaStub(...args) {
    runCallback(args);
  }
  gaStub.l = Date.now();
  gaStub.loaded = true;
  gaStub.create = () => ({ get: noop, set: noop, send: noop });
  gaStub.getByName = () => ({ get: noop, set: noop, send: noop });
  gaStub.getAll = () => [];
  gaStub.remove = noop;

  window[gaName] = gaStub;
  for (const queued of prevQ) runCallback(queued);
  if (!window._gaq) window._gaq = { push: () => 0 };
})();
