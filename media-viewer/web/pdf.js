// The PDF page: Mozilla's PDF.js draws the pages, this adds the controls.
import * as pdfjs from './vendor/pdfjs/build/pdf.min.mjs';
import { ask, byId, hideNotice, openInApp, openLink, readFile, recall, remember, showProblem } from './common.js';

// pdf_viewer.mjs reads the library from here.
globalThis.pdfjsLib = pdfjs;
const { EventBus, PDFFindController, PDFLinkService, PDFViewer } = await import('./vendor/pdfjs/web/pdf_viewer.mjs');

const PDFJS = new URL('vendor/pdfjs/', location.href).href;
pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS}build/pdf.worker.min.mjs`;
const FIND_DELAY_MS = 250;
const NOT_FOUND = 1;

const events = new EventBus();
const links = new PDFLinkService({ eventBus: events });
const finder = new PDFFindController({ eventBus: events, linkService: links });
const viewer = new PDFViewer({
  container: byId('scroller'),
  viewer: byId('viewer'),
  eventBus: events,
  linkService: links,
  findController: finder,
});
links.setViewer(viewer);

function askPassword(answer, reason) {
  const isWrong = reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD;
  hideNotice();
  byId('unlock-text').textContent = isWrong ? 'Wrong password. Try again:' : 'This PDF has a password:';
  byId('unlock').hidden = false;
  byId('password').value = '';
  byId('password').focus();
  byId('unlock').onsubmit = (event) => {
    event.preventDefault();
    byId('unlock').hidden = true;
    answer(byId('password').value);
  };
}

/** PDF.js asks for the parts it needs: a long PDF shows before it's all read. */
class FileParts extends pdfjs.PDFDataRangeTransport {
  requestDataRange(start, end) {
    readFile(start, end).then(async (parts) => this.onDataRange(start, new Uint8Array(await new Blob(parts).arrayBuffer())), showError);
  }
}

function openPdf(info) {
  const loading = pdfjs.getDocument({
    range: new FileParts(info.size, null),
    // Only what's shown: a large PDF stays out of memory.
    disableAutoFetch: true,
    disableStream: true,
    cMapUrl: `${PDFJS}cmaps/`,
    standardFontDataUrl: `${PDFJS}standard_fonts/`,
    wasmUrl: `${PDFJS}wasm/`,
    iccUrl: `${PDFJS}iccs/`,
  });
  loading.onPassword = askPassword;
  return loading.promise;
}

function showError(error) {
  showProblem(`This PDF can't be shown: ${error.message}`);
}

function find(text, goBack = false, again = false) {
  events.dispatch('find', { source: window, type: again ? 'again' : '', query: text, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: goBack });
  if (!text) byId('found').textContent = '';
}

function outlineList(items) {
  const list = document.createElement('ul');
  for (const item of items) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = item.title;
    button.onclick = () => (item.dest ? links.goToDestination(item.dest) : item.url && openLink(item.url));
    row.append(button);
    if (item.items.length) row.append(outlineList(item.items));
    list.append(row);
  }
  return list;
}

function listen(info) {
  const clicks = {
    previous: () => viewer.previousPage(),
    next: () => viewer.nextPage(),
    'zoom-in': () => viewer.increaseScale(),
    'zoom-out': () => viewer.decreaseScale(),
    fit: () => (viewer.currentScaleValue = 'page-width'),
    rotate: () => (viewer.pagesRotation = (viewer.pagesRotation + 90) % 360),
    open: openInApp,
    night: () => byId('night').setAttribute('aria-pressed', byId('viewer').classList.toggle('night')),
    'outline-toggle': () => {
      byId('outline').hidden = !byId('outline').hidden;
      byId('outline-toggle').setAttribute('aria-pressed', !byId('outline').hidden);
    },
  };
  for (const [id, action] of Object.entries(clicks)) byId(id).addEventListener('click', action);

  byId('page').addEventListener('change', (event) => {
    const page = Math.min(Math.max(1, Math.trunc(Number(event.target.value)) || 1), viewer.pagesCount);
    viewer.currentPageNumber = page;
    event.target.value = page;
  });

  let waiting;
  byId('find').addEventListener('input', (event) => {
    clearTimeout(waiting);
    waiting = setTimeout(() => find(event.target.value), FIND_DELAY_MS);
  });
  byId('find').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') find(event.target.value, event.shiftKey, true);
    if (event.key === 'Escape') {
      event.target.value = '';
      find('');
      byId('scroller').focus();
    }
  });

  const keys = { '/': () => byId('find').focus(), '+': clicks['zoom-in'], '=': clicks['zoom-in'], '-': clicks['zoom-out'], 0: clicks.fit, r: clicks.rotate, d: clicks.night, o: () => byId('outline-toggle').click() };
  document.addEventListener('keydown', (event) => {
    if (event.target.tagName === 'INPUT' || event.metaKey || event.ctrlKey || event.altKey || !keys[event.key]) return;
    event.preventDefault();
    keys[event.key]();
  });

  // The outline opened, or the tab got another width: fit again.
  new ResizeObserver(() => {
    if (viewer.currentScaleValue === 'page-width') viewer.currentScaleValue = 'page-width';
  }).observe(byId('reader'));

  // A page can't leave for a website: Chad opens the link.
  byId('viewer').addEventListener('click', (event) => {
    const link = event.target.closest('a[href]');
    if (!link || link.href.startsWith(location.origin) || link.getAttribute('href').startsWith('#')) return;
    event.preventDefault();
    openLink(link.href);
  }, true);

  events.on('pagechanging', ({ pageNumber }) => {
    byId('page').value = pageNumber;
    remember('page', info.path, pageNumber);
  });
  events.on('scalechanging', ({ scale }) => (byId('zoom').textContent = `${Math.round(scale * 100)}%`));
  const showMatches = ({ matchesCount, state }) => {
    byId('found').textContent = state === NOT_FOUND ? 'Not found' : matchesCount.total ? `${matchesCount.current} of ${matchesCount.total}` : '';
  };
  events.on('updatefindmatchescount', showMatches);
  events.on('updatefindcontrolstate', showMatches);
}

async function start() {
  byId('notice-open').addEventListener('click', openInApp);
  const info = await ask('info');
  const pdf = await openPdf(info);
  listen(info);
  events.on('pagesinit', () => {
    viewer.currentScaleValue = 'page-width';
    viewer.currentPageNumber = Math.min(recall('page', info.path) || 1, pdf.numPages);
  });
  hideNotice();
  byId('controls').hidden = false;
  byId('pages').textContent = pdf.numPages;
  viewer.setDocument(pdf);
  links.setDocument(pdf);
  byId('scroller').focus();
  const outline = await pdf.getOutline();
  if (outline?.length) {
    byId('outline').append(outlineList(outline));
    byId('outline-toggle').hidden = false;
  }
}

start().catch(showError);
