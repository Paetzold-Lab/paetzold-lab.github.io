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
│   ├── glass.js            # Glass surfaces and the marker in the menu
│   ├── main.js             # Header, search, carousel, gallery, contact form
│   ├── motion.js           # Page changes and the lines in the banner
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
4. Scripts load in order: `site-utils.js` → `glass.js` → `components.js` → `main.js` → page script → `motion.js`.
   `site-utils.js` owns `SITE_VERSION`, path/version helpers, and the shared
   publication helpers (`loadPublicationData`, `publicationImage`, `categoryLabel`, ...).

### Cache busting

Static assets are referenced as `?v=<token>`. When shipping CSS/JS changes, bump
`SITE_VERSION` in `js/site-utils.js` and the matching `?v=` token in every HTML page
(they must stay in sync). This changes all of them, here to `20270101a`:

```bash
perl -pi -e 's/\b20\d{6}[a-z]\b/20270101a/g' js/site-utils.js *.html team_members_subpage/*.html
```

## Development

### Local preview and checks

Serve the repository root over HTTP so shared components and publication data load:

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

Open `http://127.0.0.1:8000/` in Chrome. Safari requests every file over HTTPS because of the pages' security policy and shows them without styles.

Before you push to `main`, run the commands under [Checks](#checks). GitHub Pages publishes
every push, also when a check fails. Also look at the homepage, research filters, search,
and profile pages at mobile and desktop widths.

### Adding or removing a page

Copy the page that is most similar. In the head, change the title, the description, the
address in `canonical` and `og:url`, and the same texts and the picture in the `og:` and
`twitter:` lines. Then add the page to `SEARCH_PAGES` in `js/main.js`, so that the site
search finds it, and to `sitemap.xml`. When a page goes, remove it from both.

The menu, the contact form and the collaborators are written into several pages. The
checks fail when these copies differ.

### Members

A member's name or page is in these places. Take someone who is already there as a pattern:

| Place | What it does |
|---|---|
| `team_members_subpage/<Name>.html` | The profile. It is a new page, see above |
| `images/portrait/<Name>.jpg` | The photo, square and 900 pixels wide, see [Photos](#photos) |
| `team.html` | The card that leads to the profile |
| `data/lab_members.json` | Name, role, `scholar_id`, and `aliases` for other ways in which papers print the name. `min_year` and `exclude_title_patterns` keep out earlier papers and papers on other subjects |
| `LAB_MEMBERS` in `js/publications.js` | The links with `?member=`. If papers print another first name, add it to `LAB_FIRST_NAMES` in the same file |
| `research.html` | The button above the list, from the first paper on |

**Someone leaves.** The profile can stay. To remove the person, delete the same entries,
the page and the photos, and run the pipeline with `--normalize --write`. Their papers stay
in the list. The command names those that no longer have a member among the authors:
delete the ones that the site should not show, with their pictures.

### Publication Management

`data/publications.json` holds every paper the site shows. The pipeline that maintains
it needs Python 3.11+:

```bash
python3 -m pip install -r scripts/requirements.txt
```

To look for new papers and update the citation counts:

```bash
# 1. Read the members' Google Scholar profiles. Writes data/publications.preview.json
#    and a report, data/publications.audit.json. The site's data stays as it is.
python3 scripts/research_pipeline.py --collect-scholar --normalize --verify-openalex --representative --enrich --download-pdfs --fallback-thumbnails --audit

# 2. Correct the preview if necessary, then publish it. Add "curated": true to each paper you
#    corrected, otherwise its topics are chosen from keywords again. Running step 1 again with
#    --write would read Google Scholar a second time and drop your corrections.
python3 scripts/research_pipeline.py --input data/publications.preview.json --normalize --write
```

A warning that a profile was not read to its end means that Google Scholar refused. The
date on the page then stays as it is. Try again some hours later.

Add `--member "Name"` to read one profile, and `--limit 10` to enrich only the first ten
papers. `--llm` drafts summaries and tags with an OpenAI-compatible model
(`OPENAI_API_KEY`). All options: `python3 scripts/research_pipeline.py --help`.

**Checked and new records.** Records with `"curated": true` were checked against the
publisher, arXiv or the proceedings, and a refresh only updates their citations. New
papers arrive without that mark. Check the title, authors, venue, year and links,
correct them in `data/publications.json`, write a `summary`, and add `"curated": true`.
If a paper is on arXiv but its links lead elsewhere, add its number as
`"arxiv": "2003.07311"`, so that a search for the number finds it.

**A paper that Google Scholar does not have yet.** Add a record with `title`, `authors`,
`year`, `venue` and `url` (and `pdf_link`, if there is one) to `data/publications.json`.
This command gives it an id, members, topics and a picture and leaves all other papers alone:

```bash
python3 scripts/research_pipeline.py --normalize --verify-openalex --enrich --download-pdfs --fallback-thumbnails --write
```

**A corrected title.** Change it in `data/publications.json`, and never change the `id`. If
the id begins with `pub`, also add the title that Google Scholar prints to `same_paper`,
see below. Otherwise the next refresh may add the paper a second time. It warns when a new
title is almost the same as a known one.

**Duplicates and other people's papers.** `data/publication_registry.json` lists the
other titles under which Google Scholar has a paper (`same_paper`) and entries that must
not return (`left_out`), such as papers by someone with the same name. To hide a paper,
add its title there, and delete its record and its picture. Write the titles
as Google Scholar prints them. A preview already saves the pictures of new papers, so
when you add a title to either list, delete its picture. If a second record of a paper
is already in `data/publications.json`, delete it there as well.

**Topics and the homepage.** `data/lab_members.json` holds the members with their
`scholar_id`, and the topics. The buttons for the topics are in `research.html`. If a
member has `only_with`, their papers without that co-author are left out, also those added
by hand, unless another member is an author too. The featured papers and their order are set by
`FEATURED` in `scripts/research_pipeline.py`. After a change there, run that script with
`--representative --write`.

The six papers of the banner are chosen in `js/featured-publications.js`: their ids in
`HERO_PUBLICATION_IDS`, the text in `HERO_TEASERS` and the pictures in `HERO_IMAGE_SETS`.

**Pictures.** Each paper has one 960×640 WebP in `images/publications/thumbnails/`, named
after its record. `thumbnail_source` says where it comes from: `figure` was chosen by
hand, `auto-figure` was chosen by the pipeline, and `card` is a drawn pattern for papers
without a figure. To replace a picture, save the figure as a file and let this command
bring it into the right shape. Then set `thumbnail_source` to `figure`, and the pipeline
leaves it alone:

```bash
python3 scripts/paper_figures.py figure.png images/publications/thumbnails/ID.webp
```

The date on the research page changes only when every profile was read to its end, so not
after `--member`. Files are written to a temporary file first and then replaced in one step.
PDFs and previews stay out of Git.

### Photos

The pages offer smaller WebP copies of the large photos. After adding or replacing a
photo, run:

```bash
python3 scripts/resize_images.py
```

If the new photo has another size, also change its `width` and `height` in the pages that
show it, and its width in their `srcset`. Otherwise the page jumps while the photo loads.

### Paper demos

A publication can link to a live demo through `demo_url` on its record in
`data/publications.json`. The homepage banner shows it as a "Live demo" button, the
research list as a "Demo" link.

### Code, data and citations

`code_url` and `data_url` on a record add the buttons "Code" and "Data" in the research
list, and the paper then appears under the filter "Code & data". Use the paper's own
repository or data set, not one that it only uses. The BibTeX behind "Cite" is made from
the record itself, so a correct record gives a correct citation.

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

With the Python packages installed (`python3 -m pip install -r scripts/requirements.txt`)
and Node.js 22 or newer:

```bash
node --test scripts/site-regression.test.cjs tests/*.test.cjs
python3 scripts/check-site.py
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py' -v
```

These checks run offline with mocked backend services. They cover contact
validation, spreadsheet formula injection, email budgets, concurrent/failed file
writes, interrupted PDF downloads, asset links, metadata, and publication data. They also
name the places that a new member, page or paper is still missing in (`tests/test_upkeep.py`).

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
