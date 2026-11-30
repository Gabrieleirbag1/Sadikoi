// Added to the app only in the review video build (CI): lets drive.mjs read the page (where to tap) through a
// local HTTP server, since Appium can't attach to the WebView of recent iOS simulators.
(async function reviewBridge() {
  const server = 'http://127.0.0.1:9999';
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (;;) {
    try {
      const command = await (await fetch(`${server}/next`, { cache: 'no-store' })).json();
      if (!command || command.id === undefined) continue;
      let result = null, error = null;
      try {
        result = await (0, eval)(command.code);
      } catch (e) {
        error = String(e && e.stack || e);
      }
      await fetch(`${server}/result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: command.id, result: result === undefined ? null : result, error }),
      });
    } catch {
      await sleep(500);
    }
  }
})();
