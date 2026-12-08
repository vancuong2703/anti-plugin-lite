// Lightweight bilingual (Vietnamese / English) helper for Agy Lite UI.

const pad = (n) => String(n).padStart(2, '0');

export function getLang(settings) {
  return settings?.language === 'en' ? 'en' : 'vi';
}

export function tr(lang, vi, en) {
  return lang === 'en' ? en : vi;
}

export function fmtDateTime(val) {
  if (val == null || val === '') return '';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}
