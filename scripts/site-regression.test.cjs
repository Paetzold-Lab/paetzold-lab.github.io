/* Run with Node.js: node --test scripts/site-regression.test.cjs */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');

function context(overrides = {}) {
  const location = new URL('https://paetzold-lab.github.io/research.html');
  const document = {
    currentScript: { src: 'https://paetzold-lab.github.io/js/site-utils.js' },
    baseURI: location.href, addEventListener() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    getElementById() { return null; }
  };
  const window = { location, matchMedia: () => ({ matches: false }), history: { replaceState() {} } };
  const sandbox = vm.createContext({
    document, window, URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
    setInterval, clearInterval, queueMicrotask, console,
    fetch: async () => { throw Error('Unexpected network access in a test'); },
    ...overrides
  });
  for (const file of ['site-utils.js', 'main.js', 'publications.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'js', file), 'utf8'), sandbox, { filename: file });
  }
  return sandbox;
}
function run(ctx, code) { return vm.runInContext(code, ctx); }
function json(value, status = 200) { return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } }); }

for (const url of ['javascript:alert(1)', 'java\tscript:alert(1)', 'JaVa\nScript:alert(1)', 'data:text/html,test', 'vbscript:test', 'file:///etc/passwd']) {
  test(`unsafe link blocked: ${JSON.stringify(url)}`, () => assert.equal(context().safeURL(url), null));
}
test('safe relative, HTTPS and email links are retained', () => {
  const ctx = context();
  for (const url of ['./images/test.png', '../research.html', 'https://doi.org/10.1/test', 'mailto:lab@example.com']) assert.equal(ctx.safeURL(url), url);
});
test('publication requests are shared by concurrent consumers', async () => {
  let calls = 0;
  const ctx = context({ fetch: async () => { calls++; return json({ publications: [{ id: 'a' }] }); } });
  const [a, b] = await Promise.all([ctx.loadPublicationData(), ctx.loadPublicationData()]);
  assert.equal(calls, 1); assert.equal(a, b);
});
test('a failed publication request is repeated once past the browser cache, and later on demand', async () => {
  const caches = [];
  const answers = [503, 503, 503, 200];
  const ctx = context({ fetch: async (url, { cache }) => {
    caches.push(cache);
    return json({ publications: [] }, answers[caches.length - 1]);
  } });
  await assert.rejects(ctx.loadPublicationData(), /503/);
  assert.equal((await ctx.loadPublicationData()).publications.length, 0);
  // Safari would answer "default" with a failed preload again and again.
  assert.deepEqual(caches, ['default', 'reload', 'default', 'reload']);
});
test('a stalled publication request is only repeated on demand, and then past the browser cache', async () => {
  const caches = [];
  const ctx = context({ fetch: async (url, { cache }) => {
    caches.push(cache);
    if (caches.length === 1) throw new DOMException('stalled', 'AbortError');
    return json({ publications: [] });
  } });
  await assert.rejects(ctx.loadPublicationData(), /stalled/);
  assert.deepEqual(caches, ['default']);
  // "default" would wait for the stalled preload again.
  await ctx.loadPublicationData();
  assert.deepEqual(caches, ['default', 'reload']);
});
test('malformed publication data is an error, not an empty result', async () => {
  const ctx = context({ fetch: async () => json({ publications: 'unavailable' }) });
  await assert.rejects(ctx.loadPublicationData(), /Invalid publication data/);
});
test('requests abort after the configured deadline', async () => {
  const ctx = context({ fetch: (url, { signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Error('aborted')))) });
  await assert.rejects(ctx.fetchJSONWithTimeout('/slow', {}, 5), /aborted/);
});
const validContact = { name: 'Website visitor', email: 'visitor@example.org', message: 'I would like to learn more about the lab.' };
test('valid contact fields pass validation', () => assert.equal(context().validateContactData(validContact), null));
for (const [label, patch, field] of [
  ['empty name', { name: '' }, 'name'], ['invalid email', { email: 'a@b' }, 'email'],
  ['short message', { message: 'Hi' }, 'message'], ['long message', { message: 'x'.repeat(4001) }, 'message'],
  ['link spam', { message: 'https://x '.repeat(5) }, 'message'],
  ['mixed-case link spam', { message: 'HtTpS://x '.repeat(5) }, 'message']
]) test(`contact validation rejects ${label}`, () => assert.equal(context().validateContactData({ ...validContact, ...patch }).field, field));
test('contact success requires a readable positive server acknowledgement', async () => {
  let request;
  const ctx = context({ fetch: async (url, options) => { request = options; return json({ ok: true }); } });
  await ctx.sendContactMessage(validContact);
  assert.equal(request.mode, 'cors');
  assert.equal(request.headers['Content-Type'], 'text/plain;charset=UTF-8');
  assert.deepEqual(JSON.parse(request.body), validContact);
});
for (const [label, response] of [
  ['server rejection', () => json({ ok: false })], ['missing acknowledgement', () => json({})],
  ['HTTP failure', () => json({}, 500)], ['opaque response', () => ({ ok: false, status: 0 })],
  ['invalid JSON', () => new Response('not JSON')]
]) test(`contact form must not report success for ${label}`, async () => {
  const ctx = context({ fetch: async () => response() });
  await assert.rejects(ctx.sendContactMessage(validContact));
});
const records = [
  { id: 'li', title: 'Alpha imaging', year: 2026, authors: 'C. Li, J. Paetzold', source_members: ['Chenjun Li'], categories: ['mri'], promotion_rank: 2, citations: 3 },
  { id: 'liu', title: 'Beta imaging', year: 2025, authors: 'C. Liu, Another Author', source_members: [], categories: ['ct'], promotion_rank: null, citations: 1 },
  { id: 'full', title: 'Gamma learning', year: 2026, authors: 'Chenjun Li and Another Author', source_members: [], categories: ['ct'], promotion_rank: 1, citations: 2 }
];
function publicationContext() { const ctx = context({ records }); run(ctx, 'publications = records;'); return ctx; }
test('member filters match complete author names, not the start of someone else’s surname', () => {
  const ctx = publicationContext(); run(ctx, 'activeMember = "Chenjun Li";');
  assert.deepEqual(Array.from(ctx.getFilteredPublications(), p => p.id), ['full', 'li']);
});
test('publication searches trim surrounding whitespace', () => {
  const ctx = publicationContext(); run(ctx, 'searchQuery = "  alpha  ";');
  assert.deepEqual(Array.from(ctx.getFilteredPublications(), p => p.id), ['li']);
});
test('publication searches include years', () => {
  const ctx = publicationContext(); run(ctx, 'searchQuery = "2025";');
  assert.deepEqual(Array.from(ctx.getFilteredPublications(), p => p.id), ['liu']);
});
test('member and topic filters combine', () => {
  const ctx = publicationContext(); run(ctx, 'activeFilter = "mri"; activeMember = "Chenjun Li";');
  assert.deepEqual(Array.from(ctx.getFilteredPublications(), p => p.id), ['li']);
});
test('missing promotion ranks sort after assigned ranks', () => {
  const ctx = publicationContext();
  assert.deepEqual(Array.from(ctx.getFilteredPublications(), p => p.id), ['full', 'li', 'liu']);
  assert.deepEqual(records.map(p => p.id), ['li', 'liu', 'full']);
});
test('clearing filters removes legacy search parameters from reloadable URLs', () => {
  const ctx = context();
  ctx.window.location = new URL('https://paetzold-lab.github.io/research.html?search=old&q=new&member=Chenjun+Li&filter=mri');
  let updated;
  ctx.window.history.replaceState = (state, title, url) => { updated = url; };
  ctx.clearPublicationFilters();
  assert.equal(updated.search, '');
});
test('search finds papers by DOI and shows a readable excerpt without repeating the title', () => {
  const ctx = context();
  const paper = ctx.publicationSearchEntry({ title: 'Example', doi: '10.1234/abc', year: 2026 });
  assert.ok(ctx.matchesTerms(paper.searchText, ctx.searchTerms('10.1234/abc')));
  assert.ok(!paper.content.includes(paper.title));
  const content = 'sample '.repeat(15) + 'matched text ' + 'paper '.repeat(20);
  const excerpt = ctx.searchExcerpt(content, content.indexOf('matched'), 7);
  assert.match(excerpt, /^…sample .*matched text .*paper…$/);
});

test('abbreviated author lists do not receive a second ellipsis', () => {
  const ctx = context();
  assert.equal(ctx.formatAuthors('A, B, C, D, E, F, ...'), 'A, B, C, D, E, F, …');
  assert.equal(ctx.formatAuthors('A, B, C, D, E, F, G'), 'A, B, C, …, F, G');
});

test('lab members are recognised in every printed form and never cut from a long author list', () => {
  const ctx = context();
  for (const [author, member] of [['Johannes C. Paetzold', 'Johannes C. Paetzold'], ['JC Paetzold*', 'Johannes C. Paetzold'],
    ['J. Paetzold', 'Johannes C. Paetzold'], ['Rudolf L. M. van Herten', 'Roel van Herten'], ['Matt Li', 'Chenjun Li'], ['Alex Berger', 'Alexander Berger']]) {
    assert.ok(ctx.isMember(author, [member]), author);
  }
  for (const [author, member] of [['C. Liu', 'Chenjun Li'], ['Chen Li', 'Chenjun Li'], ['Klaus Berger', 'Alexander Berger'], ['Joe Herten', 'Roel van Herten']]) {
    assert.ok(!ctx.isMember(author, [member]), author);
  }
  const list = 'A Roe, B Roe, C Roe, D Roe, Robert Graf, E Roe, F Roe, G Roe, H Roe';
  assert.equal(ctx.formatAuthors(list, ['Robert Graf']), 'A Roe, B Roe, C Roe, …, Robert Graf, …, G Roe, H Roe');
  const html = ctx.renderPublication({ title: 'T', authors: list, source_members: ['Robert Graf'], links: {} });
  assert.ok(html.includes('<span class="lab-member">Robert Graf</span>'));
});

test('searches ignore accents, hyphens, word order and the address of a DOI', () => {
  const ctx = context();
  const text = ctx.searchableText('Reliable X-ray segmentation', 'Hendrik Möller, Søren Łukasz', '10.1038/s41592-020-0792-1');
  for (const query of ['moller', 'segmentation reliable', 'xray', 'x-ray', '“reliable”', 'soren lukasz', 'https://doi.org/10.1038/s41592-020-0792-1']) {
    assert.ok(ctx.matchesTerms(text, ctx.searchTerms(query)), query);
  }
  assert.ok(!ctx.matchesTerms(text, ctx.searchTerms('segmentation topology')), 'every term must occur');
  assert.ok(!ctx.matchesTerms(ctx.searchableText('A structure'), ctx.searchTerms('CT')), 'short terms start a word');
  assert.ok(ctx.matchesTerms(ctx.searchableText('Total Column CO₂ measurements'), ctx.searchTerms('CO2')), 'small digits are digits');
});

test('the parts of a DOI or arXiv number do not find other papers', () => {
  const ctx = context();
  const other = ctx.publicationText({ title: 'The abc of 1234 vessels, 2605 and 06903', doi: '10.1234/xyz' });
  for (const query of ['https://doi.org/10.1234/abc', 'arXiv:2605.06903']) assert.ok(!ctx.matchesTerms(other, ctx.searchTerms(query)), query);
});

test('a paper is found by its arXiv address or number, also if its DOI is another one', () => {
  const ctx = context();
  const paper = { title: 'Example', doi: '10.1234/abc', pdf_link: 'https://arxiv.org/pdf/2605.06903' };
  for (const query of ['2605.06903', 'arXiv:2605.06903v2', 'https://arxiv.org/abs/2605.06903', 'arxiv.org/pdf/2605.06903v3.pdf',
    'https://doi.org/10.48550/arXiv.2605.06903', 'doi:10.48550/arXiv.2605.06903', 'arXiv 2605.06903', 'arXiv preprint arXiv:2605.06903',
    'arXiv:2605.06903v2 [cs.CL] 26 Sep 2026', 'https://export.arxiv.org/abs/2605.06903?context=cs', 'https://arxiv.org/html/2605.06903v2#S1',
    'https://www.publisher.example/article/10.1234/abc', 'doi: 10.1234/abc.']) {
    assert.ok(ctx.matchesTerms(ctx.publicationText(paper), ctx.searchTerms(query)), query);
    assert.ok(ctx.matchesTerms(ctx.publicationSearchEntry(paper).searchText, ctx.searchTerms(query)), query);
  }
  assert.equal(ctx.arxivNumber({ url: 'https://doi.org/10.1234/abc' }), undefined);
});

test('the excerpt and the order of results follow whole words for short searches', () => {
  const ctx = context();
  const entry = ctx.publicationSearchEntry({ title: 'Example', abstract: `Explainable ${'filler '.repeat(40)}then AI ${'more '.repeat(40)}` });
  assert.match(ctx.searchSnippet(entry, ctx.searchTerms('AI')), /then AI more/);
  assert.match(ctx.searchSnippet(entry, ctx.searchTerms('then AI')), /then AI more/);
  assert.match(ctx.searchSnippet(entry, ctx.searchTerms('absent')), /^Explainable/);
  run(ctx, `searchQuery = "AI"; publications = [{title:"Explainable imaging",promotion_rank:1},{title:"Medical AI",promotion_rank:2}];`);
  assert.equal(ctx.sortPublications(run(ctx, 'publications'))[0].title, 'Medical AI');
});

test('a record without members or address does not empty the list', async () => {
  const publications = [{ title: 'Only a DOI', doi: '10.1234/abc', authors: 'A Person', source_members: null }];
  const ctx = context({ fetch: async () => json({ publications }) });
  const html = ctx.renderPublication((await ctx.fetchPublications())[0]);
  assert.match(html, /https:\/\/doi\.org\/10\.1234\/abc/);
});

test('publication rendering escapes scraped citations and titles', () => {
  const ctx = context();
  const html = ctx.renderPublication({ title: '<script>bad()</script>', citations: '<img src=x>', authors: 'A Person', links: {} });
  assert.ok(!html.includes('<script>')); assert.ok(!html.includes('<img src=x>')); assert.ok(html.includes('&lt;img'));
});

test('publication link labels follow the destination and duplicate DOIs appear once', async () => {
  const publications = [
    { url: 'https://arxiv.org/abs/1234', scholar_link: '/citations?id=1' },
    { scholar_link: '/citations?id=2' },
    { url: 'https://dx.doi.org/10.1234/test', doi: '10.1234/test' }
  ];
  const ctx = context({ fetch: async () => json({ publications }) });
  const [paper, scholar, doi] = (await ctx.fetchPublications()).map(p => ctx.renderPublication(p));
  assert.match(paper, /href="https:\/\/arxiv\.org\/abs\/1234"[^>]*>Paper</);
  assert.doesNotMatch(paper, /Scholar/);
  assert.match(scholar, /href="https:\/\/scholar\.google\.com\/citations\?id=2"[^>]*>Scholar</);
  assert.equal(doi.match(/class="btn-link /g).length, 1);
  assert.match(doi, />DOI</);
  // The title opens the same page as the main button, without an extra Tab stop.
  assert.match(paper, /<h3[^>]*><a href="https:\/\/arxiv\.org\/abs\/1234"[^>]*tabindex="-1">/);
});

test('pointer velocity is consistent across sampling rates and forgets a stopped or reversed drag', () => {
  const ctx = context();
  const sample = timeStamp => ({ timeStamp, clientX: timeStamp, clientY: 0 });
  for (const dt of [4, 8, 16, 32]) {
    const finger = ctx.pointerVelocity(sample(0));
    for (let t = dt; t <= 128; t += dt) finger.move(sample(t));
    const [vx, vy] = finger.release(sample(128));
    assert.ok(Math.abs(vx - 1000) < 6);
    assert.equal(vy, 0);
    finger.move({ timeStamp: 144, clientX: 112, clientY: 0 });
    assert.ok(finger.release(sample(144))[0] < 0);
    assert.ok(Math.abs(finger.release(sample(400))[0]) < 1);
  }
});

test('batched pointer samples retain reversals and a stale lift cannot relaunch a drag', () => {
  const ctx = context();
  const sample = (timeStamp, clientX) => ({ timeStamp, clientX, clientY: 0 });
  const samples = [sample(8, 12), sample(16, 24), sample(24, 30), sample(32, 22)];
  const batched = ctx.pointerVelocity(sample(0, 0));
  const single = ctx.pointerVelocity(sample(0, 0));
  for (const point of samples) single.move(point);
  batched.move({ ...samples.at(-1), getCoalescedEvents: () => samples });
  assert.equal(batched.release(samples.at(-1))[0], single.release(samples.at(-1))[0]);
  assert.ok(batched.release(sample(40, 10))[0] < 0);
  assert.ok(Math.abs(batched.release(sample(350, 12))[0]) < 1);
});

test('release spring starts at the caught position, follows the lift and returns exactly home', () => {
  const ctx = context();
  const element = { animate: frames => frames };
  const frames = ctx.releaseSpring(element, 100, 800, x => x);
  assert.equal(frames[0], 100);
  assert.ok(frames[1] > 100);
  assert.ok(Math.min(...frames) < 0 && Math.min(...frames) > -2);
  assert.equal(frames.at(-1), 0);
});

function carouselContext() {
  class Element extends EventTarget {
    constructor() { super(); this.attrs = {}; this.style = {}; this.hidden = false; this.classList = { toggle() {} }; }
    setAttribute(k, v) { this.attrs[k] = v; }
    toggleAttribute(k, on) { if (on) this.attrs[k] = ''; else delete this.attrs[k]; }
  }
  const carousel = new Element(), wrap = new Element(), pause = new Element(), prev = new Element(), next = new Element();
  const slides = [new Element(), new Element(), new Element()];
  const dots = slides.map(() => new Element());
  const document = new Element();
  document.currentScript = { src: 'https://paetzold-lab.github.io/js/site-utils.js' };
  document.baseURI = 'https://paetzold-lab.github.io/';
  document.hidden = false; document.activeElement = null;
  document.getElementById = id => ({ 'carousel-wrapper': wrap, 'carousel-pause': pause, 'carousel-prev': prev, 'carousel-next': next })[id] || null;
  document.querySelectorAll = () => dots;
  document.querySelector = () => null;
  carousel.matches = () => carousel.hovered || false;
  carousel.contains = el => [pause, prev, next, ...dots].includes(el);
  wrap.closest = () => carousel; wrap.querySelectorAll = () => slides;
  const motion = new Element(); motion.matches = false;
  const timers = new Set();
  const ctx = context({ document, window: { location: new URL(document.baseURI), matchMedia: () => motion },
    setInterval: callback => { timers.add(callback); return callback; }, clearInterval: callback => timers.delete(callback) });
  return { ctx, carousel, wrap, pause, prev, next, document, timers };
}
test('carousel pauses on focus and manual navigation does not restart it while focused', () => {
  const state = carouselContext(); state.ctx.initializeCarousel(); assert.equal(state.timers.size, 1);
  state.document.activeElement = state.next;
  state.carousel.dispatchEvent(new Event('focusin')); assert.equal(state.timers.size, 0);
  state.next.dispatchEvent(new Event('click')); assert.equal(state.timers.size, 0);
});
test('carousel reinitialization leaves one timer and honors the explicit pause choice', () => {
  const state = carouselContext(); state.ctx.initializeCarousel(); state.ctx.initializeCarousel();
  assert.equal(state.timers.size, 1);
  state.pause.dispatchEvent(new Event('click')); assert.equal(state.timers.size, 0);
  state.ctx.initializeCarousel(); assert.equal(state.timers.size, 0);
  assert.equal(state.pause.textContent, 'Play slideshow');
});
