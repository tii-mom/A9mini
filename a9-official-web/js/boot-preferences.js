try {
  const root = document.documentElement;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (localStorage.getItem('a9_official_theme') === 'dark') {
    root.dataset.theme = 'dark';
    if (meta) meta.content = '#121318';
  } else if (meta) {
    meta.content = '#F4F5F8';
  }
  if (localStorage.getItem('a9_official_lang') === 'en') root.lang = 'en';
} catch {}
