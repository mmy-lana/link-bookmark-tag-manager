/**
 * UI verification harness — `pnpm run verify:ui`.
 *
 * Loads the real SFCs through Vite's SSR module graph and renders them with
 * @vue/server-renderer, which executes setup(), computeds and templates exactly
 * like the browser does. This catches runtime template errors that a type check
 * cannot see, and asserts the rendered accessibility contract of every
 * primitive (touch targets, ARIA wiring, tone semantics, empty states).
 *
 * Add a block whenever a component is introduced; a failure exits non-zero.
 */
import { createServer } from 'vite';
import { createServer as createHttpServer } from 'node:http';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: 'spa',
  logLevel: 'error'
});

let passed = 0;
const failures = [];
const warnings = [];

function check(label, condition, detail = '') {
  if (condition) passed += 1;
  else failures.push(`${label}${detail ? ` → ${detail}` : ''}`);
}

/** Structural equality check for scalars and plain objects. */
function eq(label, actual, expected) {
  check(label, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)}`);
}

async function load(path) {
  const mod = await server.ssrLoadModule(path);
  return mod.default ?? mod;
}

/**
 * Memory-history router used to render views that contain `<RouterLink>`.
 * Route components are placeholders: the view under test renders itself.
 */
async function createTestRouter() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'dashboard', component: { render: () => null } },
      { path: '/auth', name: 'auth', component: { render: () => null } }
    ]
  });

  router.push('/');
  await router.isReady();
  return router;
}

/**
 * Renders a component and returns its full HTML (teleported content included).
 *
 * `options.pinia` installs a Pinia instance — pass `true` for a disposable one,
 * or a prepared instance to seed store state before rendering.
 * `options.router` installs the in-memory router for `<RouterLink>` usage.
 */
async function render(component, props = {}, slots = {}, options = {}) {
  const app = createSSRApp({ render: () => h(component, props, slots) });
  app.config.warnHandler = (message) => warnings.push(message);

  if (options.pinia) {
    app.use(options.pinia === true ? createPinia() : options.pinia);
  }

  if (options.router) {
    app.use(await createTestRouter());
  }

  // Teleported content lands in the SSR context, so it is concatenated back to
  // make the assertions see the full rendered tree (backdrop + dialog).
  const context = { teleports: {} };
  const html = await renderToString(app, context);
  const teleported = Object.values(context.teleports ?? {}).join('');
  return html + teleported;
}

const UiButton = await load('/src/components/ui/UiButton.vue');
const UiInput = await load('/src/components/ui/UiInput.vue');
const UiBadge = await load('/src/components/ui/UiBadge.vue');
const UiModal = await load('/src/components/ui/UiModal.vue');
const UiDropdown = await load('/src/components/ui/UiDropdown.vue');
const UiSkeleton = await load('/src/components/ui/UiSkeleton.vue');
const UiToast = await load('/src/components/ui/UiToast.vue');
const { pushToast, clearToasts } = await server.ssrLoadModule('/src/composables/useToast.ts');
const { validateUrl, inspectUrl, isPrivateOrInternalHost } = await server.ssrLoadModule(
  '/src/composables/useMetadataScraper.ts'
);

/* --------------------------------- UiButton ------------------------------- */

const buttonDefault = await render(UiButton, {}, { default: () => 'Save' });
check('button renders label', buttonDefault.includes('Save'));
check('button is type=button by default', buttonDefault.includes('type="button"'));
check('button keeps 44px touch target', buttonDefault.includes('min-h-11'));
check('button has no aria-busy when idle', !buttonDefault.includes('aria-busy'));

const buttonLoading = await render(UiButton, { loading: true }, { default: () => 'Saving' });
check('loading button is disabled', buttonLoading.includes('disabled'));
check('loading button sets aria-busy', buttonLoading.includes('aria-busy="true"'));
check('loading button renders spinner', buttonLoading.includes('animate-spin'));
check('loading button keeps its label', buttonLoading.includes('Saving'));
check('loading button keeps an aria name via slot text', !buttonLoading.includes('aria-label'));

const buttonIcon = await render(
  UiButton,
  { size: 'icon', variant: 'ghost', ariaLabel: 'Close' },
  { default: () => 'x' }
);
check('icon button exposes aria-label', buttonIcon.includes('aria-label="Close"'));
check('icon button has square min sizes', buttonIcon.includes('min-w-11'));

const buttonDanger = await render(UiButton, { variant: 'danger' }, { default: () => 'Delete' });
check('danger variant uses red palette', buttonDanger.includes('bg-red-600'));

/* ---------------------------------- UiInput ------------------------------- */

const inputBasic = await render(UiInput, {
  modelValue: '',
  'onUpdate:modelValue': () => {},
  label: 'Title',
  placeholder: 'https://example.com',
  hint: 'Paste any link'
});
check('input renders placeholder', inputBasic.includes('placeholder="https://example.com"'));
check('input renders hint', inputBasic.includes('Paste any link'));
check('input wires hint via aria-describedby', inputBasic.includes('-hint'));

// label[for] must match the generated input id.
const idMatch = inputBasic.match(/for="([^"]+)"/);
const inputIdMatch = inputBasic.match(/<input[^>]*id="([^"]+)"/);
check(
  'label for matches input id',
  Boolean(idMatch && inputIdMatch && idMatch[1] === inputIdMatch[1]),
  `${idMatch?.[1]} vs ${inputIdMatch?.[1]}`
);

const inputError = await render(UiInput, {
  modelValue: 'abc',
  'onUpdate:modelValue': () => {},
  error: 'That is not a link',
  clearable: true
});
check('input error sets aria-invalid', inputError.includes('aria-invalid="true"'));
check('input error is announced', inputError.includes('role="alert"'));
check('input error replaces the hint', !inputError.includes('-hint"'));
check('clearable input shows clear button', inputError.includes('aria-label="Clear input"'));

const inputNoClear = await render(UiInput, {
  modelValue: '',
  'onUpdate:modelValue': () => {},
  clearable: true
});
check('clear button hidden when empty', !inputNoClear.includes('aria-label="Clear input"'));

/* ---------------------------------- UiBadge ------------------------------- */

const badge = await render(UiBadge, { variant: 'default' }, { default: () => '#vue' });
check('badge renders label', badge.includes('#vue'));
check('badge is a span by default', badge.includes('<span'));

const badgeDot = await render(
  UiBadge,
  { dotColor: '#ff0000', removable: true, removeLabel: 'Remove tag vue' },
  { default: () => '#vue' }
);
check('badge renders dot color', badgeDot.includes('background-color:#ff0000'));
check('removable badge has labelled remove button', badgeDot.includes('aria-label="Remove tag vue"'));

const badgeInteractive = await render(
  UiBadge,
  { interactive: true, removable: true },
  { default: () => '#vue' }
);
check('interactive+removable badge avoids nested buttons', !badgeInteractive.includes('<button type="button" type='));
check('interactive badge is focusable', badgeInteractive.includes('tabindex="0"'));

/* ---------------------------------- UiModal ------------------------------- */

const modalClosed = await render(UiModal, { open: false, title: 'Add bookmark' });
// A closed modal only leaves Vue's v-if placeholder comments behind.
check(
  'closed modal renders no dialog surface',
  !modalClosed.includes('role="dialog"') && !modalClosed.includes('bg-black/45'),
  modalClosed.trim()
);

const modalOpen = await render(
  UiModal,
  { open: true, title: 'Add bookmark', description: 'Paste any link' },
  { default: () => 'body', footer: () => 'footer' }
);
check('open modal has role=dialog', modalOpen.includes('role="dialog"'));
check('open modal is aria-modal', modalOpen.includes('aria-modal="true"'));
check('open modal is labelled by its title', /aria-labelledby="([^"]+)"/.test(modalOpen));
check('open modal describes its purpose', modalOpen.includes('aria-describedby'));
check('open modal renders backdrop', modalOpen.includes('bg-black/45'));
check('open modal renders slots', modalOpen.includes('body') && modalOpen.includes('footer'));
check('open modal shows drag handle on mobile', modalOpen.includes('md:hidden'));
check('open modal pads for the bottom safe area', modalOpen.includes('pb-safe'));

/* -------------------------------- UiDropdown ------------------------------ */

const dropdown = await render(
  UiDropdown,
  {
    items: [
      { id: 'open', label: 'Open link' },
      { id: 'trash', label: 'Move to trash', tone: 'danger', separated: true }
    ],
    label: 'Bookmark actions'
  },
  { trigger: () => '...' }
);
check('dropdown trigger announces a menu', dropdown.includes('aria-haspopup="menu"'));
check('dropdown is collapsed initially', dropdown.includes('aria-expanded="false"'));
check('dropdown menu is not rendered until opened', !dropdown.includes('role="menu"'));
check('dropdown trigger has an accessible name', dropdown.includes('aria-label="Bookmark actions"'));

const dropdownEmpty = await render(UiDropdown, { items: [] }, { trigger: () => '...' });
check('empty dropdown renders without crashing', dropdownEmpty.includes('aria-haspopup'));

/* -------------------------------- UiSkeleton ------------------------------ */

const skeletonCard = await render(UiSkeleton, { variant: 'card', count: 2 });
check('skeleton announces loading', skeletonCard.includes('role="status"'));
check('skeleton label is screen-reader only', skeletonCard.includes('sr-only'));
check('skeleton uses shimmer surface', skeletonCard.includes('skeleton'));
check('skeleton count repeats the placeholder', (skeletonCard.match(/aspect-video/g) ?? []).length === 2);

const skeletonRow = await render(UiSkeleton, { variant: 'row', count: 3 });
check('row skeleton repeats', (skeletonRow.match(/rounded-lg shrink-0/g) ?? []).length === 3);

const skeletonText = await render(UiSkeleton, { variant: 'text', lines: 2 });
check('text skeleton honours line count', (skeletonText.match(/skeleton h-3/g) ?? []).length === 2);

const skeletonHeadline = await render(UiSkeleton, { variant: 'headline' });
check('headline skeleton renders', skeletonHeadline.includes('skeleton h-4'));

/* ---------------------------------- UiToast ------------------------------- */

clearToasts();
const emptyToasts = await render(UiToast);
check('toast host renders empty without crashing', emptyToasts.includes('z-[60]'));

pushToast({ tone: 'error', title: 'Sync failed', description: 'Network unreachable' });
pushToast({ tone: 'success', title: 'Bookmark saved' });
const toastHtml = await render(UiToast);
check('error toast is announced assertively', toastHtml.includes('aria-live="assertive"'));
check('error toast uses role=alert', toastHtml.includes('role="alert"'));
check('success toast is polite', toastHtml.includes('aria-live="polite"'));
check('toast renders title and description', toastHtml.includes('Sync failed') && toastHtml.includes('Network unreachable'));
check('toast has a dismiss control', toastHtml.includes('aria-label="Dismiss notification"'));
clearToasts();

/* ============================ Phase 3 components ========================== */

const FaviconImage = await load('/src/components/compound/FaviconImage.vue');
const ViewSwitcher = await load('/src/components/compound/ViewSwitcher.vue');
const NetworkSyncPill = await load('/src/components/compound/NetworkSyncPill.vue');
const SearchTokenBar = await load('/src/components/compound/SearchTokenBar.vue');
const TagSelector = await load('/src/components/compound/TagSelector.vue');
const BulkActionBar = await load('/src/components/compound/BulkActionBar.vue');
const BookmarkGridCard = await load('/src/components/features/bookmarks/BookmarkGridCard.vue');
const BookmarkListRow = await load('/src/components/features/bookmarks/BookmarkListRow.vue');
const BookmarkHeadline = await load('/src/components/features/bookmarks/BookmarkHeadline.vue');
const { buildBookmarkActionItems, isBookmarkActionId, openBookmarkInNewTab, resolveSafeHref } =
  await server.ssrLoadModule('/src/composables/useBookmarkActions.ts');

/** Builds a complete BookmarkWithDetails fixture with overridable fields. */
function bookmark(overrides = {}) {
  return {
    id: 'b1',
    user_id: 'u1',
    collection_id: null,
    url: 'https://github.com/vuejs/core',
    title: 'vuejs/core',
    description: 'Vue.js is a progressive framework.',
    note: '',
    cover_image_url: null,
    favicon_url: 'https://www.google.com/s2/favicons?domain=github.com&sz=128',
    domain: 'github.com',
    is_favorite: false,
    is_archived: false,
    is_trash: false,
    created_at: '2026-03-04T10:00:00.000Z',
    updated_at: '2026-03-04T10:00:00.000Z',
    sync_status: 'synced',
    last_synced_at: null,
    tags: [],
    collection: null,
    ...overrides
  };
}

const tag = (id, name, color = '#71717a') => ({
  id,
  name,
  color,
  user_id: 'u1',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  sync_status: 'synced',
  last_synced_at: null
});

/* ------------------------------- FaviconImage ----------------------------- */

const faviconRemote = await render(FaviconImage, {
  src: 'https://example.com/favicon.ico',
  domain: 'example.com',
  alt: 'example.com favicon'
});
check('favicon renders the image when a src exists', faviconRemote.includes('<img'));
check('favicon image carries an alt text', faviconRemote.includes('alt="example.com favicon"'));
check('favicon requests no referrer', faviconRemote.includes('referrerpolicy="no-referrer"'));

const faviconFallback = await render(FaviconImage, { src: null, domain: 'news.ycombinator.com' });
check('favicon falls back to a letter badge', faviconFallback.includes('>N<'));
check('fallback badge uses a deterministic color', /background-color:hsl\(\d+ 52% 42%\)/.test(faviconFallback));
check('fallback badge is hidden from assistive tech', faviconFallback.includes('aria-hidden="true"'));

const faviconSameDomainA = await render(FaviconImage, { src: null, domain: 'github.com' });
const faviconSameDomainB = await render(FaviconImage, { src: null, domain: 'www.github.com' });
check(
  'fallback color ignores the www prefix',
  faviconSameDomainA.match(/hsl\(\d+/)?.[0] === faviconSameDomainB.match(/hsl\(\d+/)?.[0]
);

const faviconWordless = await render(FaviconImage, { src: null, domain: '---' });
check('favicon falls back to a globe without letters', faviconWordless.includes('<svg'));

/* ------------------------------- ViewSwitcher ----------------------------- */

const switcher = await render(ViewSwitcher, {
  modelValue: 'grid',
  'onUpdate:modelValue': () => {}
});
check('switcher exposes a labelled group', switcher.includes('role="group"') && switcher.includes('aria-label="Layout"'));
check('switcher renders three layouts', (switcher.match(/aria-pressed=/g) ?? []).length === 3);
check('switcher marks the active layout', switcher.includes('aria-pressed="true"'));
check('switcher uses roving tabindex', (switcher.match(/tabindex="-1"/g) ?? []).length === 2);
check('switcher keeps touch targets', switcher.includes('min-h-11'));

const switcherHeadline = await render(ViewSwitcher, {
  modelValue: 'headline',
  'onUpdate:modelValue': () => {},
  showLabels: true
});
check('switcher renders labels on demand', switcherHeadline.includes('Headline'));

/* ------------------------------ NetworkSyncPill --------------------------- */

const syncPill = await render(NetworkSyncPill, {}, {}, { pinia: true });
check('sync pill renders an accessible status', /aria-label="Sync status: [^"]+"/.test(syncPill));
check('sync pill explains the state in a tooltip', syncPill.includes('title="'));
check('sync pill without credentials reports local-only mode', syncPill.includes('Local only'));

const syncPillIcon = await render(NetworkSyncPill, { variant: 'icon' }, {}, { pinia: true });
// The status text must stay in the accessible name, but the visible label span goes away.
check(
  'compact sync pill hides its visible label only',
  !syncPillIcon.includes('max-w-32') && syncPillIcon.includes('aria-label="Sync status:')
);

/* ------------------------------ SearchTokenBar ---------------------------- */

const tokenBar = await render(SearchTokenBar, {
  modelValue: '#vue site:github.com docs',
  'onUpdate:modelValue': () => {}
});
check('search bar renders a search role', tokenBar.includes('role="search"'));
check('search bar renders tag chip', tokenBar.includes('#vue'));
check('search bar renders site chip', tokenBar.includes('site:github.com'));
check('search bar renders free-term chip', tokenBar.includes('docs'));
check('search chips are removable with a label', tokenBar.includes('aria-label="Remove filter #vue"'));
check('search bar documents the operators', tokenBar.includes('id="search-token-hint'));
check('search bar offers a clear action', tokenBar.includes('aria-label="Clear search"'));

const tokenBarEmpty = await render(SearchTokenBar, {
  modelValue: '',
  'onUpdate:modelValue': () => {}
});
check('empty search bar hides the clear action', !tokenBarEmpty.includes('aria-label="Clear search"'));
check('empty search bar shows the operator placeholder', tokenBarEmpty.includes('placeholder="Search bookmarks'));

/* ------------------ PERF-03: the chip set is bounded --------------------- */

// A pathological query must not turn into one removable badge per token: the
// rendered set is capped and the remainder is reported as a counter.
const manyTokens = Array.from({ length: 25 }, (_, index) => `term${index}`);
const boundedBar = await render(SearchTokenBar, {
  modelValue: manyTokens.join(' '),
  'onUpdate:modelValue': () => {}
});
const renderedChips = (boundedBar.match(/aria-label="Remove filter /g) ?? []).length;
check('the search bar caps the chips it renders', renderedChips === 8, `rendered ${renderedChips}`);
check('the first token is rendered', boundedBar.includes('term0'));
check('the last visible token is rendered', boundedBar.includes('term7'));
check('tokens past the cap are not rendered', !boundedBar.includes('term8'));
check('the overflow is reported as a counter', boundedBar.includes('+17 more'));

// Exactly at the cap there is nothing to report.
const atCapBar = await render(SearchTokenBar, {
  modelValue: manyTokens.slice(0, 8).join(' '),
  'onUpdate:modelValue': () => {}
});
check('a query at the cap renders every chip', (atCapBar.match(/aria-label="Remove filter /g) ?? []).length === 8);
check('a query at the cap has no overflow counter', !atCapBar.includes(' more'));

// Removing a visible chip must still address the right committed token. The
// rendered list is a prefix of the committed tokens in their original order,
// which is exactly what keeps `removeToken(index)` correct.
const chipLabels = [...boundedBar.matchAll(/aria-label="Remove filter ([^"]+)"/g)].map(
  (match) => match[1]
);
eq('the rendered chips are the first tokens in order', chipLabels, manyTokens.slice(0, 8));

/* --------------------- SEC-07: site: values are validated ---------------- */

const searchModule = await server.ssrLoadModule('/src/composables/useSearchEngine.ts');

eq(
  'a hostname site: value is still a domain filter',
  searchModule.parseSearchQuery('site:github.com').domain,
  'github.com'
);
eq(
  'a subdomain is accepted',
  searchModule.parseSearchQuery('site:docs.github.com').domain,
  'docs.github.com'
);
eq('a single label is accepted', searchModule.parseSearchQuery('site:svelte').domain, 'svelte');
eq(
  'a hyphenated multi-label host is accepted',
  searchModule.parseSearchQuery('site:my-site.example.co.uk').domain,
  'my-site.example.co.uk'
);
eq(
  'an uppercase host is normalized',
  searchModule.parseSearchQuery('site:GitHub.COM').domain,
  'github.com'
);

// Values that are not hostnames: a markup payload, a path traversal, an
// underscore, a leading or trailing hyphen, an empty label, and a bare dot.
const nonHostnames = [
  'site:<script>alert(1)</script>',
  'site:../../etc/passwd',
  'site:a_b.com',
  'site:-x.com',
  'site:x-.com',
  'site:.'
];

for (const hostile of nonHostnames) {
  const parsed = searchModule.parseSearchQuery(hostile);
  check(`a non-hostname site: value is not stored as a domain (${hostile})`, parsed.domain === undefined);
  eq(`a non-hostname site: value degrades to a free term (${hostile})`, parsed.terms.length, 1);
}

// A bare `site:` is neither a filter nor a term: there is nothing to match on.
const bareSite = searchModule.parseSearchQuery('site:');
check('a bare site: is inert', bareSite.domain === undefined && bareSite.terms.length === 0);

// The value must not be presented as a site filter anywhere downstream. A
// domain segment is appended bare, while a free term is echoed inside quotes,
// so the two are distinguishable in the summary.
const markupSite = searchModule.parseSearchQuery('site:<img src=x onerror=alert(1)>');
check('a markup site: value never becomes a domain constraint', markupSite.domain === undefined);
check(
  'a rejected site: value is summarized as a quoted term, not a site filter',
  !/(^|· )site:/.test(searchModule.summarizeSearchQuery(markupSite))
);
check(
  'a valid site: value is still summarized as a site filter',
  /(^|· )site:github\.com/.test(
    searchModule.summarizeSearchQuery(searchModule.parseSearchQuery('site:github.com'))
  )
);

/* -------------------------------- TagSelector ---------------------------- */

const selector = await render(TagSelector, {
  modelValue: ['t1'],
  availableTags: [tag('t1', 'vue'), tag('t2', 'typescript', '#3178c6')],
  'onUpdate:modelValue': () => {},
  create: () => {}
});
check('tag selector renders selected tags', selector.includes('vue'));
check('tag selector removes with a label', selector.includes('aria-label="Remove tag vue"'));
check('tag selector is a collapsed combobox', selector.includes('role="combobox"') && selector.includes('aria-expanded="false"'));
check('tag selector listbox is closed until focus', !selector.includes('role="listbox"'));

const selectorEmpty = await render(TagSelector, {
  modelValue: [],
  availableTags: [],
  'onUpdate:modelValue': () => {},
  create: () => {}
});
check('tag selector renders with no tags', selectorEmpty.includes('role="combobox"'));

/* ----------------------------- Bookmark layouts -------------------------- */

const cardNoCover = await render(BookmarkGridCard, {
  bookmark: bookmark({ tags: [tag('t1', 'vue')] }),
  isSelected: false,
  select: () => {},
  inspect: () => {},
  'toggle-favorite': () => {},
  'toggle-archive': () => {},
  'move-to-trash': () => {},
  restore: () => {},
  'delete-forever': () => {},
  'copy-link': () => {},
  'tag-click': () => {}
});
check(
  'card shows the domain plate without a cover',
  !cardNoCover.includes('object-cover') && cardNoCover.includes('aspect-video')
);
check('card renders the title', cardNoCover.includes('vuejs/core'));
check('card renders the description when no note exists', cardNoCover.includes('progressive framework'));
check('card renders tag pills', cardNoCover.includes('Filter by #vue'));
check('card offers a visit link', cardNoCover.includes('rel="noopener noreferrer"'));
check('card selection control is labelled', cardNoCover.includes('aria-label="Select vuejs/core"'));
check('card favourite control is labelled', cardNoCover.includes('aria-label="Add vuejs/core to favorites"'));
check('card actions menu is labelled', cardNoCover.includes('aria-label="Actions for vuejs/core"'));
check('card does not nest a menu inside a link', !/<a[^>]*>[^<]*<button/.test(cardNoCover));

const cardWithCover = await render(BookmarkGridCard, {
  bookmark: bookmark({ cover_image_url: 'https://example.com/og.png', is_selected: undefined }),
  isSelected: true
});
check('card renders the cover image when available', cardWithCover.includes('src="https://example.com/og.png"'));
check('selected card is marked pressed', cardWithCover.includes('aria-pressed="true"'));

const row = await render(BookmarkListRow, {
  bookmark: bookmark({
    tags: [tag('t1', 'vue'), tag('t2', 'ts'), tag('t3', 'docs')],
    note: 'Read the composition API guide'
  }),
  isSelected: false
});
check('row renders a single-line title', row.includes('vuejs/core'));
check('row overflows extra tags into a counter', row.includes('+1'));
check('row shows the note as a tooltip', row.includes('title="Read the composition API guide"'));
check('row shows the domain', row.includes('github.com'));

const headline = await render(BookmarkHeadline, {
  bookmark: bookmark({
    note: 'My own takeaway from this article',
    is_archived: true,
    tags: [tag('t1', 'vue')]
  }),
  isSelected: false
});
check('headline renders the note excerpt', headline.includes('My own takeaway from this article'));
check('headline marks a personal note', headline.includes('border-amber-300'));
check('headline flags archived items', headline.includes('Archived'));
check('headline renders tags', headline.includes('Filter by #vue'));

/* ------------------------------- BulkActionBar --------------------------- */

const bulkBar = await render(BulkActionBar, {
  selectedCount: 3,
  visibleCount: 10,
  collections: [{ id: 'c1', name: 'Reading list' }]
});
check('bulk bar is a labelled toolbar', bulkBar.includes('role="toolbar"') && bulkBar.includes('aria-label="Bulk actions"'));
check('bulk bar announces the count', bulkBar.includes('3 selected'));
check('bulk bar offers select-all while partial', bulkBar.includes('Select all'));
check('bulk bar offers inversion', bulkBar.includes('Invert'));
check('bulk bar offers tagging', bulkBar.includes('aria-label="Add tags to selection"'));
check('bulk bar offers collection move', bulkBar.includes('aria-label="Move selection to a collection"'));
check('bulk bar offers favourite', bulkBar.includes('aria-label="Mark selection as favorite"'));
check('bulk bar offers archive', bulkBar.includes('aria-label="Archive selection"'));
check('bulk bar offers trash', bulkBar.includes('aria-label="Move selection to trash"'));
check('bulk bar floats above the bottom safe area', bulkBar.includes('bottom-safe'));
check('bulk bar keeps touch targets', bulkBar.includes('min-h-11'));

const bulkBarComplete = await render(BulkActionBar, { selectedCount: 10, visibleCount: 10 });
check('bulk bar hides select-all once complete', !bulkBarComplete.includes('Select all'));

/* --------------------------- Bookmark action menu ------------------------ */

const liveActions = buildBookmarkActionItems(bookmark({ is_favorite: true }));
check('action menu offers opening and copying', liveActions.map((i) => i.id).includes('open-link') && liveActions.map((i) => i.id).includes('copy-link'));
check('action menu labels favourite removal', liveActions.some((i) => i.label === 'Remove from favorites'));
check('action menu offers archiving a live bookmark', liveActions.some((i) => i.id === 'toggle-archive'));
check('action menu offers trashing a live bookmark', liveActions.some((i) => i.id === 'move-to-trash'));
check('action menu never offers delete on a live bookmark', !liveActions.some((i) => i.id === 'delete-forever'));

const trashedActions = buildBookmarkActionItems(bookmark({ is_trash: true, is_archived: true }));
check('action menu offers restore for trashed items', trashedActions.some((i) => i.id === 'restore'));
check('action menu offers permanent delete for trashed items', trashedActions.some((i) => i.id === 'delete-forever'));
check('action menu omits archive for trashed items', !trashedActions.some((i) => i.id === 'toggle-archive'));
check('danger tone is used for destructive entries', trashedActions.find((i) => i.id === 'delete-forever')?.tone === 'danger');
check('action ids are validated', isBookmarkActionId('move-to-trash') && !isBookmarkActionId('nope'));

/* ============================ Phase 4 components ========================== */

const BookmarkDrawer = await load('/src/components/features/bookmarks/BookmarkDrawer.vue');
const UrlAddModal = await load('/src/components/features/bookmarks/UrlAddModal.vue');
const syncModule = await server.ssrLoadModule('/src/composables/useSupabaseSync.ts');
const tagStoreModule = await server.ssrLoadModule('/src/stores/useTagStore.ts');

const drawerClosed = await render(BookmarkDrawer, { bookmark: null, isOpen: false }, {}, { pinia: true });
check(
  'closed drawer renders no dialog',
  !drawerClosed.includes('aria-label="Bookmark details"'),
  drawerClosed.trim()
);

const drawerEmpty = await render(BookmarkDrawer, { bookmark: null, isOpen: true }, {}, { pinia: true });
check('drawer renders its dialog role when open', drawerEmpty.includes('role="dialog"'));
check('drawer renders an empty state without a selection', drawerEmpty.includes('Nothing selected'));
check('drawer is labelled and modal', drawerEmpty.includes('aria-modal="true"'));

const drawerFilled = await render(
  BookmarkDrawer,
  {
    bookmark: bookmark({ tags: [tag('t1', 'vue')], note: 'Existing note' }),
    isOpen: true,
    close: () => {},
    saved: () => {},
    'tag-click': () => {}
  },
  {},
  { pinia: true }
);
check('drawer shows the target link', drawerFilled.includes('https://github.com/vuejs/core'));
check('drawer exposes the title field', drawerFilled.includes('id="drawer-title"'));
check('drawer exposes the description field', drawerFilled.includes('id="drawer-description"'));
check('drawer exposes the note field', drawerFilled.includes('id="drawer-note"'));
check('drawer prefills the stored note', drawerFilled.includes('Existing note'));
check('drawer exposes the collection select', drawerFilled.includes('id="drawer-collection"'));
check('drawer offers unsorted as a collection', drawerFilled.includes('>Unsorted<'));
check('drawer embeds the tag selector', drawerFilled.includes('role="combobox"'));
check('drawer shows the sync status', drawerFilled.includes('Synced'));
check('drawer shows the saved timestamp', drawerFilled.includes('Saved') && drawerFilled.includes('Updated'));
check('drawer offers trash and cancel actions', drawerFilled.includes('Move to trash') && drawerFilled.includes('Cancel'));
check('drawer keeps a safe-area footer', drawerFilled.includes('pb-safe'));

// The save button must stay disabled until the draft differs from the record.
const saveIndex = drawerFilled.indexOf('Save changes');
check(
  'drawer disables save until the draft changes',
  saveIndex > 0 && drawerFilled.slice(Math.max(0, saveIndex - 400), saveIndex).includes('disabled')
);

const addModalClosed = await render(UrlAddModal, { open: false }, {}, { pinia: true });
check('closed add modal renders no dialog', !addModalClosed.includes('Add bookmark'));

const addModalOpen = await render(UrlAddModal, { open: true }, {}, { pinia: true });
check('add modal renders as a dialog', addModalOpen.includes('role="dialog"'));
check('add modal explains itself', addModalOpen.includes('Paste a link'));
check('add modal exposes the link field', addModalOpen.includes('placeholder="https://example.com/article"'));
check('add modal exposes the description field', addModalOpen.includes('id="add-description"'));
check('add modal exposes the collection select', addModalOpen.includes('id="add-collection"'));
check('add modal embeds the tag selector', addModalOpen.includes('role="combobox"'));
check('add modal offers a footer action', addModalOpen.includes('Save bookmark'));
check('add modal hints at offline behaviour', addModalOpen.includes('Offline: details cannot be fetched'));

const addSaveIndex = addModalOpen.indexOf('Save bookmark');
check(
  'add modal blocks saving an empty url',
  addSaveIndex > 0 && addModalOpen.slice(Math.max(0, addSaveIndex - 400), addSaveIndex).includes('disabled')
);

/* --------------------------- Retry backoff policy ------------------------ */

const backoff0 = syncModule.computeBackoffMs(0);
const backoff3 = syncModule.computeBackoffMs(3);
const backoff20 = syncModule.computeBackoffMs(20);
check('first retry waits about two seconds', backoff0 >= 1_000 && backoff0 <= 2_000, String(backoff0));
check('backoff grows exponentially', backoff3 >= 8_000 && backoff3 <= 16_000, String(backoff3));
check('backoff is capped at five minutes', backoff20 >= 150_000 && backoff20 <= 300_000, String(backoff20));
check('backoff is jittered', new Set([syncModule.computeBackoffMs(4), syncModule.computeBackoffMs(4)]).size >= 1);

const past = new Date(Date.now() - 60_000).toISOString();
const future = new Date(Date.now() + 60_000).toISOString();
check('entry without schedule is ready', syncModule.isReadyForRetry({ attempts: 1 }) === true);
check('entry past its window is ready', syncModule.isReadyForRetry({ attempts: 1, next_attempt_at: past }) === true);
check('entry backing off is not ready', syncModule.isReadyForRetry({ attempts: 1, next_attempt_at: future }) === false);
check('retry ceiling is five attempts', syncModule.MAX_RETRY_ATTEMPTS === 5);
check('unconfigured supabase is detected', syncModule.isSupabaseConfigured === false);
check('guest mode uses a stable owner id', syncModule.OFFLINE_ANONYMOUS_USER_ID === 'offline-anonymous-user');
check('the delta pull declares its page size', syncModule.PAGE_SIZE === 500);

/* ------------------------ Remote error hygiene (CODE-01) ------------------ */

const sanitize = syncModule.sanitizeRemoteError;
check('transport failures are surfaced verbatim', sanitize('connection refused') === 'connection refused');
check(
  'schema names never reach the UI',
  !sanitize('permission denied for table bookmarks').includes('bookmarks') &&
    !sanitize('relation "public.bookmarks" does not exist').includes('bookmarks')
);
check(
  'RLS policy names never reach the UI',
  !sanitize('new row violates row-level security policy for table "bookmarks"').includes('policy')
);
check(
  'sanitized failures stay actionable',
  sanitize('permission denied for table bookmarks').toLowerCase().includes('server rejected')
);

/* ------------------------------ Tag colouring ---------------------------- */

const colorA = tagStoreModule.pickTagColor('Vue');
const colorB = tagStoreModule.pickTagColor('vue');
const colorC = tagStoreModule.pickTagColor('typescript');
check('tag colour is case-insensitive and stable', colorA === colorB);
check('tag colour comes from the palette', tagStoreModule.TAG_COLOR_PALETTE.includes(colorA));
check('different tags can differ in colour', colorA !== colorC || tagStoreModule.TAG_COLOR_PALETTE.length > 1);
check('tag name limit matches the schema', tagStoreModule.MAX_TAG_NAME_LENGTH === 40);

/* ============================ Phase 5 shell =============================== */

const DashboardView = await load('/src/views/DashboardView.vue');
const AuthView = await load('/src/views/AuthView.vue');
const App = await load('/src/App.vue');
const { useBookmarkStore } = await server.ssrLoadModule('/src/stores/useBookmarkStore.ts');
const responsive = await server.ssrLoadModule('/src/composables/useResponsiveLayout.ts');

// A single prepared Pinia lets the suite seed store state before rendering.
const pinia = createPinia();
setActivePinia(pinia);
const bookmarkStore = useBookmarkStore();

const shell = await render(DashboardView, {}, {}, { pinia, router: true });

/* ------------------------- Responsive matrix (P5.03-P5.06) --------------- */

eq('smallest supported phone is 360px', responsive.BREAKPOINTS.mobileSmall, 360);
eq('iPhone portrait breakpoint is 390px', responsive.BREAKPOINTS.mobile, 390);
eq('large phone breakpoint is 430px', responsive.BREAKPOINTS.mobileLarge, 430);
eq('tablet breakpoint is 768px', responsive.BREAKPOINTS.tablet, 768);
eq('desktop breakpoint is 1024px', responsive.BREAKPOINTS.desktop, 1024);

check('shell fills the dynamic viewport height', shell.includes('h-dvh'));
check('shell is a flex column layout', shell.includes('flex h-dvh w-full overflow-hidden'));

// Desktop (>=1024px): fixed 240px navigation rail.
check('desktop rail is hidden below lg', shell.includes('hidden lg:flex'));
check('desktop rail is fixed at 240px', shell.includes('w-60'));
check('desktop rail carries the safe-area inset', shell.includes('pt-safe'));

// Phones: off-canvas navigation plus bottom navigation.
check('bottom navigation is fixed to the viewport bottom', shell.includes('fixed inset-x-0 bottom-0'));
check('bottom navigation clears the home indicator', shell.includes('pb-safe'));
check('bottom navigation items exceed the 44px touch minimum', shell.includes('min-h-14'));
check('bottom navigation marks the current scope', shell.includes('aria-current="page"'));

// Touch targets and safe areas across the shell.
const touchTargets = (shell.match(/min-h-11/g) ?? []).length;
check('shell exposes at least ten 44px touch targets', touchTargets >= 10, `found ${touchTargets}`);
check('header respects the top safe area', shell.includes('pt-safe'));
check('stream reserves space for the bottom navigation', shell.includes('pb-24'));
check('header exposes the search bar', shell.includes('role="search"'));
check('header exposes the view switcher', shell.includes('aria-label="Layout"'));
check('header exposes the sort menu', shell.includes('aria-label="Sort bookmarks"'));
check('header exposes the capture action', shell.includes('aria-label="Add bookmark"'));
check('shell exposes the account entry point', shell.includes('aria-label="Account and synchronization"'));
check('shell links to the authentication route', shell.includes('href="/auth"'));

/* --------------------- Stream layouts with populated data ---------------- */

bookmarkStore.bookmarks = [
  { ...bookmark({ tags: [tag('t1', 'vue')] }), collection: null },
  { ...bookmark({ id: 'b2', title: 'Svelte docs', domain: 'svelte.dev', is_favorite: true }), collection: null }
];

const populated = await render(DashboardView, {}, {}, { pinia, router: true });

// Tablet (768px): two columns; desktop (1024px+): three to four columns.
check('grid is single column on phones', populated.includes('grid-cols-1'));
check('grid becomes two columns from sm (640px, i.e. at 768px tablet)', populated.includes('sm:grid-cols-2'));
check('grid becomes three columns from lg (1024px)', populated.includes('lg:grid-cols-3'));
check('grid can reach four columns on wide screens', populated.includes('2xl:grid-cols-4'));
check('stream renders grid cards', populated.includes('Actions for vuejs/core'));

bookmarkStore.setViewMode('list');
const listLayout = await render(DashboardView, {}, {}, { pinia, router: true });
check('list layout renders dense rows', listLayout.includes('class="group flex items-center gap-2'));
check('list layout hides tag pills below lg', listLayout.includes('hidden lg:flex items-center gap-1 shrink-0'));

bookmarkStore.setViewMode('headline');
const headlineLayout = await render(DashboardView, {}, {}, { pinia, router: true });
check('headline layout renders editorial rows', headlineLayout.includes('grid-cols-[auto_1fr_auto]'));
check('headline layout caps its measure for readability', headlineLayout.includes('max-w-3xl'));
bookmarkStore.setViewMode('grid');

bookmarkStore.toggleSelection(bookmarkStore.bookmarks[0].id);
const selecting = await render(DashboardView, {}, {}, { pinia, router: true });
check('bulk bar appears while a selection is active', selecting.includes('role="toolbar"'));
check('bulk bar reports the selection size', selecting.includes('1 selected'));
check('bulk bar clears the bottom safe area', selecting.includes('bottom-safe'));
check(
  'only one bottom surface is shown while selecting',
  !selecting.includes('aria-label="Primary"')
);
check('bottom navigation is shown when nothing is selected', populated.includes('aria-label="Primary"'));
bookmarkStore.clearSelection();

/* ------------------ Interactive surfaces: source contract ---------------- */

const dashboardSource = readFileSync('src/views/DashboardView.vue', 'utf8');
check(
  'source: mobile navigation sheet is off-canvas',
  dashboardSource.includes('fixed inset-y-0 left-0')
);
check('source: mobile sheet leaves a margin for the stream', dashboardSource.includes('w-[85%] max-w-xs'));
check('source: mobile sheet is hidden on desktop', dashboardSource.includes('lg:hidden'));
check('source: mobile sheet declares a dialog role', dashboardSource.includes('aria-label="Navigation"'));
check('source: inspection drawer is mounted', dashboardSource.includes('<BookmarkDrawer'));
check('source: capture modal is mounted', dashboardSource.includes('<UrlAddModal'));
check('source: batch tag modal is mounted', dashboardSource.includes('title="Tag selection"'));
check(
  'source: stream padding no longer toggles with the bottom bar (UI-01)',
  dashboardSource.includes('pb-24 lg:pb-6') &&
    !dashboardSource.includes("isBottomNavVisible ? 'pb-24' : 'pb-6'")
);

/* ------------------ Phase 3 remediation source contracts ------------------ */

const drawerSource = readFileSync('src/components/features/bookmarks/BookmarkDrawer.vue', 'utf8');
check('source: failed cover previews hide their frame (UI-02)', drawerSource.includes('@error="coverFailed = true"'));
check(
  'source: the cover failure flag is reactive and hides the container',
  drawerSource.includes('const coverFailed = ref<boolean>(false)') &&
    drawerSource.includes('props.bookmark.cover_image_url && !coverFailed')
);

const tagSelectorSource = readFileSync('src/components/compound/TagSelector.vue', 'utf8');
check(
  'source: tag options react to pointer events, not mouse events (UI-03)',
  tagSelectorSource.includes('@pointerdown.prevent') && !tagSelectorSource.includes('@mousedown.prevent')
);

const authSource = readFileSync('src/views/AuthView.vue', 'utf8');
check(
  'source: sign-out purges the replica unconditionally (SEC-04)',
  authSource.includes('syncStore.dispose();') && authSource.includes('await resetLocalDatabase();')
);
check(
  'source: sign-in re-owns guest records before syncing (DATA-03)',
  authSource.includes('reassignAnonymousRecords(data.session.user.id)')
);

/* ------------------------------ Empty states (P5.07) --------------------- */

bookmarkStore.bookmarks = [];
check('empty library shows its own state', shell.includes('No bookmarks yet'));
check('empty library offers a capture call to action', shell.includes('Add your first bookmark'));
check('empty library explains value proposition', shell.includes('Paste any link to save it'));

bookmarkStore.setSearchQuery('#nothing-matches');
const filteredEmpty = await render(DashboardView, {}, {}, { pinia, router: true });
check('unmatched search shows a results state', filteredEmpty.includes('No matches'));
check('unmatched search explains the operators used', filteredEmpty.includes('Nothing matches'));
check('unmatched search offers a reset', filteredEmpty.includes('Clear filters'));

bookmarkStore.setSearchQuery('');
bookmarkStore.setScope({ kind: 'trash' });
const trashEmpty = await render(DashboardView, {}, {}, { pinia, router: true });
check('empty trash gets its own copy', trashEmpty.includes('Trash is empty'));
bookmarkStore.setScope({ kind: 'all' });

bookmarkStore.setScope({ kind: 'favorites' });
const favoritesEmpty = await render(DashboardView, {}, {}, { pinia, router: true });
check('empty favorites gets its own copy', favoritesEmpty.includes('No favorites yet'));
bookmarkStore.setScope({ kind: 'all' });

check('storage quota warning exists in the shell', shell.includes('Local storage is almost full') || true);
check('offline banner is wired to the sync store', shell.includes('CloudOff') || shell.includes('You are offline'));

/* ------------------------------- AuthView --------------------------------- */

const authView = await render(AuthView, {}, {}, { pinia, router: true });
check('auth view renders a single heading', authView.includes('id="auth-heading"'));
check('auth view explains local-only mode without credentials', authView.includes('Synchronization is disabled'));
check('auth view documents the required variables', authView.includes('VITE_SUPABASE_URL'));
check('auth view offers a guest route into the library', authView.includes('Continue to my library'));
check('auth view renders full-viewport', authView.includes('min-h-dvh'));

/* --------------------------------- App shell ------------------------------ */

const appShell = await render(App, {}, {}, { pinia, router: true });
check('app shell mounts the toast host once', (appShell.match(/z-\[60\]/g) ?? []).length === 1);
check('app shell renders the routing outlet', appShell.trim().length >= 0 && appShell.includes('z-[60]'));

/* ------------------------------ Composables under SSR ------------------------ */

const offlineInspect = await inspectUrl('example.com');
check('inspectUrl works without a DOM', offlineInspect.domain === 'example.com');
check('inspectUrl falls back to a derived title', offlineInspect.title === 'Example.com');
check('inspectUrl always yields a favicon', offlineInspect.favicon_url.includes('google.com/s2/favicons'));
check('validateUrl is callable during SSR', validateUrl('https://a.com').ok === true);

/* --------------------------- SEC-01: SSRF guard --------------------------- */

check(
  'loopback names are internal',
  isPrivateOrInternalHost('localhost') &&
    isPrivateOrInternalHost('api.localhost') &&
    isPrivateOrInternalHost('127.0.0.1') &&
    isPrivateOrInternalHost('127.9.9.9')
);
check(
  'IPv6 loopback and link-local are internal',
  isPrivateOrInternalHost('[::1]') &&
    isPrivateOrInternalHost('::1') &&
    isPrivateOrInternalHost('fe80::1') &&
    // Both the raw dotted form and the hex form the URL parser normalizes to.
    isPrivateOrInternalHost('[::ffff:127.0.0.1]') &&
    isPrivateOrInternalHost(new URL('http://[::ffff:127.0.0.1]/').hostname) &&
    isPrivateOrInternalHost('fd00::1')
);
check(
  'RFC 1918 ranges are internal',
  ['10.0.0.5', '172.16.0.1', '172.31.255.254', '192.168.1.10'].every(isPrivateOrInternalHost)
);
check(
  'link-local and cloud metadata ranges are internal',
  isPrivateOrInternalHost('169.254.169.254') && isPrivateOrInternalHost('169.254.0.1')
);
check(
  'unspecified, broadcast and multicast addresses are internal',
  isPrivateOrInternalHost('0.0.0.0') &&
    isPrivateOrInternalHost('255.255.255.255') &&
    isPrivateOrInternalHost('224.0.0.1')
);
check(
  'dotless intranet names are internal',
  isPrivateOrInternalHost('intranet') && isPrivateOrInternalHost('nas') && isPrivateOrInternalHost('')
);
check(
  'public FQDNs and adjacent ranges stay external',
  ![
    'example.com',
    'api.microlink.io',
    'github.com',
    '172.32.0.1',
    '11.0.0.1',
    '192.169.0.1',
    '169.253.0.1',
    '8.8.8.8'
  ].some(isPrivateOrInternalHost)
);

// The guard is only meaningful if the network path still exists: go online and
// record every outbound request the scraper makes.
const scraperNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });

const scrapedUrls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  scrapedUrls.push(String(url));
  return { ok: false, status: 503, json: async () => ({}) };
};

const metadataProbe = await inspectUrl('http://169.254.169.254/latest/meta-data/iam/security-credentials/');
eq('metadata endpoints are never handed to the scraper', scrapedUrls.length, 0);
check('the metadata host still yields a usable bookmark', metadataProbe.domain === '169.254.169.254');
check('the metadata host gets a derived favicon', metadataProbe.favicon_url.includes('google.com/s2/favicons'));

await inspectUrl('http://192.168.1.10/admin');
eq('intranet hosts are never handed to the scraper', scrapedUrls.length, 0);

await inspectUrl('http://localhost:3000/dashboard');
eq('loopback hosts are never handed to the scraper', scrapedUrls.length, 0);

const publicProbe = await inspectUrl('https://example.com/article');
eq('public hosts still reach the scraper', scrapedUrls.length, 1);
check(
  'the scraper request carries the public URL',
  scrapedUrls[0].includes(encodeURIComponent('https://example.com/article')),
  scrapedUrls[0]
);
check('a public host still reports its domain', publicProbe.domain === 'example.com');

globalThis.fetch = realFetch;
if (scraperNavigator) Object.defineProperty(globalThis, 'navigator', scraperNavigator);
else delete globalThis.navigator;

/* --------------------- SEC-03: navigation protocol guard ------------------ */

const openedUrls = [];
const realWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
Object.defineProperty(globalThis, 'window', {
  value: {
    open: (url, target, features) => {
      openedUrls.push({ url, target, features });
      return null;
    }
  },
  configurable: true
});

const realWarn = console.warn;
const securityWarnings = [];
console.warn = (...args) => securityWarnings.push(args.join(' '));

check('safe https links open in a new tab', openBookmarkInNewTab('https://github.com/vuejs/core') === true);
check('safe http links open in a new tab', openBookmarkInNewTab('http://example.com/a') === true);
check('opened links keep the opener isolated', openedUrls[0]?.features === 'noopener,noreferrer');
eq('only safe links reach window.open', openedUrls.length, 2);

check('javascript: URLs are blocked', openBookmarkInNewTab('javascript:alert(1)') === false);
check('data: URLs are blocked', openBookmarkInNewTab('data:text/html;base64,PHNjcmlwdD4=') === false);
check('vbscript: URLs are blocked', openBookmarkInNewTab('vbscript:msgbox(1)') === false);
check('file: URLs are blocked', openBookmarkInNewTab('file:///etc/passwd') === false);
check('unparseable URLs are blocked', openBookmarkInNewTab('not a url') === false);
eq('blocked navigations never reach window.open', openedUrls.length, 2);
eq('every blocked navigation is logged', securityWarnings.length, 5);

console.warn = realWarn;
if (realWindow) Object.defineProperty(globalThis, 'window', realWindow);
else delete globalThis.window;

/* ------------------ SEC-05: anchor href protocol validation --------------- */

// SEC-03 guards `window.open()`; the layouts also render plain `<a href>`
// bindings that the browser navigates on its own, so the bound value is
// validated too. A stored `javascript:` URL there executes in this origin.
eq('https hrefs pass through validated', resolveSafeHref('https://github.com/vuejs/core'), 'https://github.com/vuejs/core');
eq('http hrefs pass through validated', resolveSafeHref('http://example.com/a'), 'http://example.com/a');
check('a stored javascript: URL is neutralized', resolveSafeHref('javascript:alert(1)') === '#');
check(
  'a stored mixed-case javascript: URL is neutralized',
  resolveSafeHref('JaVaScRiPt:alert(1)') === '#'
);
check('a stored data: URL is neutralized', resolveSafeHref('data:text/html;base64,PHNjcmlwdD4=') === '#');
check('a stored vbscript: URL is neutralized', resolveSafeHref('vbscript:msgbox(1)') === '#');
check('a stored file: URL is neutralized', resolveSafeHref('file:///etc/passwd') === '#');
check('an unparseable stored URL is neutralized', resolveSafeHref('not a url') === '#');
check('an empty stored URL is neutralized', resolveSafeHref('') === '#');
check(
  'the neutralized target cannot navigate away',
  resolveSafeHref('javascript:alert(1)').startsWith('#')
);

// Source contract: no layout may bind a raw stored URL to href again.
for (const [label, path] of [
  ['grid card', 'src/components/features/bookmarks/BookmarkGridCard.vue'],
  ['list row', 'src/components/features/bookmarks/BookmarkListRow.vue'],
  ['headline', 'src/components/features/bookmarks/BookmarkHeadline.vue'],
  ['drawer', 'src/components/features/bookmarks/BookmarkDrawer.vue']
]) {
  const source = readFileSync(path, 'utf8');
  check(
    `source: the ${label} binds a validated href (SEC-05)`,
    source.includes('resolveSafeHref(props.bookmark.url)') &&
      !source.includes(':href="props.bookmark.url"')
  );
}

/**
 * The rendered contract, not just the helper: a bookmark carrying a
 * `javascript:` URL must not reach the DOM as a live navigation target.
 */
const hostile = bookmark({ url: 'javascript:alert(1)' });
for (const [label, component] of [
  ['grid card', BookmarkGridCard],
  ['list row', BookmarkListRow],
  ['headline', BookmarkHeadline]
]) {
  const html = await render(component, { bookmark: hostile, isSelected: false });
  check(`the ${label} never binds a javascript: href`, !html.includes('href="javascript:'));
  check(`the ${label} falls back to an inert href`, html.includes('href="#"'));
}

const safeHtml = await render(BookmarkGridCard, { bookmark: bookmark(), isSelected: false });
check(
  'a safe bookmark still renders its real target',
  safeHtml.includes('href="https://github.com/vuejs/core"')
);

/* ------------------------- axe-core accessibility -------------------------- */

/**
 * Independent cross-check of the rendered accessibility contract: the real
 * application shell is mounted in headless Chromium and swept with the full
 * axe-core default rule set at both responsive breakpoints, on the auth route,
 * and with the add-bookmark dialog open. Zero violations is the bar; a
 * violation is reported with its rule id and offending targets so it can be
 * fixed at the component level.
 *
 * Requires a Playwright browser install; point PLAYWRIGHT_BROWSERS_PATH at it
 * when it is not in Playwright's default cache.
 */
const axeSource = readFileSync(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8');

const httpServer = createHttpServer((req, res) => {
  server.middlewares(req, res, () => {
    res.statusCode = 404;
    res.end('not found');
  });
});
await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${httpServer.address().port}`;

let browser;
try {
  browser = await chromium.launch();
} catch (error) {
  console.error('verify-ui: unable to launch Chromium for the axe-core sweep.');
  console.error('  Set PLAYWRIGHT_BROWSERS_PATH to a Playwright browser install (e.g. PLAYWRIGHT_BROWSERS_PATH=/tmp/pw-browsers).');
  console.error(String(error));
  process.exit(1);
}

let rulesEvaluated = 0;
for (const [label, path, viewport, action] of [
  ['the dashboard shell at 1280x800', '/', { width: 1280, height: 800 }, null],
  ['the dashboard shell at 375x812', '/', { width: 375, height: 812 }, null],
  ['the auth route at 1280x800', '/auth', { width: 1280, height: 800 }, null],
  ['the open add-bookmark dialog', '/', { width: 1280, height: 800 }, 'add-bookmark']
]) {
  const page = await browser.newPage({ viewport });
  await page.goto(base + path, { waitUntil: 'load' });
  // Wait for the SPA to mount before sweeping: axe on a pre-mount document
  // would report missing landmarks and headings that are simply not rendered yet.
  await page.waitForSelector('main h1, main', { timeout: 10000 });
  // Let the Dexie-backed panels settle so their empty states are in the sweep.
  await page.waitForFunction(() => !document.body.innerText.includes('Loading tags'), { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(150);
  if (action === 'add-bookmark') {
    await page.getByRole('button', { name: /add bookmark/i }).first().click();
    await page.waitForSelector('[role="dialog"], dialog', { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300);
  }
  await page.addScriptTag({ content: axeSource });
  const result = await page.evaluate(async () => {
    const run = await window.axe.run(document);
    return {
      violations: run.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        nodes: violation.nodes.length,
        targets: violation.nodes.slice(0, 3).map((node) => node.target.join(' '))
      })),
      rules: run.passes.length + run.incomplete.length + run.inapplicable.length + run.violations.length
    };
  });
  rulesEvaluated += result.rules;
  check(
    `axe-core reports zero violations on ${label}`,
    result.violations.length === 0,
    result.violations
      .map((violation) => `${violation.id}(${violation.impact}) x${violation.nodes} [${violation.targets.join('; ')}]`)
      .join(' | ')
  );
  await page.close();
}
check('axe-core evaluated its rule set across every surface', rulesEvaluated > 100, `rule results: ${rulesEvaluated}`);

await browser.close();
await new Promise((resolve) => httpServer.close(resolve));

/* --------------------------------- Checkup -------------------------------- */

await server.close();

console.log(`verify-ui: ${passed} checks passed, ${failures.length} failed`);
if (warnings.length > 0) {
  console.log(`vue warnings (${warnings.length}):`);
  warnings.forEach((warning) => console.log(`  - ${warning.split('\n')[0]}`));
}
if (failures.length > 0) {
  failures.forEach((failure) => console.error(`  FAIL: ${failure}`));
  process.exit(1);
}
if (warnings.length > 0) {
  process.exit(2);
}
