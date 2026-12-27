/* ShieldBlock AdSense surrogate (prevents anti-adblock detection) */
(() => {
  const q = Array.isArray(window.adsbygoogle) ? window.adsbygoogle : [];
  const stub = {
    loaded: true,
    length: q.length,
    push() {
      return this.length;
    }
  };
  window.adsbygoogle = stub;
})();
