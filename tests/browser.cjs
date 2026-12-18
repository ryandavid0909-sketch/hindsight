const { spawn } = require('node:child_process');
const { mkdtemp, readFile } = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function withPage(run) {
  const profile = await mkdtemp(path.join(process.env.RYZE_TEST_TEMP || __dirname, 'browser-profile-'));
  const executable = process.env.RYZE_BROWSER || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : process.platform === 'win32'
      ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
      : 'chromium');
  const browser = spawn(executable, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`
  ], { stdio: 'ignore', windowsHide: true });
  let socket;
  try {
    let endpoint;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        const [port, route] = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
        if (port && route) { endpoint = `ws://127.0.0.1:${port}${route}`; break; }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      await delay(100);
    }
    if (!endpoint) throw new Error('Edge did not start.');
    socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('The local Edge connection failed.')), { once: true });
    });
    const requests = new Map();
    const events = [];
    let counter = 0;
    socket.addEventListener('message', event => {
      const data = JSON.parse(event.data);
      if (!data.id) { events.push(data); return; }
      const request = requests.get(data.id);
      clearTimeout(request.timer);
      requests.delete(data.id);
      if (data.error) request.reject(new Error(data.error.message));
      else request.resolve(data.result);
    });
    function send(method, params = {}, sessionId) {
      return new Promise((resolve, reject) => {
        const id = ++counter;
        const timer = setTimeout(() => { requests.delete(id); reject(new Error(`${method} timed out`)); }, 28000);
        requests.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    }
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const command = (method, params) => send(method, params, sessionId);
    async function evaluate(expression) {
      const { result, exceptionDetails } = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    }
    async function key(name, code, windowsVirtualKeyCode) {
      const text = name === 'Enter' ? '\r' : /^[a-z ]$/.test(name) ? name : undefined;
      await command('Input.dispatchKeyEvent', {
        type: text ? 'keyDown' : 'rawKeyDown', key: name, code, windowsVirtualKeyCode, text, unmodifiedText: text
      });
      await command('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode });
    }
    await command('Page.enable');
    await command('Runtime.enable');
    return await run({ command, evaluate, key, events });
  } finally {
    socket?.close();
    browser.kill();
  }
}

module.exports = { withPage };
