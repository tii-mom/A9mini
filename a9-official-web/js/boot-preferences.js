const officialPreferences = Object.freeze({
  read(key) {
    try {
      return window.localStorage.getItem(`a9_official_${key}`);
    } catch {
      return null;
    }
  },
  write(key, value) {
    try {
      window.localStorage.setItem(`a9_official_${key}`, value);
    } catch {}
  },
});

{
  const root = document.documentElement;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (officialPreferences.read('theme') === 'dark') {
    root.dataset.theme = 'dark';
    if (meta) meta.content = '#121318';
  } else if (meta) {
    meta.content = '#F4F5F8';
  }
  if (officialPreferences.read('lang') === 'en') root.lang = 'en';
}
