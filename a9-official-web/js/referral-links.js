export function referralUrl(target, location = window.location) {
  const url = new URL(target, location.href);
  const code = new URLSearchParams(location.search).get('ref') || '';
  if (/^[A-Za-z0-9]{6}$/.test(code)) url.searchParams.set('ref', code.toUpperCase());
  return url.href;
}
