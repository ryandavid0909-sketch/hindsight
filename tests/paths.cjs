// Where the tests find things. In the working folder: clips/, fresh/, outputs/. In the published repository
// (this file inside tests/): ../samples, tests/fixtures, ../index.html, ../src/detector.js.
const path = require('node:path');
const os = require('node:os');
const repo = path.basename(__dirname) === 'tests';
// Network requests other than loading the page document itself (the page embeds everything it needs).
const strayRequests = (events, page) => events.filter(e => e.method === 'Network.requestWillBeSent' && /^https?:/.test(e.params.request.url) &&
  e.params.request.url.split('#')[0] !== page.split('#')[0]).map(e => e.params.request.url);
module.exports = {
  repo,
  strayRequests,
  samples: repo ? path.join(__dirname, '..', 'samples') : path.join(__dirname, 'clips'),
  fixtures: repo ? path.join(__dirname, 'fixtures') : path.join(__dirname, 'clips'),
  geometry: repo ? path.join(__dirname, '..', 'samples', 'geometry.webm') : path.join(__dirname, 'fresh', 'geometry.webm'),
  app: repo ? path.join(__dirname, '..', 'index.html') : path.resolve('outputs', 'SecondLook.html'),
  detector: repo ? path.join(__dirname, '..', 'src', 'detector.js') : path.join(__dirname, 'detector-candidate.js'),
  // Caption parsing helpers used to compute test expectations: the older reference copy in the working folder.
  captionHelpers: repo ? path.join(__dirname, '..', 'src', 'detector.js') : path.join(__dirname, 'detector.js'),
  logs: name => {
    const folder = repo ? path.join(os.tmpdir(), `second-look-${name}`) : path.join(__dirname, name);
    require('node:fs').mkdirSync(folder, { recursive: true });
    return folder;
  }
};
