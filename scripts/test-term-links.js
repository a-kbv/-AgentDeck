// A picture's path in a terminal's text (src/shared/term-links.js): which words are such paths, which folders the lines
// around one name, and which whole paths of the terminal's computer are then asked about - few, the likeliest first.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { findImagePaths, findFolders, imageCandidates, isImagePath, TERM_IMAGE_ABSENT } = require('../src/shared/term-links');

const paths = text => findImagePaths(text).map(x => x.path);
const cut = text => findImagePaths(text).map(x => text.slice(x.start, x.end));

// What is a picture's path, and where it is in the line.
assert.deepEqual(paths('- login-wrong-password-after.jpg'), ['login-wrong-password-after.jpg']);
assert.deepEqual(paths('see D:\\wt\\shots\\a.PNG and ./b.jpeg, c.webp.'), ['D:\\wt\\shots\\a.PNG', './b.jpeg', 'c.webp']);
assert.deepEqual(paths('снимка: екран-1.png!'), ['екран-1.png']);
assert.deepEqual(paths('(shots/a.png) [b.gif] `c.bmp`'), ['shots/a.png', 'b.gif', 'c.bmp']);
assert.deepEqual(paths('"C:\\My Files\\shot one.png" \'./two words.jpg\' "../my shots/b.gif"'), ['C:\\My Files\\shot one.png', './two words.jpg', '../my shots/b.gif']);
assert.deepEqual(cut('open "C:\\My Files\\shot one.png" now'), ['C:\\My Files\\shot one.png'], 'the link is the path, without its quotes');
assert.deepEqual(paths('[Image #1] @shots/a.png'), ['shots/a.png'], 'the @ of a mention is not the path');
assert.deepEqual(paths('file:///D:/wt/a.png file:///home/u/b.png'), ['D:/wt/a.png', '/home/u/b.png']);
assert.deepEqual(paths('file:///home/u/My%20Shots/%D0%B5%D0%BA%D1%80%D0%B0%D0%BD.png file:///D:/a%zz.png'), ['/home/u/My Shots/екран.png', 'D:/a%zz.png'],
  'a file: address is decoded; one that is not a valid address stays as it was written');
// Not pictures of a computer: an address, another kind of file, a longer extension, a word that only ends like one.
assert.deepEqual(paths('https://example.test/a.png a.png.bak notes.md a.pngx archive.jpg.zip'), []);
assert.deepEqual(paths('.png'), []);
// An address of the web is no file of the computer, and neither is anything in it: its folders, what follows a "?".
assert.deepEqual(paths('https://example.test/img?name=shot.png https://example.test/a(1)/b.png www.example.test/a.png'), []);
assert.deepEqual(paths('[shot](https://example.test/a.png) "https://example.test/b.png" (www.example.test/c.png), then d.png'), ['d.png']);
assert.deepEqual(paths('file:///C:/My%20Shots/a.png "file:///home/u/b.png"'), ['C:/My Shots/a.png', '/home/u/b.png'], 'a file: address stays a path');
// In quotes: one path when it reads as one, else the words of a sentence.
assert.deepEqual(paths('"msg": "saved to shots/a.png"'), ['shots/a.png']);
assert.deepEqual(cut('"msg": "saved to shots/a.png"'), ['shots/a.png'], 'the link is the path inside the sentence');
assert.deepEqual(paths('"wrote out.png"'), ['out.png']);
assert.deepEqual(paths('\'two words.jpg\''), ['words.jpg'], 'a blank with nothing that says "one path" is between two words');
assert.deepEqual(paths('"D:\\My Projects\\app\\a.png"'), ['D:\\My Projects\\app\\a.png']);
assert.deepEqual(paths('".\\my shots\\a.png" file:///D:\\wt\\b.png'), ['.\\my shots\\a.png', 'D:\\wt\\b.png']);
assert.deepEqual(paths('"shots/a(1).png"'), ['shots/a(1).png'], 'without a blank it is one path, brackets and all');
assert.deepEqual(cut('it\'s in "D:\\My Files\\a.png", isn\'t it'), ['D:\\My Files\\a.png'], 'an apostrophe before the quotes moves nothing');
// An option's value, a list, a place in a file.
assert.deepEqual(paths('--out=shots/a.png OUT=b.jpg'), ['shots/a.png', 'b.jpg']);
assert.deepEqual(cut('run --out=shots/a.png'), ['shots/a.png']);
assert.deepEqual(paths('D:\\a=b\\c.png'), ['D:\\a=b\\c.png'], 'a whole path is not cut at its "="');
assert.deepEqual(paths('a.png,b.jpg;c.gif'), ['a.png', 'b.jpg', 'c.gif']);
assert.deepEqual(cut('wrote a.png,b.jpg'), ['a.png', 'b.jpg']);
assert.deepEqual(paths('a.png:12:3 (see ~/shots/b.png). [c.bmp]: d.gif, e.webp:'), ['a.png', '~/shots/b.png', 'c.bmp', 'd.gif', 'e.webp']);
// A blank in a path without quotes is the end of a word: which words are one path is not guessed.
assert.deepEqual(paths('C:\\Users\\My Name\\a.png'), ['Name\\a.png']);
// A long line costs its length, not its square: every hovered row is read. The bound is wide for a slow machine.
for (const [what, text] of [['one long word', 'A'.repeat(200000)], ['extensions that are none', '.pngx'.repeat(40000)], ['a quote never closed', '"' + 'a'.repeat(200000)],
  ['many long words', ('A'.repeat(1000) + '.pngx ').repeat(200)], ['quotes in quotes', '\'"'.repeat(100000)], ['many places in a file', ('a.png:'.repeat(170) + ' ').repeat(200)]]) {
  const began = Date.now();
  findImagePaths(text);
  const took = Date.now() - began;
  assert.ok(took < 1000, `${what}: ${text.length} characters are read in ${took} ms`);
}
assert.deepEqual(paths('A'.repeat(2000) + '.png b.png'), ['b.png'], 'a word that long is no path');
assert.ok(isImagePath('a.JPG') && !isImagePath('a.pdf') && !isImagePath('a.svg'), 'only what the dialog shows as a picture in the page');

// The folders the lines around name.
assert.deepEqual(findFolders(['Снимките са в .ai/TASK-12/images/:', 'Промяната още е некомитната в D:\\wt-task12, dev сървърът работи']),
  ['.ai/TASK-12/images', 'D:\\wt-task12']);
assert.deepEqual(findFolders(['and/or 12/34 https://example.test/x/y', 'wrote docs/img/shot.png', '~/work/app/', '/var/tmp']), ['docs/img', '~/work/app', '/var/tmp']);
// A folder in quotes is one path, blanks and all; a sentence in quotes is words like any others.
assert.deepEqual(findFolders(['The worktree is "D:\\My Projects\\feature", see \'./my shots/\' and "the files in docs/img/ are old"']),
  ['D:\\My Projects\\feature', './my shots', 'docs/img']);
assert.deepEqual(imageCandidates('shot.png', 'D:\\w', ['The worktree is "D:\\My Projects\\feature".']), ['D:\\w\\shot.png', 'D:\\My Projects\\feature\\shot.png']);
assert.equal(findFolders(Array.from({ length: 30 }, (_, i) => `/f${i}/`)).length, 6, 'only a few folders are taken');

// An agent's report as it often reads: the files alone under a folder named once, in a worktree named below them.
const near = ['- login-wrong-password-after.jpg', 'Снимките са в .ai/TASK-12/images/:', '',
  'Промяната още е некомитната в D:\\wt-task12, dev сървърът работи на порт 3000.'];
assert.deepEqual(imageCandidates('login-attempts.jpg', 'D:\\Work\\shop-ui', near), [
  'D:\\Work\\shop-ui\\login-attempts.jpg',
  'D:\\Work\\shop-ui\\.ai\\TASK-12\\images\\login-attempts.jpg',
  'D:\\wt-task12\\login-attempts.jpg',
  'D:\\wt-task12\\.ai\\TASK-12\\images\\login-attempts.jpg'
]);
// A whole path is asked about alone, as it was written.
assert.deepEqual(imageCandidates('D:/wt/a.png', 'D:\\Work', near), ['D:/wt/a.png']);
assert.deepEqual(imageCandidates('~/shots/a.png', '/home/u/app', near), ['~/shots/a.png']);
// The other computer's separator is its own: a Linux terminal's paths are joined with "/".
assert.deepEqual(imageCandidates('.\\shots\\a.png', '/home/u/app', ['see /srv/out/']), ['/home/u/app/shots/a.png', '/srv/out/shots/a.png']);
// Never many, and none without a folder to start from.
assert.equal(imageCandidates('a.png', 'D:\\w', Array.from({ length: 30 }, (_, i) => `D:\\f${i}\\ and sub${i}/x/`)).length, 8);
assert.deepEqual(imageCandidates('a.png', '', []), []);
assert.deepEqual(imageCandidates('a.png', 'D:\\w', ['D:\\w\\', 'D:\\w']), ['D:\\w\\a.png'], 'the same path is asked about once');
// The picture's own line (without the picture) is given apart from the lines around: its folders are tried first.
assert.deepEqual(imageCandidates('b.png', '/home/u/app', ['The old ones are in shots/old/.'], 'New in shots/qa/: a.png,  and c.png'),
  ['/home/u/app/b.png', '/home/u/app/shots/qa/b.png', '/home/u/app/shots/old/b.png'], 'the folder of the own line comes before the ones around');
// A line that names many files takes only a part of the places: the folder a line above names is still tried.
const busy = 'changed src/a/x.js src/b/x.js src/c/x.js src/d/x.js src/e/x.js src/f/x.js and ';
assert.deepEqual(imageCandidates('proof.png', '/home/u/app', ['The pictures are in shots/qa/:'], busy),
  ['/home/u/app/proof.png', '/home/u/app/src/a/proof.png', '/home/u/app/src/b/proof.png', '/home/u/app/src/c/proof.png', '/home/u/app/shots/qa/proof.png'],
  'the own line gives three folders, and the rest are the ones around');
assert.deepEqual(imageCandidates('proof.png', '/home/u/app', ['see src/a/ and docs/img/', 'in "/srv/out"'], 'in src/a/x.js: '),
  ['/home/u/app/proof.png', '/home/u/app/src/a/proof.png', '/home/u/app/docs/img/proof.png', '/srv/out/proof.png', '/srv/out/src/a/proof.png', '/srv/out/docs/img/proof.png'],
  'a folder both name is tried once, in the place of the own line');
const crowd = imageCandidates('a.png', '/w', Array.from({ length: 9 }, (_, i) => `near${i}/x/`), 'own0/x/ own1/x/ own2/x/ own3/x/ ');
assert.deepEqual(crowd, ['/w/a.png', '/w/own0/x/a.png', '/w/own1/x/a.png', '/w/own2/x/a.png', '/w/near0/x/a.png', '/w/near1/x/a.png', '/w/near2/x/a.png'],
  'never more folders than without an own line');
// Without an own line - a caller that has only the lines around - they are read as ever: the first may fill every place.
assert.deepEqual(imageCandidates('proof.png', '/home/u/app', [busy, 'The pictures are in shots/qa/:']),
  ['/home/u/app/proof.png', ...['a', 'b', 'c', 'd', 'e', 'f'].map(x => `/home/u/app/src/${x}/proof.png`)]);
assert.deepEqual(imageCandidates('proof.png', '/home/u/app', ['The pictures are in shots/qa/:'], ''), ['/home/u/app/proof.png', '/home/u/app/shots/qa/proof.png']);
assert.deepEqual(findFolders([busy], 2), ['src/a', 'src/b'], 'as many folders as asked for');
assert.deepEqual(findFolders(['"the files in src/a/ src/b/ and src/c/ are old" src/d/'], 2), ['src/a', 'src/b'], 'in a quoted sentence too');

// The click itself (workspace-ui.js openTermImage, as shipped, with the page around it stood in for): the paths are
// asked about one after another and no further than the first that is a file, the dialog is told that path, and an
// answer that comes when the user is at other work opens nothing.
const page = fs.readFileSync(path.join(__dirname, '../src/workspace-ui.js'), 'utf8');
const part = (from, to) => { const a = page.indexOf(from), b = page.indexOf(to, a); assert.ok(a >= 0 && b > a, `workspace-ui.js has "${from}"`); return page.slice(a, b); };
async function click({ answers, during = () => {}, own }) {
  const seen = { asked: [], shown: [], failed: [], said: [] };
  const state = { files: false, dialog: false, width: 800 };
  const ctx = vm.createContext({
    isImagePath, imageCandidates, TERM_IMAGE_ABSENT, state,
    termViews: new Map([['t1', { host: { isConnected: true, get offsetWidth() { return state.width; } } }]]),
    getTerminal: id => (id === 't1' ? { node: 'n1', cwd: 'D:\\Work\\shop-ui' } : null),
    nodeNameOf: () => 'BOX', t: (key, vars) => `${key} ${vars?.name || ''}`.trim(),
    filesShown: () => state.files, document: { querySelector: () => (state.dialog ? {} : null) },
    window: { files: { call: async (node, method, { path: p }) => { seen.asked.push(p); await during(seen.asked.length, state, ctx); return answers[p] || { error: 'fileMissing' }; } } },
    previewFile: e => seen.shown.push(e), filesFailed: (pane, r) => seen.failed.push(r.error), toast: text => seen.said.push(text)
  });
  vm.runInContext(part('let termImageAsk', 'function watchImagePaths') + part('const isTermImageAway', 'function createTermView'), ctx);
  await vm.runInContext(`openTermImage('t1', 'login-attempts.jpg', ${JSON.stringify(near)}${own === undefined ? '' : `, ${JSON.stringify(own)}`})`, ctx);
  return seen;
}
(async () => {
  const [first, second, third, fourth] = imageCandidates('login-attempts.jpg', 'D:\\Work\\shop-ui', near);
  const file = { value: { dir: false } };
  let seen = await click({ answers: { [second]: file, [fourth]: file } });
  assert.deepEqual(seen.asked, [first, second], 'asked in order, and no further than the first that is a file');
  assert.deepEqual(seen.shown.map(e => [e.path, e.name, e.computer, e.showPath]), [[second, 'login-attempts.jpg', 'BOX', true]], 'the dialog is told the path that was found');
  seen = await click({ answers: { [first]: { value: { dir: true } } } });
  assert.deepEqual([seen.asked.length, seen.shown, seen.failed, seen.said], [4, [], [], ['term.imageMissing login-attempts.jpg']], 'a folder of that name is no picture: all are asked, and it is said missing');
  seen = await click({ answers: { [second]: { error: 'offline' }, [third]: file } });
  assert.deepEqual([seen.asked, seen.shown, seen.failed, seen.said], [[first, second], [], ['offline'], []], 'a computer that does not answer is said so once, and not asked again');
  // The words of the picture's own line reach the paths that are asked about, before the lines around.
  seen = await click({ answers: {}, own: '- in shots/own/:  (new)' });
  assert.deepEqual(seen.asked.slice(0, 3), [first, 'D:\\Work\\shop-ui\\shots\\own\\login-attempts.jpg', second], 'the folder of the own line is asked about before the ones around');
  // The user went on while the answer was on its way: to another tab, into "Files", into a dialog, to another picture.
  for (const [what, away] of [['the terminal is not shown', s => { s.width = 0; }], ['"Files" is open', s => { s.files = true; }], ['a dialog is open', s => { s.dialog = true; }],
    ['its pane is gone', (s, ctx) => { ctx.termViews.clear(); }], ['another picture was clicked', (s, ctx) => { vm.runInContext('termImageAsk++', ctx); }]]) {
    seen = await click({ answers: { [second]: file }, during: (n, s, ctx) => { if (n === 2) away(s, ctx); } });
    assert.deepEqual([seen.asked.length, seen.shown, seen.failed, seen.said], [2, [], [], []], `${what}: the answer opens nothing and says nothing`);
  }
  // The link itself (workspace-ui.js watchImagePaths, as shipped) on a real terminal's buffer. The page loads
  // term-links.js as a script before workspace-ui.js, and the rows are read by what that script defines: the same
  // here, in one context.
  globalThis.self = globalThis; // xterm's bundle asks for the page's global
  const { Terminal } = require('@xterm/xterm');
  const term = new Terminal({ cols: 20, rows: 4, allowProposedApi: true });
  await new Promise(done => term.write('see D:\\Work\\app\\shots\\after.png now', done));
  const opened = [];
  const pageCtx = vm.createContext({ openTermImage: (...args) => opened.push(args) });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/shared/term-links.js'), 'utf8'), pageCtx);
  vm.runInContext(part('let termImageAsk', 'const isTermImageAway'), pageCtx);
  let provider = null;
  vm.runInContext('watchImagePaths', pageCtx)({ registerLinkProvider: p => { provider = p; }, buffer: term.buffer, hasSelection: () => false }, 't1');
  for (const row of [1, 2]) {
    const links = await new Promise(done => provider.provideLinks(row, done));
    // Told apart by their text: what the page's context made is no object of this one's.
    assert.equal(JSON.stringify(links.map(l => [l.text, l.range.start, l.range.end])), JSON.stringify([['D:\\Work\\app\\shots\\after.png', { x: 5, y: 1 }, { x: 11, y: 2 }]]), `a path wrapped over two rows is one link, from row ${row}`);
    links[0].activate({ button: 0 });
  }
  assert.deepEqual(opened.map(a => [a[0], a[1]]), [['t1', 'D:\\Work\\app\\shots\\after.png'], ['t1', 'D:\\Work\\app\\shots\\after.png']], 'a click asks for that path');
  console.log('Terminal picture paths: finding them, the folders around and the paths asked about passed');
})().catch(e => { console.error(e); process.exit(1); });
