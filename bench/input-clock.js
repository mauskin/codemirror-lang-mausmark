// Keep scheduling even when the editor's event loop is blocked.
onmessage = ({data: {origin, first, cadence, count}}) => {
  const offset = performance.timeOrigin - origin;
  const now = () => performance.now() + offset;
  let index = 0;
  function tick() {
    const due = first + index * cadence;
    const sent = now();
    if (sent < due) return setTimeout(tick, due - sent);
    postMessage({index, due, sent});
    if (++index < count) setTimeout(tick, first + index * cadence - now());
  }
  tick();
};
postMessage('ready');
