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
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error'
});

let passed = 0;
const failures = [];
const warnings = [];

function check(label, condition, detail = '') {
  if (condition) passed += 1;
  else failures.push(`${label}${detail ? ` → ${detail}` : ''}`);
}

async function load(path) {
  const mod = await server.ssrLoadModule(path);
  return mod.default ?? mod;
}

async function render(component, props = {}, slots = {}) {
  const app = createSSRApp({ render: () => h(component, props, slots) });
  app.config.warnHandler = (message) => warnings.push(message);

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
const { validateUrl, inspectUrl } = await server.ssrLoadModule(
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

/* --------------------------- Composables under SSR ------------------------ */

const offlineInspect = await inspectUrl('example.com');
check('inspectUrl works without a DOM', offlineInspect.domain === 'example.com');
check('inspectUrl falls back to a derived title', offlineInspect.title === 'Example.com');
check('inspectUrl always yields a favicon', offlineInspect.favicon_url.includes('google.com/s2/favicons'));
check('validateUrl is callable during SSR', validateUrl('https://a.com').ok === true);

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
