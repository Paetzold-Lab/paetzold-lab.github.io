# Paetzold Lab Website

## Directory Structure

```
├── components/             # Reusable HTML components
│   ├── footer.html
│   ├── header.html
│   └── search-overlay.html
├── css/                    # Stylesheets by section
│   ├── contact.css         # Contact page
│   ├── joinus.css          # Join us page
│   ├── research.css        # Research page
│   ├── research_show.css   # Research showcase
│   └── style.css           # Main styles
├── data/
│   ├── publications.json          # Publication data
│   ├── publication_registry.json  # Other titles and entries left out
│   └── lab_members.json           # Members and topics for the pipeline
├── images/                 # Image assets
│   ├── collaborators/      # Partner logos
│   ├── logo/               # Lab logos
│   ├── portrait/           # Team photos
│   ├── publications/       # Publication thumbnails
│   └── team/               # Team photos
├── js/                     # JavaScript files
│   ├── site-utils.js       # Shared helpers; must load first on every page
│   ├── components.js       # Component loader
│   ├── featured-publications.js  # Homepage hero + featured cards
│   ├── main.js             # Header, search, carousel, gallery, contact form
│   └── publications.js     # Research page list (ES module)
├── scripts/                # Publication pipeline, photo copies, site check
├── tests/                  # Python, Node.js and browser tests
└── *.html                  # Main pages
```


## Setup

1. Ensure the `components` directory exists with all component files
2. Main pages reference components via placeholder elements:
   ```html
   <div id="header-placeholder"></div>
   <div id="search-overlay-placeholder"></div>
   <!-- Page content -->
   <div id="footer-placeholder"></div>
   ```
3. Publications are loaded from `data/publications.json`
4. Scripts load in order: `site-utils.js` → `components.js` → `main.js` → page script.
   `site-utils.js` owns `SITE_VERSION`, path/version helpers, and the shared
   publication helpers (`loadPublicationData`, `publicationImage`, `categoryLabel`, ...).

### Cache busting

Static assets are referenced as `?v=<token>`. When shipping CSS/JS changes, bump
`SITE_VERSION` in `js/site-utils.js` and the matching `?v=` token in every HTML page
(they must stay in sync).

## Development

### Local preview and checks

Serve the repository root over HTTP so shared components and publication data load:

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

Open `http://127.0.0.1:8000/` in Chrome. Safari requests every file over HTTPS because of the pages' security policy and shows them without styles. Before publishing, run these dependency-free checks
(Node.js 18+ and Python 3):

```bash
node --test scripts/site-regression.test.cjs
python3 scripts/check-site.py
```

The regression tests mock network requests; they never send contact messages.
Also check the homepage, research filters, search, and profile pages at mobile and
desktop widths. The contact form only confirms receipt after an acknowledged JSON
response from the Apps Script endpoint; failures retain the entered message.

### Adding Pages

Create new HTML files based on existing templates, including component placeholders and necessary CSS/JS references.

### Publication Management

`data/publications.json` holds every paper the site shows. The pipeline that maintains
it needs Python 3.10+:

```bash
python3 -m pip install -r scripts/requirements.txt
```

To look for new papers and update the citation counts:

```bash
# 1. Read the members' Google Scholar profiles. Writes data/publications.preview.json
#    and a report, data/publications.audit.json. The site's data stays as it is.
python3 scripts/research_pipeline.py --collect-scholar --normalize --verify-openalex --representative --enrich --download-pdfs --fallback-thumbnails --audit

# 2. When the preview is right, run the same command with --write to publish it.
```

Add `--member "Name"` to read one profile, and `--limit 10` to enrich only the first ten
papers. `--llm` drafts summaries and tags with an OpenAI-compatible model
(`OPENAI_API_KEY`). All options: `python3 scripts/research_pipeline.py --help`.

**Checked and new records.** Records with `"curated": true` were checked against the
publisher, arXiv or the proceedings, and a refresh only updates their citations. New
papers arrive without that mark. Check the title, authors, venue, year and links,
correct them in `data/publications.json`, and add `"curated": true`.

**Duplicates and other people's papers.** `data/publication_registry.json` lists the
other titles under which Google Scholar has a paper (`same_paper`) and entries that must
not return (`left_out`), such as papers by someone with the same name. Write the titles
as Google Scholar prints them. A preview already saves the pictures of new papers, so
when you add a title to either list, delete its picture. If a second record of a paper
is already in `data/publications.json`, delete it there as well.

**Members, topics and the homepage.** `data/lab_members.json` holds the members with
their `scholar_id`, and the topics. A new member's name also goes into `LAB_MEMBERS` in
`js/publications.js` and, with their first paper, into the people buttons in
`research.html`. If a member has `only_with`, a refresh leaves out their new papers
without that co-author, unless another member is an author too. The featured papers and their order are set by
`PROMOTION_OVERRIDES` in `scripts/research_pipeline.py`. After a change there, run that
script with `--representative --write`.

**Pictures.** Each paper has one 960×640 WebP in `images/publications/thumbnails/`, named
after its record. `thumbnail_source` says where it comes from: `figure` was chosen by
hand, `auto-figure` was chosen by the pipeline, and `card` is a drawn pattern for papers
without a figure. To replace a picture, save the new file under the same name and set
`thumbnail_source` to `figure`. The pipeline then leaves it alone. The larger pictures in
the homepage banner are listed in `HERO_IMAGE_SETS` in `js/featured-publications.js`.

The date on the research page changes only when Scholar returns records. Files are written
to a temporary file first and then replaced in one step. PDFs and previews stay out of Git.

### Photos

The pages offer smaller WebP copies of the large photos. After adding or replacing a
photo, run:

```bash
python3 scripts/resize_images.py
```

### Paper demos

A publication can link to a live demo through `demo_url` on its record in
`data/publications.json`. The homepage banner shows it as a "Live demo" button, the
research list as a "Demo" link.

## Deployment

Served by GitHub Pages from `main` at https://paetzold-lab.github.io/.
Push to `main` and Pages rebuilds; `web/index.html` keeps the legacy `/web/` URL redirecting to the root.

### Contact backend

`scripts/contact-form.gs` is the source for the separately deployed Google Apps
Script endpoint. Changing this repo does **not** update that deployment. Copy the
script into its existing Apps Script project and deploy a new version of the
**existing deployment**, following the setup comment at the top of the file.

Responses go into the `Responses` tab, which is created if absent; other tabs are
left untouched. Visitor input is stored as text, writes use a script lock, and
notification failures leave the saved submission intact. Notifications have a
persistent hourly budget of 25 recipients, including CC, and respect MailApp's
remaining daily recipient quota. The sheet retains submissions when mail is capped.

The static form sends a `text/plain` JSON POST with `mode: "cors"` to avoid a
preflight. It confirms receipt only after reading a positive `{ "ok": true }`
response; network errors and rejected responses preserve the entered message.
Keep both Google script hosts in the CSP's `connect-src` directive. A live
end-to-end delivery check also requires verifying the saved row and notification
in the owner's account.

## Checks

With Python dependencies installed and Node.js 22+ available:

```bash
node --test scripts/site-regression.test.cjs tests/*.test.cjs
python3 scripts/check-site.py
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py' -v
```

These checks run offline with mocked backend services. They cover contact
validation, spreadsheet formula injection, email budgets, concurrent/failed file
writes, interrupted PDF downloads, asset links, metadata, and publication data.

For real-browser checks on the cluster, install the isolated tools under the
exported `$TMPDIR` and remove them afterward:

```bash
check_dir=$(mktemp -d "$TMPDIR/lab-web-check.XXXXXX")
npm_config_cache="$check_dir/npm-cache" npm install --prefix "$check_dir/tools" --no-audit --no-fund playwright@1.64.1
export PLAYWRIGHT_BROWSERS_PATH="$check_dir/browsers"
"$check_dir/tools/node_modules/.bin/playwright" install chromium
NODE_PATH="$check_dir/tools/node_modules" node tests/browser-smoke.cjs
rm -rf -- "$check_dir"
unset PLAYWRIGHT_BROWSERS_PATH
```

The browser check serves the repo on loopback, checks all pages at desktop and
mobile widths, and tests search, dialogs, publication controls, failure handling,
and contact submission. Autoplay checks separately verify all six research slides
and the lab introduction complete a full cycle at desktop and mobile widths.
External requests are intercepted, so no test email is sent. `.github/workflows/checks.yml` runs these checks on pushes and pull requests;
it does not deploy the site or refresh publication data.

## Credits

- Matt Li

Backend maintenance preserves the existing frontend. See `AGENTS.md` for the
required scope and homepage carousel regression checks.
