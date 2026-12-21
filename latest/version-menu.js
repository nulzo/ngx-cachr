/**
 * The version menu of the documentation site.
 *
 * Every version of the documentation is a folder on the site, next to a `versions.json` that
 * lists them all. This script reads the list and adds a menu that leads to the other versions,
 * and a notice to every version that is not the latest release. Documentation that is opened
 * on its own, without the list beside it, stays as it is.
 */
(() => {
  const NEXT = 'next';
  const LATEST = 'latest';

  // TypeDoc tells every page where the root of its build is. Other pages say so on the script.
  const base = document.documentElement.dataset.base ?? document.currentScript?.dataset.base;
  const versionRoot = new URL(base ?? './', location.href);
  const siteRoot = new URL('../', versionRoot);
  const folder = decodeURIComponent(versionRoot.pathname.split('/').filter(Boolean).at(-1) ?? '');
  /** The page that is open, as a path within its version. Empty for the start page. */
  const page = location.pathname.slice(versionRoot.pathname.length).replace(/^index\.html$/, '');
  /** The links of the menu. They lead to start pages until `findPage` knows better. */
  const menuLinks = [];

  void start();

  async function start() {
    const manifest = await load();
    if (!manifest) return;
    const current = manifest.versions.find(
      ({ path }) => path === (folder === LATEST ? manifest.latest : folder),
    );
    const menu = createMenu(manifest, current);
    createNotice(manifest, current);
    // The menu looks its pages up when a visitor first reaches for it, and not on every visit.
    const findPages = () => menuLinks.splice(0).forEach(findPage);
    menu.addEventListener('pointerenter', findPages, { once: true });
    menu.addEventListener('focusin', findPages, { once: true });
  }

  async function load() {
    try {
      const response = await fetch(new URL('versions.json', siteRoot));
      if (!response.ok) return undefined;
      const manifest = await response.json();
      const versions = Array.isArray(manifest?.versions) ? manifest.versions : [];
      const known = versions.filter(
        (version) => typeof version?.name === 'string' && typeof version.path === 'string',
      );
      return known.length > 0 ? { latest: manifest.latest, versions: known } : undefined;
    } catch {
      return undefined;
    }
  }

  function createMenu(manifest, current) {
    const menu = document.createElement('details');
    menu.className = 'version-menu';
    const summary = menu.appendChild(document.createElement('summary'));
    summary.append(...(current ? describe(current, manifest) : ['Versions']));
    summary.setAttribute('aria-label', `Version: ${summary.textContent}`);

    const list = menu.appendChild(document.createElement('ul'));
    for (const version of manifest.versions) {
      const link = list.appendChild(document.createElement('li')).appendChild(linkTo(version));
      link.append(...describe(version, manifest));
      menuLinks.push(link);
      if (version === current) link.setAttribute('aria-current', 'true');
    }

    document.addEventListener('click', (event) => {
      if (!menu.contains(event.target)) menu.open = false;
    });
    // A click in an embedded demo never arrives here, but it takes the focus from this page.
    window.addEventListener('blur', () => {
      menu.open = false;
    });
    menu.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !menu.open) return;
      menu.open = false;
      summary.focus();
    });

    const title = document.querySelector('.tsd-toolbar-contents > .title');
    if (title) {
      title.after(menu);
    } else {
      // A page without the toolbar of TypeDoc gets the menu above its content.
      menu.classList.add('version-menu-inline');
      content().prepend(menu);
    }
    return menu;
  }

  /** The name of a version, followed by what sets it apart from the others. */
  function describe(version, manifest) {
    const tag =
      version.path === manifest.latest ? 'latest' : version.path === NEXT ? 'unreleased' : '';
    if (!tag) return [version.name];
    const label = document.createElement('span');
    label.className = 'version-menu-tag';
    label.textContent = tag;
    return [version.name, ' ', label];
  }

  function createNotice(manifest, current) {
    const latest = manifest.versions.find(({ path }) => path === manifest.latest);
    if (!latest || !current || current === latest) return;
    const notice = document.createElement('p');
    notice.className = 'version-notice';
    notice.setAttribute('role', 'note');
    const link = linkTo({ path: LATEST });
    link.textContent = `Go to the latest release, ${latest.name}`;
    // This link is one tap away, which leaves no time to look its page up later.
    findPage(link);
    notice.append(
      current.path === NEXT
        ? 'You are reading the documentation of the next version, which is not released yet. '
        : `You are reading the documentation of version ${current.name}. `,
      link,
      '.',
    );

    const toolbar = document.querySelector('.tsd-page-toolbar');
    if (toolbar) toolbar.after(notice);
    else content().prepend(notice);
  }

  /** Where the text of a page starts, on a page that TypeDoc did not write. */
  function content() {
    return document.querySelector('.main-content') ?? document.body;
  }

  function linkTo({ path }) {
    const link = document.createElement('a');
    link.href = new URL(`${encodeURIComponent(path)}/`, siteRoot).href;
    return link;
  }

  /** Points a link to a version at the page that is open, if that version has such a page. */
  function findPage(link) {
    if (!page) return;
    const target = new URL(page, link.href);
    if (target.pathname === location.pathname) {
      link.href = target.href + location.hash;
      return;
    }
    void fetch(target, { method: 'HEAD' })
      .then((response) => {
        if (response.ok) link.href = target.href + location.hash;
      })
      .catch(() => undefined);
  }
})();
