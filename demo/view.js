// The demo's viewer: the demo page in a frame the size of a phone or a laptop. It holds no copy of
// the page. It reads index.html anew each time, so it shows what the host serves now.
// The frame gets the page's text and no address: the host answers every file with
// X-Frame-Options: DENY, and a frame that asked for an address would stay empty.
const $ = (id) => document.getElementById(id);
const all = (sel) => [...document.querySelectorAll(sel)];
const SIZE = { phone: [410, 864], side: [864, 410], laptop: [1284, 804] }; // with the border
const frame = $('frame'), device = $('device'), stage = $('stage');

const fit = () => {
  const [w, h] = SIZE[device.dataset.device];
  const k = Math.min(1, stage.clientWidth / w, stage.clientHeight / h);
  for (const [name, v] of [['--w', `${w}px`], ['--h', `${h}px`], ['--k', k]]) device.style.setProperty(name, v);
};
const press = (buttons, on) => buttons.forEach((b) => b.setAttribute('aria-pressed', String(on(b))));
const show = (name) => { device.dataset.device = name; press(all('[data-show]'), (b) => b.dataset.show === name); fit(); };

// The page in the frame keeps the choice, by its own Appearance buttons; this page follows it.
const follow = () => {
  const theme = frame.contentDocument?.documentElement.dataset.theme;
  if (!theme) return;
  document.documentElement.dataset.theme = theme;
  press(all('[data-look]'), (b) => b.dataset.look === theme);
};
const choose = (look) => frame.contentDocument?.getElementById(look === 'dark' ? 'lookDark' : 'lookLight')?.click();
let watch;
frame.addEventListener('load', () => {
  watch?.disconnect();
  watch = new MutationObserver(follow);
  watch.observe(frame.contentDocument.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  follow();
});

const start = async () => {
  try {
    const res = await fetch('index.html', { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    const html = await res.text();
    // The host may let a browser keep this viewer for a year. Another build id: replace it, once.
    const mine = document.querySelector('meta[name="build"]').content;
    const build = (html.match(/<meta name="build" content="([^"]+)">/) || [])[1];
    if (mine && build && mine !== build && sessionStorage.getItem('frontdeskDemoView') !== build) {
      sessionStorage.setItem('frontdeskDemoView', build);
      await fetch(location.pathname, { cache: 'reload' }).catch(() => {});
      location.reload();
      return;
    }
    // In a frame made from text, Firefox does not take 'self' in the page's security rule as this
    // host. The host's own address says the same.
    frame.srcdoc = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, (rule) => rule.replaceAll("'self'", location.origin));
    $('failed').hidden = true; device.hidden = false;
  } catch { $('failed').hidden = false; device.hidden = true; }
};

const wide = matchMedia('(min-width: 900px)').matches;
$('full').hidden = wide; // on a wide screen the demo page leads back here
show(wide ? 'phone' : 'laptop'); // the one this screen cannot show by itself
all('[data-show]').forEach((b) => b.addEventListener('click', () => show(b.dataset.show)));
all('[data-look]').forEach((b) => b.addEventListener('click', () => choose(b.dataset.look)));
$('again').addEventListener('click', start);
new ResizeObserver(fit).observe(stage);
start();
