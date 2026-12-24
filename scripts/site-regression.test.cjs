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
test('the page and the backend agree on addresses', () => {
  const ctx = context(), backend = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(root, 'scripts/contact-form.gs'), 'utf8'), backend);
  // An international domain, and an address that was pasted with an invisible character, arrive in plain letters.
  for (const [typed, sent] of [['a.b+c@example.org'], ['info@müller.de', 'info@xn--mller-kva.de'], ['test@example.org\u200b', 'test@example.org'], ['a@bad..org'], ['a@b'], ['a@-b.org'], ['jörg@example.org']]) {
    const email = ctx.plainAddress(typed);
    assert.equal(email, sent || typed);
    assert.equal(ctx.validateContactData({ ...validContact, email }) === null, backend.isAddress_(email), typed);
  }
});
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
  assert.ok(ctx.termMatcher(ctx.searchTerms('10.1234/abc'))(paper.searchText));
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
    assert.ok(ctx.termMatcher(ctx.searchTerms(query))(text), query);
  }
  assert.ok(!ctx.termMatcher(ctx.searchTerms('segmentation topology'))(text), 'every term must occur');
  const finds = (query, value) => ctx.termMatcher(ctx.searchTerms(query))(ctx.searchableText(value));
  assert.ok(!finds('CT', 'A structure'), 'short terms start a word');
  assert.ok(!finds('heart', 'A state-of-the-art method') && !finds('fusion', 'Diffusion models'), 'also with up to seven letters');
  assert.ok(finds('vascular', 'Cardiovascular disease'), 'a long term can end a word');
  assert.ok(finds('disco', 'wildDISCO staining') && finds('dice', 'The clDice loss'), 'part of a name');
  for (const [british, american] of [['tumour', 'tumor'], ['modelling', 'modeling'], ['optimisation', 'optimization'], ['ischaemic', 'ischemic'], ['analyse', 'analyze'], ['fibres', 'fibers']]) {
    assert.ok(finds(british, american) && finds(american, british) && finds(british, british), british);
  }
  assert.ok(ctx.termMatcher(ctx.searchTerms('CO2'))(ctx.searchableText('Total Column CO₂ measurements')), 'small digits are digits');
});

test('searches find plurals, possessives and every printed form of a name', () => {
  const ctx = context();
  const finds = (query, value) => ctx.termMatcher(ctx.searchTerms(query))(ctx.searchableText(value));
  for (const [query, value] of [['gliomas', 'Adult glioma grading'], ['X-rays', 'A chest X-ray'], ['losses', 'A loss for tubes'],
    ['arteries', 'Coronary artery labeling'], ['artery', 'Cerebral arteries'], ['vertebrae', 'Every vertebra counts'],
    ['centreline', 'Centerlines of vessels'], ['alzheimers', 'Alzheimer’s disease'],
    ['MRIs', 'Brain MRI'], ['CTs', 'Chest CT'], ['ONeill', 'Grace O’Neill'],
    ['Rückert', 'Daniel Rueckert'], ['Rueckert', 'Daniel Rückert'], ['Ruckert', 'Daniel Rueckert'], ['Weiss', 'Anna Weiß'],
    ['JC Paetzold', 'Johannes C. Paetzold'], ['Paetzold JC', 'Johannes C. Paetzold'], ['Shit et al., 2021', 'Suprosanna Shit, 2021']]) {
    assert.ok(finds(query, value), `${query} -> ${value}`);
  }
  for (const [query, value] of [['GANs', 'Ganglion cells'], ['status', 'A statue'], ['analysis', 'Analyst'], ['news', 'New York'], ['Shit et al., 2021', 'Suprosanna Shit, 2024']]) {
    assert.ok(!finds(query, value), `${query} must not find ${value}`);
  }
  // A word that only contains the term does not stop the next one from being marked.
  assert.equal(ctx.highlightTerms('An alive cell', ['live', 'cell']), 'An alive <mark class="highlight">cell</mark>');
  // Every result shows why it is listed, whichever form of the word is printed.
  for (const [query, printed, marked] of [['gliomas', 'An adult glioma', 'glioma'], ['tumours', 'One tumor', 'tumor'],
    ['Rückert', 'Daniel Rueckert', 'Rueckert'], ['Rueckert', 'Daniel Rückert', 'Rückert'], ['BH Menze', 'Bjoern H. Menze', 'Menze']]) {
    const terms = ctx.searchTerms(query);
    assert.match(ctx.highlightTerms(printed, ctx.printedForms(terms)), new RegExp(`<mark class="highlight">${marked}</mark>`), query);
    const content = `${'Some other words. '.repeat(30)}${printed}`;
    assert.ok(ctx.searchSnippet({ content, plainContent: ctx.plainText(content) }, terms).includes(marked), `${query}: excerpt`);
  }
  // The words as typed come first: Kelly Roberts before the papers of Robert Graf.
  run(ctx, `searchQuery = "Roberts"; publications = [{title:"One",authors:"Robert Graf",promotion_rank:1},{title:"Two",authors:"Kelly Roberts",promotion_rank:2}];`);
  assert.deepEqual(ctx.sortPublications(run(ctx, 'publications')).map(p => p.title).join(), 'Two,One');
});

test('old and mistyped addresses lead to the page they mean', () => {
  const [, script] = fs.readFileSync(path.join(root, '404.html'), 'utf8').match(/<script>([^]*?)<\/script>/);
  const target = pathname => {
    let result = null;
    vm.runInNewContext(script, { location: { pathname, search: '?q=mri', hash: '#list', replace(url) { result = url; } } });
    return result;
  };
  for (const [from, to] of [['/web/team.html', '/team.html'], ['/web/team_members_subpage/Laurin.html', '/team_members_subpage/Laurin.html'],
    ['/Team', '/team.html'], ['/team/', '/team.html'], ['/join-us', '/join_us.html'], ['/publications/', '/research.html']]) {
    assert.equal(target(from), `${to}?q=mri#list`, from);
  }
  // Never to another site, and never round in circles when the page itself is missing.
  for (const from of ['/web//example.org/', '/nothing', '/constructor', '/team.html', '/']) assert.equal(target(from), null, from);
});

test('the parts of a DOI or arXiv number do not find other papers', () => {
  const ctx = context();
  const other = ctx.publicationText({ title: 'The abc of 1234 vessels, 2605 and 06903', doi: '10.1234/xyz' });
  for (const query of ['https://doi.org/10.1234/abc', 'arXiv:2605.06903']) assert.ok(!ctx.termMatcher(ctx.searchTerms(query))(other), query);
});

test('a paper is found by its arXiv address or number, also if its DOI is another one', () => {
  const ctx = context();
  const paper = { title: 'Example', doi: '10.1234/abc', pdf_link: 'https://arxiv.org/pdf/2605.06903' };
  for (const query of ['2605.06903', 'arXiv:2605.06903v2', 'https://arxiv.org/abs/2605.06903', 'arxiv.org/pdf/2605.06903v3.pdf',
    'https://doi.org/10.48550/arXiv.2605.06903', 'doi:10.48550/arXiv.2605.06903', 'arXiv 2605.06903', 'arXiv preprint arXiv:2605.06903',
    'arXiv:2605.06903v2 [cs.CL] 26 Sep 2026', 'https://export.arxiv.org/abs/2605.06903?context=cs', 'https://arxiv.org/html/2605.06903v2#S1',
    'https://www.publisher.example/article/10.1234/abc', 'doi: 10.1234/abc.']) {
    assert.ok(ctx.termMatcher(ctx.searchTerms(query))(ctx.publicationText(paper)), query);
    assert.ok(ctx.termMatcher(ctx.searchTerms(query))(ctx.publicationSearchEntry(paper).searchText), query);
  }
  assert.equal(ctx.arxivNumber({ url: 'https://doi.org/10.1234/abc' }), undefined);
  assert.equal(ctx.arxivNumber({ url: 'https://doi.org/10.1234/abc', arxiv: '2605.06903' }), '2605.06903');
});

test('the excerpt and the order of results follow whole words for short searches', () => {
  const ctx = context();
  const entry = ctx.publicationSearchEntry({ title: 'Example', abstract: `Explainable ${'filler '.repeat(40)}then AI ${'more '.repeat(40)}` });
  assert.match(ctx.searchSnippet(entry, ctx.searchTerms('AI')), /then AI more/);
  assert.match(ctx.searchSnippet(entry, ctx.searchTerms('then AI')), /then AI more/);
  assert.match(ctx.searchSnippet(entry, ctx.searchTerms('absent')), /^Explainable/);
  const tumor = ctx.publicationSearchEntry({ title: 'Example', abstract: `${'filler '.repeat(40)}a brain tumor ${'more '.repeat(40)}` });
  assert.match(ctx.searchSnippet(tumor, ctx.searchTerms('brain tumour')), /a brain tumor more/);
  assert.equal(ctx.highlightTerms('A tumor in wildDISCO, not in a liver', ['tumour', 'tumor', 'disco', 'live', 'iver']),
    'A <mark class="highlight">tumor</mark> in wild<mark class="highlight">DISCO</mark>, not in a <mark class="highlight">live</mark>r');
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
  assert.equal(doi.match(/<a [^>]*class="btn-link /g).length, 1);
  assert.match(doi, />DOI</);
  // The title opens the same page as the main button, without an extra Tab stop.
  assert.match(paper, /<h3[^>]*><a href="https:\/\/arxiv\.org\/abs\/1234"[^>]*tabindex="-1">/);
});

test('code and data links are shown, filtered together and blocked when unsafe', async () => {
  const publications = [
    { title: 'With code', code_url: 'https://github.com/a/b' }, { title: 'With data', data_url: 'https://zenodo.org/records/1' },
    { title: 'Unsafe', code_url: 'javascript:alert(1)' }, { title: 'Neither' }
  ];
  const ctx = context({ fetch: async () => json({ publications }) });
  ctx.list = await ctx.fetchPublications();
  const [code, data, unsafe] = ctx.list.map(p => ctx.renderPublication(p));
  assert.match(code, /href="https:\/\/github\.com\/a\/b"[^>]*>Code</);
  assert.match(data, /href="https:\/\/zenodo\.org\/records\/1"[^>]*>Data</);
  assert.doesNotMatch(unsafe, /javascript:|>Code</);
  run(ctx, 'publications = list; activeFilter = "code"');
  assert.deepEqual([...ctx.getFilteredPublications()].map(p => p.title), ['With code', 'With data']);
});

test('a citation has the right type, spells out the conference and escapes special characters', () => {
  const ctx = context();
  const cite = record => ctx.bibtex({ title: 'On the CO₂ & Vessel_Study', authors: 'Ada B. van Loan, Müller Consortium', year: 2024, ...record });
  assert.equal(cite({ venue: 'MICCAI 2024', doi: 'https://doi.org/10.1/x_1' }), [
    '@inproceedings{loan2024co2,', '  title = {{On the CO$_2$ \\& Vessel\\_Study}},', '  author = {Ada B. van Loan and {Müller Consortium}},',
    '  booktitle = {Medical Image Computing and Computer Assisted Intervention (MICCAI)},', '  year = {2024},', '  doi = {10.1/x_1}', '}', ''].join('\n'));
  assert.match(cite({ venue: 'Nature Methods' }), /^@article[^]*journal = \{Nature Methods\}/);
  assert.match(cite({ venue: 'PhD thesis, ETH Zurich' }), /^@phdthesis[^]*school = \{ETH Zurich\}/);
  assert.match(cite({ venue: 'MIDL 2024 (short paper)' }), /note = \{Short paper\}/);
  assert.match(cite({ venue: 'arXiv', url: 'https://arxiv.org/abs/2401.01234' }), /^@misc[^]*eprint = \{2401\.01234\}[^]*url = /);
});

test('two papers with the same citation key stay apart in one file', () => {
  const ctx = context();
  run(ctx, 'publications = [1, 2].map(n => ({ id: n, title: "Vessel graphs", authors: "A Person", year: 2024 }))');
  assert.deepEqual([...run(ctx, 'publications.map(citationKey)')], ['person2024vessel', 'person2024vesselb']);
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
  const ctx = context({ document, CustomEvent, window: { location: new URL(document.baseURI), matchMedia: () => motion },
    setInterval: callback => { timers.add(callback); return callback; }, clearInterval: callback => timers.delete(callback) });
  return { ctx, carousel, wrap, pause, prev, next, document, timers };
}
test('carousel pauses on focus and manual navigation does not restart it while focused', () => {
  const state = carouselContext(); state.ctx.initializeCarousel(); assert.equal(state.timers.size, 1);
  state.document.activeElement = state.next;
  state.carousel.dispatchEvent(new Event('focusin')); assert.equal(state.timers.size, 0);
  state.next.dispatchEvent(new Event('click')); assert.equal(state.timers.size, 0);
  // A visitor who picked a slide stays on it, also after leaving the banner.
  state.document.activeElement = null;
  state.carousel.dispatchEvent(new Event('focusout')); assert.equal(state.timers.size, 0);
});
test('carousel reinitialization leaves one timer and honors the explicit pause choice', () => {
  const state = carouselContext(); state.ctx.initializeCarousel(); state.ctx.initializeCarousel();
  assert.equal(state.timers.size, 1);
  state.pause.dispatchEvent(new Event('click')); assert.equal(state.timers.size, 0);
  state.ctx.initializeCarousel(); assert.equal(state.timers.size, 0);
  assert.equal(state.pause.textContent, 'Play slideshow');
});
