/* Optional real-browser checks. Requires `playwright`; see readme.md. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const filename = path.resolve(root, '.' + (pathname.endsWith('/') ? pathname + 'index.html' : pathname));
    if (!filename.startsWith(root + path.sep)) throw Error('outside root');
    const body = await fs.promises.readFile(filename);
    res.writeHead(200, { 'Content-Type': types[path.extname(filename)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end('Not found');
  }
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    // Never send test submissions or load third-party embeds over the network.
    await context.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ status: 200, body: '' }));
    const page = await context.newPage();
    // The header is in use from the start, so the shared copy must not replace it later.
    await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
      window.firstHeader = document.querySelector('.header');
    }));
    const errors = [];
    // Measure the drawn paths in viewport coordinates. A centred line box
    // alone cannot catch a glyph sitting low on its font baseline.
    const checkIcons = async selector => {
      const buttons = page.locator(selector);
      assert.ok(await buttons.count(), selector);
      const offsets = await buttons.evaluateAll(items => items.map(button => {
        const icon = button.querySelector(".control-icon");
        const bounds = icon.getBBox();
        const middle = new DOMPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
          .matrixTransform(icon.getScreenCTM());
        const rect = button.getBoundingClientRect();
        return [Math.abs(middle.x - rect.x - rect.width / 2), Math.abs(middle.y - rect.y - rect.height / 2)];
      }));
      assert.ok(offsets.flat().every(offset => offset < .5), `${selector} icon centres: ${offsets}`);
    };
    const checkPager = async target => {
      const geometry = await target.locator('#carousel-indicators').evaluate(bar => {
        const rect = bar.getBoundingClientRect();
        const dots = [...bar.querySelectorAll('.dot')].map(button => {
          const box = button.getBoundingClientRect();
          const mark = getComputedStyle(button, '::before');
          const matrix = new DOMMatrixReadOnly(mark.transform);
          return {
            x: box.left + box.width / 2 - rect.left,
            y: box.top + box.height / 2 - rect.top,
            width: box.width, height: box.height,
            round: mark.borderRadius === '50%' && mark.width === mark.height && matrix.a === matrix.d
          };
        });
        return { width: rect.width, height: rect.height, surface: parseFloat(getComputedStyle(bar, '::before').width), dots };
      });
      const { width, height, surface, dots } = geometry;
      assert.equal(dots.length, 7);
      assert.ok(Math.abs(surface - width) < 1, 'the glass covers the whole control');
      const pitch = (width - height) / (dots.length - 1);
      dots.forEach((dot, i) => {
        assert.ok(dot.width >= 24 && dot.height >= 44, 'keep the hit target larger than the mark');
        assert.ok(dot.round && Math.abs(dot.y - height / 2) < .5, 'round marks centred vertically');
        assert.ok(Math.abs(dot.x - height / 2 - pitch * i) < .5, 'even spacing from cap to cap');
      });
    };
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    // The console does not say which file is missing.
    page.on('response', response => { if (response.status() === 404) errors.push(`missing: ${response.url()}`); });
    const pages = ['index.html', 'research.html', 'team.html', 'join_us.html', 'contact.html', 'pi.html',
      ...fs.readdirSync(path.join(root, 'team_members_subpage')).filter(name => name.endsWith('.html')).map(name => `team_members_subpage/${name}`)];

    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const name of pages) {
        await page.goto(`${origin}/${name}`);
        await page.waitForSelector('.header .logo');
        await page.waitForFunction(() => document.querySelector('#current-year')?.textContent);
        if (name === 'index.html') await page.waitForSelector('.lab-intro-slide h2');
        if (name === 'research.html') await page.waitForSelector('.pub-item');
        assert.equal(await page.locator('#nav-logo').getAttribute('href'), `${origin}/index.html`);
        assert.ok(await page.evaluate(() => firstHeader === document.querySelector('.header')), `${name}: the header stays in place`);
        assert.ok(await page.locator('main h1').count(), `${name} has a heading`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name}: horizontal overflow at ${width}px`);
        assert.equal(await page.locator(':is(div, span, p)[aria-label]:not([role])').count(), 0, `${name}: screen readers skip a label without a role`);
        if (name.startsWith('team_members_subpage/')) assert.equal(await page.locator('#nav-team').getAttribute('aria-current'), 'page');
        assert.deepEqual(errors.splice(0), [], `${name} at ${width}px: browser errors`);
      }
    }
    console.log(`PASS: all ${pages.length} pages at desktop and mobile widths, nested navigation, CSP, and console checks`);

    // The widths between phone and desktop have layouts of their own.
    for (const [width, largestCard, people] of [[600, 1000, 3], [744, 620, 3], [1024, 500, 5]]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const name of ['index.html', 'research.html', 'team.html', 'join_us.html', 'contact.html', 'pi.html']) {
        await page.goto(`${origin}/${name}`);
        await page.waitForFunction(() => document.querySelector('#current-year')?.textContent); // The footer arrives later.
        if (name === 'index.html') await page.waitForSelector('.pub-card');
        if (name === 'research.html') {
          await page.waitForSelector('.pub-item');
          const cards = await page.locator('.pub-item').evaluateAll(items => items.map(item => item.getBoundingClientRect().height));
          const mean = cards.reduce((sum, height) => sum + height, 0) / cards.length;
          assert.ok(mean < largestCard, `papers are ${Math.round(mean)}px high at ${width}px`);
        }
        if (name === 'team.html') {
          const rows = await page.locator('.team-section').last().locator('.team-card').evaluateAll(cards => cards.map(card => Math.round(card.getBoundingClientRect().top)));
          assert.equal(rows.filter(top => top === rows[0]).length, people, `people in a row at ${width}px`);
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: horizontal overflow at ${width}px`);
        assert.ok(await page.evaluate(() => Math.abs(document.documentElement.scrollHeight - scrollY - document.querySelector('.footer').getBoundingClientRect().bottom) < 1),
          `${name}: nothing below the footer at ${width}px`);
      }
    }
    assert.deepEqual(errors.splice(0), [], 'tablet widths');
    await page.setViewportSize({ width: 390, height: 1000 }); // The checks below need results that scroll.
    console.log('PASS: papers, people and footer keep their places at tablet widths');

    // Some people set their browser to double text size. Rows of cards must then make room.
    const large = await chromium.launch({ headless: true, args: ['--blink-settings=defaultFontSize=32'] });
    const reader = await large.newPage();
    await reader.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ status: 200, body: '' }));
    for (const width of [390, 610, 720, 950, 1100, 1440]) {
      await reader.setViewportSize({ width, height: 900 });
      await reader.goto(`${origin}/team.html`);
      const gaps = await reader.locator('.team-grid').evaluateAll(grids => grids.flatMap(grid => {
        const names = [...grid.querySelectorAll('h3')].map(name => {
          const range = document.createRange();
          range.selectNodeContents(name);
          return range.getBoundingClientRect();
        });
        return names.slice(1).map((name, i) => name.top > names[i].top + 20 ? 99 : name.left - names[i].right);
      }));
      assert.ok(Math.min(...gaps) >= 4, `names ${Math.min(...gaps)}px apart at ${width}px with large text`);
      await reader.goto(`${origin}/research.html`);
      await reader.waitForSelector('.pub-item');
      assert.ok(await reader.evaluate(() => [...document.querySelectorAll('.pub-item *')].every(item => item.getBoundingClientRect().right <= innerWidth)),
        `papers stay on the page at ${width}px with large text`);
    }
    await large.close();
    console.log('PASS: names and papers have room with double text size');

    await page.goto(`${origin}/index.html`);
    await page.waitForSelector('.pub-card');
    await checkIcons('.search-btn, .gallery-controls button, .pub-scroll-btn');
    // The second press of a double-click must not close the dialog again.
    await page.locator('.search-btn').dblclick();
    await checkIcons('.overlay-close');
    await page.locator('.search-input').fill('Chenjun');
    await page.waitForSelector('.search-results a');
    assert.ok((await page.locator('.search-results').textContent()).includes('Chenjun Li'));
    await page.keyboard.press('ArrowDown');
    assert.ok(await page.locator('.search-results a').first().evaluate(item => item === document.activeElement));
    await page.keyboard.press('ArrowUp');
    assert.ok(await page.locator('.search-input').evaluate(input => input === document.activeElement));
    const backdropCoversResults = await page.locator('#search-overlay').evaluate(overlay => {
      overlay.scrollTop = overlay.scrollHeight;
      const rect = overlay.querySelector('.blur-bg').getBoundingClientRect();
      return overlay.scrollTop > 0 && rect.top === 0 && rect.bottom >= innerHeight;
    });
    assert.ok(backdropCoversResults, 'search backdrop must cover the screen after scrolling');
    await page.waitForFunction(() => document.querySelector('#search-overlay').classList.contains('is-scrolled'));
    assert.equal(await page.locator('.search-toolbar').evaluate(bar => getComputedStyle(bar, '::before').opacity), '1',
      'results are veiled behind the pinned search field');
    const pinnedSearch = await page.locator('.search-field').boundingBox();
    assert.ok(pinnedSearch.y >= 0 && pinnedSearch.y + pinnedSearch.height < 100, 'search stays reachable');
    const clearSearch = page.locator('.search-field .clear-search');
    await checkIcons('.search-field .clear-search');
    await clearSearch.click();
    assert.ok(await page.locator('.search-input').evaluate(input => !input.value && input === document.activeElement));
    assert.equal(await page.locator('.search-results a').count(), 0);
    assert.ok(await clearSearch.isHidden());
    // The word as typed comes first: "Martins" before the many papers by people called Martin.
    await page.locator('.search-input').fill('Martins');
    await page.waitForFunction(() => document.querySelector('.search-results a mark')?.textContent === 'Martins');
    await page.locator('.search-input').fill('Join Us');
    const result = page.locator('.search-results a').first();
    await page.waitForFunction(() => document.querySelector('.search-results a')?.href.endsWith('/join_us.html'));
    assert.ok((await result.locator('p').innerText()).length <= 140, 'title-only matches should show a short excerpt');
    await result.hover();
    assert.equal(await result.evaluate(el => getComputedStyle(el).color), 'rgb(255, 255, 255)');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#search-overlay').getAttribute('aria-hidden'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement.className), 'search-btn');
    await page.setViewportSize({ width: 832, height: 375 });
    await page.locator('#open-legal-notice').dblclick();
    assert.equal(await page.locator('#legal-notice-popup').getAttribute('aria-hidden'), 'false');
    await page.locator('.legal-popup-content').evaluate(d => { d.scrollTop = d.scrollHeight; });
    const closeRect = await page.locator('.legal-popup-close').boundingBox();
    assert.ok(closeRect.y > 0 && closeRect.y + closeRect.height < 375, 'notice stays dismissible after scrolling');
    await checkIcons('.legal-popup-close');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'open-legal-notice');
    await page.setViewportSize({ width: 390, height: 1000 });
    await checkPager(page);
    const indicators = page.locator('#carousel-indicators .dot');
    await indicators.first().focus();
    await page.keyboard.press('ArrowRight');
    assert.ok(await indicators.nth(1).evaluate(dot => dot === document.activeElement));
    await page.keyboard.press('Enter');
    assert.equal(await indicators.nth(1).getAttribute('aria-current'), 'true');
    await page.keyboard.press('Control+ArrowRight');
    assert.equal(await indicators.nth(1).getAttribute('aria-current'), 'true');
    for (const index of [1, 2, 3, 4, 5, 6, 0]) {
      await page.locator('#carousel-indicators .dot').nth(index).click();
      assert.equal(await page.locator('#carousel-indicators .dot[aria-current="true"]').getAttribute('aria-label'),
        await page.locator('#carousel-indicators .dot').nth(index).getAttribute('aria-label'));
      await page.waitForFunction(() => {
        const hero = document.querySelector('.hero-carousel').getBoundingClientRect();
        const active = document.querySelector('.carousel-slide.active').getBoundingClientRect();
        const title = document.querySelector('.carousel-slide.active h2').getBoundingClientRect();
        return Math.abs(active.left - hero.left) < 1 && title.left >= hero.left && title.right <= hero.right + 1;
      });
    }
    await page.locator('#carousel-indicators .dot').nth(1).click();
    await page.locator('.carousel-slide.active .paper-collage-frame').first().click();
    assert.equal(await page.locator('#paper-zoom-modal').getAttribute('aria-hidden'), 'false');
    await checkIcons('.paper-zoom-close');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#paper-zoom-modal').getAttribute('aria-hidden'), 'true');
    const photo = page.locator('.small-card').first();
    await photo.focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.paper-zoom-modal.is-open');
    const zoom = page.locator('.paper-zoom-image-wrap img');
    assert.equal(await zoom.getAttribute('alt'), await photo.locator('img').getAttribute('alt'));
    await page.keyboard.press('Escape');
    assert.ok(await photo.evaluate(item => item === document.activeElement));
    await page.locator('#gallery-next').click();
    await page.waitForFunction(() => document.querySelector('.cards-scroll-wrapper').scrollLeft > 1);
    await page.locator('#gallery-prev').click();
    await page.waitForFunction(() => document.querySelector('.cards-scroll-wrapper').scrollLeft < 1);
    console.log('PASS: keyboard search, gallery preview, focus return and gallery navigation');

    // Hold back the publication data, then compare the page before and after.
    for (const [file, selector] of [['index.html', '.hero-carousel'], ['research.html', '.pub-controls']]) {
      for (const width of [320, 390, 600, 768, 1024, 1440]) {
        const slow = await context.newPage();
        let release;
        const held = new Promise(resolve => { release = resolve; });
        await slow.route('**/data/publications.json*', async route => { await held; await route.continue(); });
        await slow.setViewportSize({ width, height: 844 });
        await slow.goto(`${origin}/${file}`, { waitUntil: 'domcontentloaded' });
        const height = () => slow.locator(selector).evaluate(box => box.offsetHeight);
        const before = await height();
        release();
        await slow.waitForSelector(file === 'index.html' ? '.dot' : '.pub-item');
        assert.ok(Math.abs(await height() - before) <= 1, `${file} keeps its height at ${width}px while data loads`);
        await slow.close();
      }
    }
    console.log('PASS: banner and publication filters keep their height while data loads');
    await page.locator('.pub-card-image img').first().evaluate(img => { img.src = 'data:image/png;base64,eA=='; });
    await page.waitForFunction(() => {
      const img = document.querySelector('.pub-card-image img');
      return img.naturalWidth > 0 && img.src.includes('/images/publications/default.png');
    });
    console.log('PASS: search, profile indexing, legal notice, paper preview, and focus restoration');
    console.log('PASS: existing publication image fallbacks remain functional');

    await page.setViewportSize({ width: 1440, height: 900 });
    // Keep the first data request in flight while the visitor edits controls.
    let releaseData;
    const waiting = new Promise(resolve => { releaseData = resolve; });
    await page.route('**/data/publications.json*', async route => {
      await waiting;
      await route.continue();
    });
    await page.goto(`${origin}/research.html`, { waitUntil: 'domcontentloaded' });
    const pubSearch = page.locator('.pub-search input');
    await pubSearch.fill('brain');
    await page.locator('[data-filter="mri"]').click();
    await page.locator('#sort-select').selectOption('title');
    await page.waitForURL(/q=brain/);
    releaseData();
    await page.waitForSelector('.pub-item');
    await page.unroute('**/data/publications.json*');
    assert.equal(await pubSearch.inputValue(), 'brain');
    assert.equal(await page.locator('[data-filter="mri"]').getAttribute('aria-pressed'), 'true');
    const titles = (await page.locator('.pub-item h3').allTextContents()).map(t => t.toLowerCase());
    assert.deepEqual(titles, [...titles].sort());

    await page.locator('#clear-pub-filters').click();
    await page.evaluate(() => window.scrollTo({ top: 1350, behavior: 'instant' }));
    await pubSearch.fill('no-match-regression-test');
    await page.waitForSelector('[data-reset-filters]');
    const checkResultsPosition = async () => {
      const filters = await page.locator('.pub-controls').boundingBox();
      const list = await page.locator('#publications-container').boundingBox();
      assert.ok(filters.y >= 0 && list.y >= filters.y + filters.height - 1 && list.y < 850);
    };
    await checkResultsPosition();
    await page.locator('[data-reset-filters]').click();
    await page.locator('[data-page="2"]').click();
    await checkResultsPosition();
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => document.activeElement.matches('.pub-links a')));
    console.log('PASS: loading preserves filters and sorting, sticky results and pagination focus');

    // The papers arrive above the collaborators. Whoever reloads the page down there
    // returns to the same place, and whoever is already reading there stays.
    for (const reloads of [true, false]) {
      const slow = await context.newPage();
      const place = () => slow.locator('.collab-wrapper').evaluate(row => row.getBoundingClientRect().top);
      let before, release;
      await slow.setViewportSize({ width: 1440, height: 789 });
      if (reloads) {
        await slow.goto(`${origin}/research.html`);
        await slow.waitForSelector('.pub-item');
        await slow.evaluate(() => window.scrollTo({ top: 1700, behavior: 'instant' }));
        before = await place();
      }
      const held = new Promise(resolve => { release = resolve; });
      await slow.route('**/data/publications.json*', async route => { await held; await route.continue(); });
      if (reloads) await slow.reload({ waitUntil: 'domcontentloaded' });
      else await slow.goto(`${origin}/research.html`, { waitUntil: 'domcontentloaded' });
      await slow.waitForSelector('.footer');
      if (!reloads) {
        await slow.mouse.move(700, 400);
        await slow.mouse.wheel(0, 5000);
      }
      await slow.waitForTimeout(400);
      before ??= await place();
      release();
      await slow.waitForSelector('.pub-item');
      await slow.waitForTimeout(300);
      const moved = await place() - before;
      assert.ok(Math.abs(moved) <= 1, `the page moved ${moved}px when the papers arrived${reloads ? ' after a reload' : ''}`);
      await slow.close();
    }
    console.log('PASS: a reload returns to the same place, and late papers do not move the reader');

    // At these widths the last partially visible card used to be skipped.
    for (const width of [1100, 768]) {
      await page.setViewportSize({ width, height: 900 });
      const seen = await page.locator('.collab-container').evaluate(async strip => {
        const cards = [...strip.querySelectorAll('.collab-item')];
        const next = document.querySelector('.collaborators .scroll-btn.next');
        const visible = new Set();
        strip.scrollLeft = 0;
        for (let i = 0; i <= cards.length; i++) {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const bounds = strip.getBoundingClientRect();
          cards.forEach(card => {
            const rect = card.getBoundingClientRect();
            if (rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1) visible.add(card);
          });
          if (next.getAttribute('aria-disabled') === 'true') break;
          next.click();
        }
        return cards.length > 0 && visible.size === cards.length;
      });
      assert.ok(seen, `each collaborator is fully visible at ${width}px`);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/research.html?member=Johannes%20C.%20Paetzold`);
    await page.waitForSelector('.pub-item');
    await page.setViewportSize({ width: 390, height: 844 });
    // Allow responsive layout to settle, including previously offscreen cards.
    const checkMobileResults = () => page.waitForFunction(() => {
      const active = document.querySelector('.pub-member-filters .active');
      if (!active || !document.querySelector('.pub-item')) return false;
      const item = active.getBoundingClientRect();
      const row = active.parentElement.getBoundingClientRect();
      return document.documentElement.scrollWidth <= innerWidth + 1 &&
        item.left >= row.left - 1 && item.right <= row.right + 1;
    });
    await checkMobileResults();
    await page.reload();
    await checkMobileResults();
    await page.waitForSelector('.pub-item');
    assert.equal(await page.locator('.pub-member-filters .active').textContent(), 'Johannes C. Paetzold');
    await page.locator('.pub-search input').fill('   MELD   ');
    await page.waitForFunction(() => document.querySelectorAll('.pub-item').length === 1);
    assert.ok((await page.locator('.pub-item h3').textContent()).includes('MELD'));
    await checkIcons('.pub-search .clear-search');
    await page.locator('.pub-search .clear-search').click();
    await page.waitForFunction(() => document.querySelectorAll('.pub-item').length === 5);
    assert.ok(await pubSearch.evaluate(input => !input.value && input === document.activeElement));
    assert.equal(new URL(page.url()).searchParams.get('member'), 'Johannes C. Paetzold');
    assert.ok(!new URL(page.url()).searchParams.has('q'));
    await page.locator('.pagination-btn.next').click();
    const activePage = page.locator('.page-numbers [aria-current="page"]');
    assert.equal(await activePage.textContent(), '2');
    await activePage.hover();
    assert.equal(await activePage.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(17, 17, 17)');
    await page.locator('#sort-select').selectOption('citations');
    await checkIcons('#sort-direction, .pagination-btn, .scroll-btn');
    assert.equal(await page.locator('#sort-direction').getAttribute('aria-label'), 'Order: descending');
    await page.locator('#sort-direction').click();
    await checkIcons('#sort-direction');
    assert.equal(await page.locator('#sort-direction').getAttribute('aria-label'), 'Order: ascending');
    assert.equal(await page.locator('.page-numbers [aria-current="page"]').textContent(), '1');
    // The skip link adds a step to the history. After Back, address and list must still agree.
    await page.goto(`${origin}/research.html`);
    await page.waitForSelector('.pub-item');
    await page.locator('.skip-link').focus();
    await page.keyboard.press('Enter');
    await page.locator('.pub-filters button[data-filter="topology"]').click();
    await page.waitForFunction(() => new URL(location).searchParams.get('filter') === 'topology');
    await page.goBack();
    await page.waitForFunction(() => !location.hash
      && (new URL(location).searchParams.get('filter') || 'all') === document.querySelector('.pub-filters button.active').dataset.filter);
    console.log('PASS: publication URL parameters, whitespace search, filtering, pagination, and sorting');
    assert.deepEqual(errors.splice(0), [], 'unexpected browser interaction errors');

    await page.route('**/data/publications.json*', route => route.fulfill({ status: 503, body: 'Unavailable' }));
    await page.goto(`${origin}/research.html`);
    await page.waitForSelector('#publications-container [role="alert"]');
    assert.equal(await page.locator('.pagination-btn.next').isDisabled(), true);
    assert.equal(await page.locator('.pagination').isVisible(), false, 'no page buttons without papers');
    await page.unroute('**/data/publications.json*');
    // The deliberately simulated HTTP failure is expected to log a network error.
    errors.splice(0);
    console.log('PASS: publication failure is distinguished from an empty search');

    for (const [name, script, message] of [['research.html', 'publications.js', '#publications-container [role="alert"] button'],
      ['index.html', 'featured-publications.js', '.pub-featured .no-results a']]) {
      await page.route(`**/js/${script}*`, route => route.abort());
      await page.goto(`${origin}/${name}`);
      await page.waitForSelector(message);
      assert.equal(await page.locator('.pagination:visible, .pub-scroll-btn:visible').count(), 0, `${name}: no controls for a missing list`);
      await page.unroute(`**/js/${script}*`);
    }
    await page.goto(`${origin}/research.html`);
    await page.waitForSelector('.pub-item');
    errors.splice(0);
    console.log('PASS: a missing list script is explained instead of leaving a gap');

    await page.goto(`${origin}/contact.html`);
    await page.waitForSelector('#contact-website');
    await page.locator('#name').fill('Browser Test');
    await page.locator('#email').fill('test@example.org');
    await page.locator('#message').fill('   short   ');
    await page.locator('.submit-btn').click();
    assert.equal(await page.locator('#message').evaluate(el => el.checkValidity()), false);
    assert.ok((await page.locator('.form-status').textContent()).includes('10 characters'));
    await page.locator('#message').fill('This is an automated test message.');
    assert.equal(await page.locator('.form-status').textContent(), '');
    assert.ok(await page.locator('#message').evaluate(el => el.checkValidity()));
    await page.waitForTimeout(2600);
    let posts = 0;
    await page.route('https://script.google.com/**', route => {
      posts++;
      const data = JSON.parse(route.request().postData());
      assert.equal(data.email, 'test@example.org');
      assert.ok(data.elapsed >= 2500);
      assert.equal(route.request().headers()['content-type'], 'text/plain;charset=UTF-8');
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': origin }, body: '{"ok":true}' });
    });
    await page.locator('.submit-btn').click();
    await page.waitForFunction(() => document.querySelector('.form-status').textContent.includes('message has been received'));
    assert.equal(posts, 1);
    assert.equal(await page.locator('#message').inputValue(), '');
    console.log('PASS: contact validation and mocked submission; no real email sent');

    await page.waitForFunction(() => !document.querySelector('.submit-btn').disabled);
    await page.locator('#name').fill('Browser Test');
    await page.locator('#email').fill('test@example.org');
    const retryMessage = 'Keep this message after a network failure.';
    await page.locator('#message').fill(retryMessage);
    await page.route('https://script.google.com/**', route => route.abort('internetdisconnected'));
    await page.locator('.submit-btn').click();
    await page.waitForFunction(() => document.querySelector('.form-status').textContent.includes('could not confirm delivery'));
    assert.equal(await page.locator('#message').inputValue(), retryMessage);
    await page.waitForFunction(() => !document.querySelector('.submit-btn').disabled);
    assert.equal(await page.locator('#contact-form').getAttribute('aria-busy'), null);
    // The deliberately aborted request is expected to log a network error.
    assert.ok(errors.every(message => message.includes('ERR_INTERNET_DISCONNECTED')), errors.join('\n'));
    errors.splice(0);
    console.log('PASS: transport failure preserves the message and allows a retry');

    const sendRect = await page.locator('.submit-btn').boundingBox();
    assert.ok(sendRect.height >= 44);
    const editedMessage = 'An unsent edit made while awaiting confirmation.';
    await page.route('https://script.google.com/**', async route => {
      assert.equal(JSON.parse(route.request().postData()).message, retryMessage);
      const pendingRect = await page.locator('.submit-btn').boundingBox();
      assert.equal(pendingRect.width, sendRect.width, 'sending does not resize the button');
      await page.locator('#message').fill(editedMessage);
      return route.fulfill({ headers: { 'Access-Control-Allow-Origin': origin }, json: { ok: true } });
    });
    await page.locator('.submit-btn').click();
    await page.waitForFunction(() => document.querySelector('.form-status').textContent.includes('edits have not been sent'));
    assert.equal(await page.locator('#message').inputValue(), editedMessage);
    assert.equal(await page.locator('.submit-btn .btn-hover').count(), 1);
    console.log('PASS: successful retry preserves edits made during submission and restores the send button');

    // Use real pointer input and animations here, before mocking the autoplay clock.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${origin}/index.html`);
    await page.waitForSelector('#nav-home[aria-current="page"]');
    await checkIcons('.carousel-arrow');
    assert.equal(await page.locator('.hero-carousel').evaluate(hero => {
      hero.querySelectorAll('.carousel-slide')[2].scrollIntoView({ inline: 'start', block: 'nearest', behavior: 'instant' });
      return hero.scrollLeft;
    }), 0, 'the banner cannot be scrolled off its active slide');
    await page.waitForSelector('.pub-card');
    const center = async locator => {
      const { x, y, width, height } = await locator.boundingBox();
      return { x: x + width / 2, y: y + height / 2 };
    };
    const drag = async (from, to) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 12 });
    };

    // Release over the original link, where an unsuppressed click would navigate.
    const link = page.locator('.lab-intro-slide .hero-btn.secondary');
    const start = await center(link);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (const dx of [12, -12]) {
      await page.mouse.move(start.x + dx, start.y);
      const actual = (await center(link)).x - start.x;
      assert.ok(actual / dx > .7 && actual / dx < 1, 'a small pull responds immediately in either direction');
    }
    await page.mouse.move(start.x + 40, start.y);
    const waitForPull = pulled => page.waitForFunction(({ x, pulled }) => {
      const rect = document.querySelector('.lab-intro-slide .hero-btn.secondary').getBoundingClientRect();
      const dx = rect.left + rect.width / 2 - x;
      return pulled ? dx > 2 && dx < 40 : Math.abs(dx) < 1;
    }, { x: start.x, pulled }, { timeout: 2500 });
    await waitForPull(true);
    await page.mouse.up();
    await waitForPull(false);
    assert.equal(page.url(), `${origin}/index.html`);

    const dots = page.locator('#carousel-indicators .dot');
    const checkSlide = async index => {
      await page.waitForFunction(i => {
        const slide = document.querySelectorAll('.carousel-slide')[i];
        const banner = document.querySelector('.hero-carousel');
        // A spring may cross its final coordinate before it comes to rest.
        return slide.classList.contains('active') &&
          !slide.parentElement.getAnimations().length &&
          Math.abs(slide.getBoundingClientRect().left - banner.getBoundingClientRect().left) < 1;
      }, index, { timeout: 2500 });
      assert.equal(await dots.nth(index).getAttribute('aria-current'), 'true');
    };
    // Both sides of the loop must move with the pointer on the same frame.
    // Reverse direction without letting go, then cancel a swipe.
    const banner = await page.locator('.hero-carousel').boundingBox();
    const handle = { x: banner.x + 340, y: banner.y + 76 };
    const checkPan = async (index, dx) => {
      await page.mouse.move(handle.x + dx, handle.y);
      const rect = await page.locator('.carousel-slide').nth(index).boundingBox();
      assert.ok(Math.abs(rect.x - banner.x - dx) < 1, `slide ${index} must follow ${dx}px`);
    };
    await page.mouse.move(handle.x, handle.y);
    await page.mouse.down();
    await checkPan(0, -180);
    await checkPan(0, 180);
    const weights = () => dots.evaluateAll(items => items.map(dot => Number(dot.style.getPropertyValue('--weight'))));
    const wrapWeights = await weights();
    assert.ok(wrapWeights[0] > 0 && wrapWeights[6] > 0 && wrapWeights.slice(1, 6).every(w => w === 0),
      'panning past the first slide should only light the two end dots');
    const last = await page.locator('.carousel-slide').last().boundingBox();
    assert.ok(Math.abs(last.x + last.width - banner.x - 180) < 1, 'no gap behind the introduction');
    await page.mouse.up();
    await checkSlide(6);
    await page.mouse.move(handle.x, handle.y);
    await page.mouse.down();
    await checkPan(6, -180);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await checkSlide(6);
    await page.locator('#carousel-next').click();
    await checkSlide(0);

    await drag(await center(dots.first()), await center(dots.nth(4)));
    assert.ok((await weights())[4] > .98, 'the mark follows the pointer before release');
    await page.mouse.up();
    // A long jump must not sweep through the three intervening papers.
    assert.ok(await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      return [...document.querySelectorAll(".carousel-slide")].slice(1, 4).every(slide => {
        const box = slide.getBoundingClientRect();
        return box.right <= 1 || box.left >= innerWidth - 1;
      });
    }), 'no intermediate slides during a scrub');
    await checkSlide(4);
    assert.equal(await page.locator('.is-scrubbing').count(), 0);
    await page.locator('#carousel-next').click();
    await checkSlide(5);
    await page.keyboard.press('ArrowLeft');
    await checkSlide(4);

    const destination = await center(page.locator('#nav-team'));
    const home = await center(page.locator('#nav-home'));
    await drag(home, destination);
    await page.mouse.move(home.x, home.y + 100, { steps: 5 });
    await page.mouse.up();
    assert.equal(page.url(), `${origin}/index.html`, 'releasing outside the navigation cancels a drag');
    assert.equal(await page.locator('.glass-held').count(), 0);
    const readLens = () => page.locator('.top-nav ul').evaluate(track => {
      const lens = getComputedStyle(track, '::before');
      const matrix = new DOMMatrixReadOnly(lens.transform);
      const origin = parseFloat(lens.transformOrigin);
      return track.getBoundingClientRect().left + origin + matrix.m41 +
        (parseFloat(lens.width) / 2 - origin) * matrix.a;
    });
    await drag(destination, home);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.mouse.move(home.x, home.y + 100);
    await page.waitForTimeout(600);
    assert.ok(Math.abs(await readLens() - home.x) < 1, 'cancel restores the current page');
    assert.equal(page.url(), `${origin}/index.html`);
    await drag(home, destination);
    const lensCenter = await readLens();
    assert.ok(Math.abs(lensCenter - destination.x) < 2, 'glass follows the pointer before release');
    await page.mouse.up();
    await page.waitForURL(`${origin}/team.html`, { timeout: 5000 });
    await page.waitForSelector('#nav-team[aria-current="page"]');
    const researchLink = await page.locator('#nav-research').boundingBox();
    await drag(await center(page.locator('#nav-home')), { x: researchLink.x + 2, y: destination.y });
    await page.mouse.up();
    await page.waitForURL(`${origin}/research.html`, { timeout: 5000 });
    console.log('PASS: elastic link pull and release, carousel scrubbing, mouse and keyboard steps, navigation drag');

    assert.deepEqual(errors, [], 'unexpected browser errors');
    await context.close();

    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'no-preference'
    });
    await phone.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ status: 200, body: '' }));
    const mobile = await phone.newPage();
    mobile.on('pageerror', error => errors.push(error.message));
    const input = await phone.newCDPSession(mobile);
    const touch = (type, x, y) => input.send('Input.dispatchTouchEvent', {
      type: 'touch' + type, touchPoints: x === undefined ? [] : [{ x, y }]
    });
    const lastSlide = [];
    mobile.on('request', request => { if (/hero\/auto_6295fd2b61/.test(request.url())) lastSlide.push(request.url()); });
    await mobile.goto(`${origin}/index.html`);
    await mobile.waitForSelector('.pub-card');
    await mobile.waitForTimeout(500);
    assert.equal(lastSlide.length, 0, 'the last slide waits until somebody touches the banner');
    await mobile.locator('.lab-intro-slide h2').tap();
    assert.equal(await mobile.locator('#carousel-wrapper').getAttribute('aria-live'), 'off',
      'a touch-only hover must not leave autoplay paused');
    await mobile.locator('.dot').nth(1).tap();
    await mobile.waitForFunction(() => [...document.querySelectorAll('.carousel-slide:last-child img')].every(image => image.complete && image.naturalWidth));
    assert.ok(lastSlide.length, 'and loads after the first touch');
    assert.equal(await mobile.locator('#carousel-wrapper').getAttribute('aria-live'), 'polite',
      'the banner stays on the slide a visitor picked');

    // iPhones count both taps of a double tap as first ones. The second must not close the search again.
    assert.ok(await mobile.evaluate(() => {
      const box = document.querySelector('.search-btn').getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, detail: 1, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
      for (const type of ['mousedown', 'click', 'mousedown', 'click']) {
        document.elementFromPoint(at.clientX, at.clientY).dispatchEvent(new MouseEvent(type, at));
      }
      return document.querySelector('#search-overlay').classList.contains('active');
    }), 'a double tap opens the search and leaves it open');

    // Freeze a transition, catch the moving banner and reverse past the loop seam.
    await mobile.reload();
    await mobile.waitForSelector('.pub-card');
    await mobile.evaluate(() => {
      document.querySelectorAll('.dot')[1].click();
      const slide = document.querySelector('#carousel-wrapper').getAnimations()[0];
      slide.pause();
      slide.currentTime = 30;
    });
    await touch('Start', 85, 190);
    await touch('Move', 290, 190);
    await mobile.waitForSelector('.is-panning');
    await touch('End');
    assert.ok(await mobile.evaluate(() => {
      const slides = document.querySelectorAll('.carousel-slide');
      return slides[6].classList.contains('active') && slides[1].getBoundingClientRect().left >= innerWidth - 1 &&
        !slides[1].getAnimations().length;
    }), 'a reversed drag cannot flash the old destination');
    await mobile.waitForFunction(() => !document.querySelector('#carousel-wrapper').getAnimations().length);
    const item = await center(mobile.locator('#nav-research'));
    await touch('Start', item.x, item.y);
    await touch('Move', item.x + 1, item.y - 12);
    await touch('End');
    await mobile.waitForTimeout(200);
    assert.equal(mobile.url(), `${origin}/index.html`, 'short vertical scroll does not follow a link');

    await mobile.locator('.small-card').first().tap();
    const preview = mobile.locator('.paper-zoom-image-wrap');
    await preview.waitFor();
    await mobile.waitForFunction(() => !document.querySelector('.paper-zoom-dialog').getAnimations().length);
    const image = await center(preview);
    await touch('Start', image.x, image.y);
    await touch('Move', image.x, image.y + 54);
    await mobile.waitForFunction(y => {
      const box = document.querySelector('.paper-zoom-image-wrap').getBoundingClientRect();
      return Math.abs(box.y + box.height / 2 - y) < 1;
    }, image.y + 54);
    await touch('Cancel');
    await mobile.waitForFunction(() => !document.querySelector('.paper-zoom-dialog').getAnimations().length);
    assert.ok(Math.abs((await center(preview)).y - image.y) < 1, 'cancelled preview settles back in place');
    await touch('Start', image.x, image.y);
    await touch('Move', image.x, image.y + 168);
    await touch('End');
    await mobile.locator('.paper-zoom-modal.is-open').waitFor({ state: 'hidden' });
    assert.ok(await mobile.evaluate(() => document.activeElement.matches('.small-card')));

    await mobile.goto(`${origin}/research.html`);
    await mobile.waitForSelector('.pub-item');
    const row = mobile.locator('.pub-filters');
    const offset = await row.evaluate(el => { el.scrollLeft = 545; return el.scrollLeft; });
    assert.ok(offset > 0);
    await mobile.setViewportSize({ width: 390, height: 680 });
    await mobile.locator('.pub-search input').fill('MRI');
    await mobile.waitForURL(/q=MRI/);
    assert.equal(await row.evaluate(el => el.scrollLeft), offset, 'keyboard and search preserve horizontal position');

    // Turning the phone keeps the paper in the middle of the window on the screen.
    await mobile.goto(`${origin}/research.html`);
    await mobile.waitForSelector('.pub-item');
    for (const [width, height] of [[390, 844], [844, 390], [390, 844]]) {
      const index = await mobile.evaluate(() => [...document.querySelectorAll('.pub-item')].findIndex(item => item.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2))));
      await mobile.setViewportSize({ width, height });
      await mobile.waitForTimeout(400);
      if (index >= 0) assert.ok(await mobile.locator('.pub-item').nth(index).evaluate(item => {
        const box = item.getBoundingClientRect();
        return box.top < innerHeight && box.bottom > 60;
      }), `paper ${index + 1} is still there at ${width}px`);
      else await mobile.locator('.pub-item').nth(3).evaluate(item => item.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await mobile.waitForTimeout(300);
    }
    assert.deepEqual(errors, []);
    await phone.close();
    console.log('PASS: mobile touch handoff, scroll intent, preview pull, keyboard resize and turning');

    // A busy computer needs longer for the same movement. Repeat the check instead of waiting for a fixed time.
    const until = async (check, message) => {
      for (const end = Date.now() + 10_000; !await check(); await new Promise(resolve => setTimeout(resolve, 100))) {
        assert.ok(Date.now() < end, message);
      }
    };

    const checkBanner = async width => {
      const autoplayContext = await browser.newContext({ reducedMotion: 'no-preference', viewport: { width, height: 1000 } });
      await autoplayContext.route('**/*', route => new URL(route.request().url()).origin === origin
        ? route.continue() : route.fulfill({ status: 200, body: '' }));
      const autoplayPage = await autoplayContext.newPage();
      const start = new Date('2026-10-16T12:00:00Z');
      await autoplayPage.clock.install({ time: start });
      // The real clock runs on until here, so a busy computer needs a wide margin.
      await autoplayPage.clock.pauseAt(new Date(start.getTime() + 60_000));
      await autoplayPage.goto(`${origin}/index.html`);
      await autoplayPage.waitForSelector('.pub-card');
      await checkPager(autoplayPage);
      assert.equal(await autoplayPage.locator('.carousel-slide').count(), 7);
      assert.equal(await autoplayPage.locator('.paper-collage[data-paper-id]').count(), 6);
      const activeIndex = () => autoplayPage.evaluate(() => [...document.querySelectorAll('.carousel-slide')].findIndex(slide => slide.classList.contains('active')));
      assert.equal(await activeIndex(), 0);
      for (let next = 1; next <= 7; next++) {
        await autoplayPage.clock.runFor(8100);
        assert.equal(await activeIndex(), next % 7, `autoplay at ${width}px, transition ${next}`);
        // Slide animations run on the compositor's real timeline, separately
        // from the mocked JavaScript clock. Check the actual settled position.
        await new Promise(resolve => setTimeout(resolve, 750));
        await until(() => autoplayPage.evaluate(() => {
          const hero = document.querySelector('.hero-carousel').getBoundingClientRect();
          const active = document.querySelector('.carousel-slide.active').getBoundingClientRect();
          const title = document.querySelector('.carousel-slide.active h2').getBoundingClientRect();
          const art = document.querySelector('.carousel-slide.active .paper-collage, .carousel-slide.active .lab-intro-photo').getBoundingClientRect();
          const controls = document.querySelector('.carousel-indicators').getBoundingClientRect();
          return Math.abs(active.left - hero.left) < 1
            && title.left >= hero.left && title.right <= hero.right + 1
            && art.bottom < controls.top && title.bottom < controls.top;
        }), `paper must be visible at ${width}px, transition ${next}`);
        assert.ok((await autoplayPage.locator('.carousel-slide.active h2').textContent()).trim());
      }
      await autoplayPage.locator('.dot').nth(2).click();
      await autoplayPage.mouse.move(5, 995);
      await autoplayPage.clock.runFor(20_000);
      assert.equal(await activeIndex(), 2, 'the banner stays on the slide a visitor picked');
      console.log(`PASS: all six research slides visibly rotate and loop back to the introduction at ${width}px`);
      await autoplayContext.close();
    };

    const checkGallery = async width => {
      const context = await browser.newContext({ reducedMotion: 'no-preference', viewport: { width, height: 900 } });
      await context.route('**/*', route => new URL(route.request().url()).origin === origin
        ? route.continue() : route.fulfill({ status: 200, body: '' }));
      const gallery = await context.newPage();
      await gallery.goto(`${origin}/index.html`);
      await gallery.waitForSelector('.pub-card');
      await gallery.locator('.cards-scroll-wrapper').evaluate(view => view.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const speed = () => gallery.evaluate(async () => {
        const track = document.querySelector('.gallery-track'), start = performance.now(), left = track.getBoundingClientRect().left;
        await new Promise(resolve => setTimeout(resolve, 400));
        return (left - track.getBoundingClientRect().left) / (performance.now() - start) * 1000;
      });
      const row = () => gallery.evaluate(() => {
        const view = document.querySelector('.cards-scroll-wrapper').getBoundingClientRect();
        const boxes = [...document.querySelectorAll('.small-card')].map(card => card.getBoundingClientRect())
          .filter(box => box.right > view.left && box.left < view.right).sort((a, b) => a.left - b.left);
        let edge = view.left, gap = 0;
        for (const box of boxes) { gap = Math.max(gap, box.left - edge); edge = box.right; }
        return { gap: Math.max(gap, view.right - edge), aligned: boxes.some(box => Math.abs(box.left - view.left) < 1.5) };
      });
      await gallery.waitForTimeout(2200);
      await until(async () => Math.abs(await speed() - 30) < 6, `gallery drifts by itself at ${width}px`);
      // Skip ahead through more than one whole loop. Cards must close the row.
      for (let turn = 0; turn < 5; turn++) {
        await gallery.evaluate(() => {
          const [motion] = document.querySelector('.gallery-track').getAnimations();
          motion.currentTime = Number(motion.currentTime) + 30000;
        });
        await gallery.waitForTimeout(1050);
        await until(async () => (await row()).gap < 18, `no gap in the moving gallery at ${width}px`);
      }
      await gallery.locator('#gallery-next').click();
      await gallery.waitForTimeout(700);
      await until(async () => (await row()).aligned, 'the next arrow stops at the edge of a photo');
      await gallery.locator('#gallery-toggle').click();
      await gallery.waitForTimeout(3700);
      assert.equal(await speed(), 0, 'the pause button keeps the gallery still');
      await gallery.locator('#gallery-toggle').click();
      await gallery.waitForTimeout(1500);
      await until(async () => await speed() > 24, 'the play button starts it again');
      console.log(`PASS: the gallery drifts, loops without gaps, steps and pauses at ${width}px`);
      await context.close();
    };
    await Promise.all([1440, 390].flatMap(width => [checkBanner(width), checkGallery(width)]));
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
