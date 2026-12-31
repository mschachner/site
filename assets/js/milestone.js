// Keep the game on its own Pages origin. Send only theme and available
// space, and accept sizing updates only from this iframe.
(() => {
  const frame = document.getElementById('milestone-iframe');
  const header = document.getElementById('app-header');
  const origin = new URL(frame.src).origin;
  const root = document.documentElement;
  function layout() {
    frame.contentWindow.postMessage({
      type: 'milestone:layout',
      theme: root.dataset.theme === 'light' ? 'light' : 'dark',
      height: window.innerHeight - header.offsetHeight
    }, origin);
  }
  window.addEventListener('message', event => {
    if (event.source !== frame.contentWindow || event.origin !== origin) return;
    const data = event.data;
    if (data?.type === 'milestone:ready') layout();
    if (data?.type === 'milestone:size' && Number.isFinite(data.height)) {
      const height = Math.max(300, Math.min(2000, Math.ceil(data.height)));
      if (frame.style.height !== height + 'px') frame.style.height = height + 'px';
    }
  });
  frame.addEventListener('load', layout);
  window.addEventListener('resize', layout);
  new ResizeObserver(layout).observe(header);
  new MutationObserver(layout).observe(root, {attributes: true, attributeFilter: ['data-theme']});
})();
